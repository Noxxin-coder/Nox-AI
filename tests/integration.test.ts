import { describe, expect, it } from 'vitest';
import { NoxAgentOrchestrator } from '../src/modules/agent_orchestrator/index.js';
import { CoreRouter, type Capability, type CompletionRequest } from '../src/modules/core_router/index.js';
import { SkillRegistry } from '../src/modules/skill_registry/index.js';
import { FileSystemSkillLoader } from '../src/modules/skill_registry/loader.js';
import { ToolGateway } from '../src/modules/tool_gateway/index.js';
import { InMemoryPartitionedMemoryStore } from '../src/modules/memory_system/store.js';
import { InMemoryEvolutionRegistry } from '../src/modules/labs_evolution/feature_registry.js';
import { EvolutionManager } from '../src/modules/labs_evolution/manager.js';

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

function makeRouter(): CoreRouter {
  const provider = {
    id: 'p1',
    capabilities: ['chat', 'reasoning'] as const,
    configured: true,
    complete: async (_request: CompletionRequest): Promise<{ content: string; providerId: string; model: string; capability: Capability; attempts: readonly string[]; fallbackUsed: boolean }> => ({ content: 'ok content', providerId: 'p1', model: 'mock', capability: 'chat', attempts: ['p1'], fallbackUsed: false }),
    stream: async (_request: CompletionRequest, _onToken: unknown): Promise<{ content: string; providerId: string; model: string; capability: Capability; attempts: readonly string[]; fallbackUsed: boolean }> => ({ content: 'ok content', providerId: 'p1', model: 'mock', capability: 'chat', attempts: ['p1'], fallbackUsed: false }),
  };
  return new CoreRouter({
    adapters: [
      { adapter: provider, registration: { id: provider.id, kind: 'fake', capabilities: provider.capabilities, configured: provider.configured } },
    ],
  });
}

describe('integration: modular wiring', () => {
  it('assembles core router, skills, memory, tools, labs for a complex task', async () => {
    const loader = new FileSystemSkillLoader();
    const skillRegistry = new SkillRegistry({ loader });
    await skillRegistry.loadAllSkillPacks('./skills');
    const skills = skillRegistry.listSkills();
    expect(skills.length).toBe(10);

    const toolGateway = new ToolGateway({ tools: [echoTool] });
    const memory = new InMemoryPartitionedMemoryStore();
    const labs = new EvolutionManager({ registry: new InMemoryEvolutionRegistry() });

    const coreRouter = makeRouter();

    const orchestrator = new NoxAgentOrchestrator({
      coreRouter,
      skillRegistry,
      toolGateway,
      memory,
      budgets: { maxSteps: 3, maxParallelTasks: 2, maxToolCalls: 2, timeoutSeconds: 5 },
      critic: async () => ({ ok: true, feedback: undefined }),
      planner: async () => ({
        planId: 'plan-1',
        rationale: 'complex integration task',
        steps: [
          { id: 's1', role: 'PLANNER', action: 'plan', status: 'pending' },
          { id: 's2', role: 'CORE', action: 'chat', status: 'pending', skillId: 'coding-software' },
        ],
      }),
    });

    const result = await orchestrator.run({ message: 'complex research task across multiple domains', mode: 'research', forceComplex: true });
    expect(result.events.some((e) => e.status === 'executing')).toBe(true);
    expect(result.steps.length).toBeGreaterThan(0);
  });
});