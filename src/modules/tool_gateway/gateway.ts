import {
  ToolNotFoundError,
  ToolValidationFailure,
  ToolExecutionError,
  ToolVerificationFailure,
  PermissionRequiredError,
} from './errors.js';
import type {
  Tool,
  ToolExecutionContext,
  ToolResult,
  ToolPermission,
} from './tool.js';
import type { AuditLogger } from '../security_guard/index.js';

export interface ToolGatewayOptions {
  readonly tools: readonly Tool[];
  readonly permissionChecker?: (tool: Tool, context: ToolExecutionContext) => boolean;
  readonly verifyOutput?: (tool: Tool, output: unknown) => boolean;
  readonly auditLogger?: AuditLogger;
}

export class ToolGateway {
  private readonly tools: Map<string, Tool>;
  private readonly permissionChecker: (tool: Tool, context: ToolExecutionContext) => boolean;
  private readonly verifyOutput: (tool: Tool, output: unknown) => boolean;
  private readonly auditLogger: AuditLogger | undefined;

  constructor(options: ToolGatewayOptions) {
    this.tools = new Map();
    for (const tool of options.tools) {
      this.tools.set(tool.descriptor.name, tool);
    }
    this.permissionChecker = options.permissionChecker ?? ((tool, context) => {
      const level = context.permissionLevel ?? tool.descriptor.annotations?.permissionLevel as string | undefined;
      if (!context.approved && level === 'elevated_confirm') {
        return false;
      }
      if (!context.approved && level === 'user_confirm') {
        return false;
      }
      return true;
    });
    this.verifyOutput = options.verifyOutput ?? (() => true);
    this.auditLogger = options.auditLogger;
  }

  registerTool(tool: Tool): void {
    if (this.tools.has(tool.descriptor.name)) {
      throw new Error(`Tool "${tool.descriptor.name}" is already registered.`);
    }
    this.tools.set(tool.descriptor.name, tool);
  }

  listTools(): string[] {
    return Array.from(this.tools.keys());
  }

  hasTool(name: string): boolean {
    return this.tools.has(name);
  }

  identify(name: string): Tool {
    const tool = this.tools.get(name);
    if (!tool) {
      throw new ToolNotFoundError(name);
    }
    return tool;
  }

  private validateInput(tool: Tool, input: unknown): void {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      throw new ToolValidationFailure(tool.descriptor.name, 'Input must be a JSON object.');
    }
    const schema = tool.descriptor.inputSchema;
    if (schema.type !== 'object' || !schema.properties) {
      throw new ToolValidationFailure(tool.descriptor.name, 'Invalid input schema (must be object).');
    }
    for (const paramName of schema.required ?? []) {
      if (!(paramName in (input as Record<string, unknown>))) {
        throw new ToolValidationFailure(tool.descriptor.name, `Required parameter "${paramName}" is missing.`);
      }
    }
    for (const [paramName, value] of Object.entries(input as Record<string, unknown>)) {
      if (paramName in schema.properties === false) {
        if (schema.additionalProperties === false) {
          throw new ToolValidationFailure(tool.descriptor.name, `Unknown parameter "${paramName}".`);
        }
        continue;
      }
      const paramSchema = schema.properties[paramName];
      if (paramSchema) {
        this.validateParam(tool.descriptor.name, paramName, value, paramSchema);
      }
    }
  }

  private validateParam(
    toolName: string,
    paramName: string,
    value: unknown,
    schema: import('./tool.js').ToolParameterSchema
  ): void {
    switch (schema.type) {
      case 'string': {
        if (typeof value !== 'string') {
          throw new ToolValidationFailure(toolName, `Parameter "${paramName}" must be a string.`);
        }
        if (schema.minLength !== undefined && value.length < schema.minLength) {
          throw new ToolValidationFailure(toolName, `Parameter "${paramName}" is too short (min ${schema.minLength}).`);
        }
        if (schema.maxLength !== undefined && value.length > schema.maxLength) {
          throw new ToolValidationFailure(toolName, `Parameter "${paramName}" is too long (max ${schema.maxLength}).`);
        }
        if (schema.enum && !schema.enum.includes(value)) {
          throw new ToolValidationFailure(toolName, `Parameter "${paramName}" must be one of: ${schema.enum.join(', ')}.`);
        }
        break;
      }
      case 'number': {
        if (typeof value !== 'number') {
          throw new ToolValidationFailure(toolName, `Parameter "${paramName}" must be a number.`);
        }
        if (schema.minimum !== undefined && value < schema.minimum) {
          throw new ToolValidationFailure(toolName, `Parameter "${paramName}" is below minimum ${schema.minimum}.`);
        }
        if (schema.maximum !== undefined && value > schema.maximum) {
          throw new ToolValidationFailure(toolName, `Parameter "${paramName}" exceeds maximum ${schema.maximum}.`);
        }
        break;
      }
      case 'boolean': {
        if (typeof value !== 'boolean') {
          throw new ToolValidationFailure(toolName, `Parameter "${paramName}" must be a boolean.`);
        }
        break;
      }
      case 'array': {
        if (!Array.isArray(value)) {
          throw new ToolValidationFailure(toolName, `Parameter "${paramName}" must be an array.`);
        }
        if (schema.items && value.length > 0) {
          for (const item of value) {
            this.validateParam(toolName, `${paramName}[index]`, item, schema.items);
          }
        }
        break;
      }
      case 'object': {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
          throw new ToolValidationFailure(toolName, `Parameter "${paramName}" must be an object.`);
        }
        if (schema.properties) {
          for (const [nestedName, nestedValue] of Object.entries(value as Record<string, unknown>)) {
            const nestedSchema = schema.properties[nestedName];
            if (nestedSchema) {
              this.validateParam(toolName, `${paramName}.${nestedName}`, nestedValue, nestedSchema);
            }
          }
        }
        break;
      }
    }
  }

  private checkPermission(tool: Tool, context: ToolExecutionContext): void {
    if (!this.permissionChecker(tool, context)) {
      const level = context.permissionLevel ?? tool.descriptor.annotations?.permissionLevel ?? 'elevated_confirm';
      if (this.auditLogger) {
        this.auditLogger.log({
          actor: context.userId ?? 'anonymous',
          action: tool.descriptor.name,
          target: `tool:${tool.descriptor.name}`,
          outcome: 'denied',
          metadata: {
            userId: context.userId,
            requiredPermission: String(level),
            reason: 'PermissionRequiredError',
          },
        });
      }
      throw new PermissionRequiredError(tool.descriptor.name, String(level));
    }
  }

  async execute<TInput = unknown, TOutput = unknown>(
    toolName: string,
    input: TInput,
    context: ToolExecutionContext = {}
  ): Promise<ToolResult<TOutput>> {
    // 1. Identify
    const tool = this.identify(toolName) as Tool<TInput, TOutput>;
    // 2. Validate
    this.validateInput(tool, input);
    // 3. Check permissions
    this.checkPermission(tool, context);
    // 4. Execute
    const start = Date.now();
    try {
      const output = await tool.execute(input, context);
      // 5. Verify
      if (!this.verifyOutput(tool, output)) {
        throw new ToolVerificationFailure(toolName, 'Output failed verification.');
      }
      // 6. Return
      return {
        toolName,
        output,
        success: true,
        durationMs: Date.now() - start,
      };
    } catch (error) {
      if (error instanceof ToolVerificationFailure) {
        throw error;
      }
      throw new ToolExecutionError(toolName, error instanceof Error ? error : undefined);
    }
  }
}