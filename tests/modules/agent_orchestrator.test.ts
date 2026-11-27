import { describe, expect, it } from 'vitest';
import { NoxAgentOrchestrator } from '../../src/modules/agent_orchestrator/index.js';
import { CoreRouter, type Capability, type CompletionRequest, type InteractionMode } from '../../src/modules/core_router/index.js';
import { InMemoryProviderRegistry } from '../../src/modules/core_router/provider_registry.js';
import { InMemoryPartitionedMemoryStore } from '../../src/modules/memory_system/store.js';
import { SkillRegistry } from '../../src/modules/skill_registry/loader.js';
import { FileSystemSkillLoader } from '../../src/modules/skill_registry/loader.js';
import { ToolGateway } from '../../src/modules/tool_gateway/gateway.js';
import { webTools } from '../../src/modules/tool_gateway/web_tools.js';

class FakeProvider {
  readonly id = 'p1';
  readonly capabilities: readonly Capability[] = ['chat', 'reasoning'];
  readonly configured = true;
  async complete(_request: CompletionRequest): Promise<{ content: string; providerId: string; model: string; capability: Capability; attempts: readonly string[]; fallbackUsed: boolean }> {
    return { content: 'ok content', providerId: this.id, model: 'mock', capability: 'chat', attempts: [this.id], fallbackUsed: false };
  }
  async stream(_request: CompletionRequest, _onToken: (token: string) => void): Promise<{ content: string; providerId: string; model: string; capability: Capability; attempts: readonly string[]; fallbackUsed: boolean }> {
    return this.complete(_request);
  }
}

function makeRouter(): CoreRouter {
  const provider = new FakeProvider();
  const adapter = {
    id: provider.id,
    capabilities: provider.capabilities,
    configured: provider.configured,
    complete: provider.complete.bind(provider),
    stream: provider.stream.bind(provider),
  };
  return new CoreRouter({
    adapters: [
      { adapter, registration: { id: adapter.id, kind: 'fake', capabilities: adapter.capabilities, configured: adapter.configured } },
    ],
  });
}

describe('agent_orchestrator', () => {
  it('uses fast path for simple queries', async () => {
    const orchestrator = new NoxAgentOrchestrator({
      coreRouter: makeRouter(),
      skillRegistry: new SkillRegistry({ loader: new FileSystemSkillLoader() }),
      toolGateway: new ToolGateway({ tools: [webTools.fetch] }),
      memory: new InMemoryPartitionedMemoryStore(),
      budgets: { maxSteps: 3, maxParallelTasks: 2, maxToolCalls: 2, timeoutSeconds: 5 },
    });
    const result = await orchestrator.run({ message: 'hi', mode: 'normal', forceComplex: false });
    expect(result.ok).toBe(true);
    expect(result.content).toBe('ok content');
  });

  it('returns partial structured summary when max_steps budget exceeded', async () => {
    const orchestrator = new NoxAgentOrchestrator({
      coreRouter: makeRouter(),
      skillRegistry: new SkillRegistry({ loader: new FileSystemSkillLoader() }),
      toolGateway: new ToolGateway({ tools: [webTools.fetch] }),
      memory: new InMemoryPartitionedMemoryStore(),
      budgets: { maxSteps: 1, maxParallelTasks: 2, maxToolCalls: 2, timeoutSeconds: 5 },
      planner: async () => ({
        planId: 'plan-1',
        rationale: 'complex task',
        steps: [
          { id: 's1', role: 'PLANNER', action: 'plan', status: 'pending' },
          { id: 's2', role: 'CORE', action: 'chat', status: 'pending' },
        ],
      }),
    });
    const result = await orchestrator.run({ message: 'build a complex multi-domain system plan', mode: 'normal', forceComplex: true });
    expect(result.budgetHit).toBe(true);
    expect(result.summary).toContain('Budget hit');
  });
});
