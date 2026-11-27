export type ToolPermission = 'read_only' | 'user_confirm' | 'elevated_confirm';

export interface ToolParameterSchema {
  readonly type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  readonly description?: string;
  readonly properties?: Record<string, ToolParameterSchema>;
  readonly required?: readonly string[];
  readonly items?: ToolParameterSchema;
  readonly enum?: readonly (string | number | boolean)[];
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly format?: string;
}

export interface ToolInputSchema {
  readonly type: 'object';
  readonly properties: Record<string, ToolParameterSchema>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
}

export interface McpToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: ToolInputSchema;
  readonly outputSchema?: ToolInputSchema;
  readonly annotations?: Record<string, unknown>;
}

export interface ToolExecutionContext {
  readonly userId?: string;
  readonly approved?: boolean;
  readonly permissionLevel?: ToolPermission;
  readonly metadata?: Record<string, unknown>;
}

export interface ToolResult<T = unknown> {
  readonly toolName: string;
  readonly output: T;
  readonly success: boolean;
  readonly error?: string;
  readonly durationMs?: number;
  readonly metadata?: Record<string, unknown>;
}

export interface Tool<TInput = unknown, TOutput = unknown> {
  readonly descriptor: McpToolDescriptor;
  execute(input: TInput, context: ToolExecutionContext): Promise<TOutput>;
}