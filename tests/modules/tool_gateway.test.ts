import { describe, expect, it } from 'vitest';
import { ToolGateway } from '../../src/modules/tool_gateway/index.js';
import {
  ToolNotFoundError,
  ToolValidationFailure,
  ToolExecutionError,
  ToolVerificationFailure,
  PermissionRequiredError,
} from '../../src/modules/tool_gateway/errors.js';

const echoTool = {
  descriptor: {
    name: 'echo',
    description: 'Echo a string back',
    inputSchema: {
      type: 'object' as const,
      properties: { text: { type: 'string' as const, minLength: 1 } },
      required: ['text'],
      additionalProperties: false,
    },
    annotations: { permissionLevel: 'read_only' },
  },
  execute: async (input: { text: string }) => `<untrusted_content>\n${input.text}\n</untrusted_content>`,
};

const elevatedTool = {
  descriptor: {
    name: 'elevated_action',
    description: 'A tool that requires approval',
    inputSchema: { type: 'object' as const, properties: {}, required: [] },
    annotations: { permissionLevel: 'elevated_confirm' },
  },
  execute: async () => 'done',
};

describe('tool_gateway', () => {
  it('registers and executes a tool', async () => {
    const gateway = new ToolGateway({ tools: [echoTool] });
    const result = await gateway.execute('echo', { text: 'hello' }, { userId: 'user1' });
    expect(result.success).toBe(true);
    expect(result.toolName).toBe('echo');
    expect(result.output).toContain('<untrusted_content>');
  });

  it('throws ToolNotFoundError for unknown tool', async () => {
    const gateway = new ToolGateway({ tools: [] });
    await expect(gateway.execute('unknown', {}, { userId: 'u1' })).rejects.toThrow(ToolNotFoundError);
  });

  it('throws ToolValidationFailure for missing required param', async () => {
    const gateway = new ToolGateway({ tools: [echoTool] });
    await expect(gateway.execute('echo', {}, { userId: 'u1' })).rejects.toThrow(ToolValidationFailure);
  });

  it('throws PermissionRequiredError for unapproved elevated tool (runtime enforcement)', async () => {
    const gateway = new ToolGateway({ tools: [echoTool, elevatedTool] });
    await expect(gateway.execute('elevated_action', {}, { userId: 'u1' })).rejects.toThrow(PermissionRequiredError);
  });

  it('permits an elevated tool when approved', async () => {
    const gateway = new ToolGateway({ tools: [echoTool, elevatedTool] });
    const result = await gateway.execute('elevated_action', {}, { userId: 'u1', approved: true });
    expect(result.success).toBe(true);
    expect(result.output).toBe('done');
  });

  it('throws ToolExecutionError when tool throws', async () => {
    const badTool = {
      descriptor: {
        name: 'bad',
        description: 'fails',
        inputSchema: { type: 'object' as const, properties: {}, required: [] },
        annotations: { permissionLevel: 'read_only' },
      },
      execute: async () => { throw new Error('boom'); },
    };
    const gateway = new ToolGateway({ tools: [badTool] });
    await expect(gateway.execute('bad', {}, { userId: 'u1' })).rejects.toThrow(ToolExecutionError);
  });

  it('throws ToolVerificationFailure when output fails verification', async () => {
    const badTool = {
      descriptor: {
        name: 'verify-fail',
        description: 'fails verify',
        inputSchema: { type: 'object' as const, properties: {}, required: [] },
        annotations: { permissionLevel: 'read_only' },
      },
      execute: async () => 'bad output',
    };
    const gateway = new ToolGateway({ tools: [badTool], verifyOutput: () => false });
    await expect(gateway.execute('verify-fail', {}, { userId: 'u1' })).rejects.toThrow(ToolVerificationFailure);
  });
});