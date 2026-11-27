import { describe, expect, it } from 'vitest';
import { InMemoryEvolutionRegistry } from '../../src/modules/labs_evolution/feature_registry.js';
import { EvolutionManager } from '../../src/modules/labs_evolution/manager.js';

describe('labs_evolution', () => {
  it('registers a feature', async () => {
    const registry = new InMemoryEvolutionRegistry();
    const feature = registry.register({
      feature: 'vector-search-v2',
      source: 'agent',
      capability: 'embedding',
      requirements: ['gpu'],
      commercialLicense: 'Commercial-Capped',
      estimatedCost: 0.02,
      compatibility: 'linux',
      status: 'discovered',
    });
    expect(feature.status).toBe('discovered');
    expect(registry.list().length).toBe(1);
  });

  it('records benchmark results', async () => {
    const registry = new InMemoryEvolutionRegistry();
    registry.register({
      feature: 'eval-harness',
      source: 'manual',
      capability: 'chat',
      commercialLicense: 'MIT',
      estimatedCost: 0.0,
      compatibility: 'any',
      status: 'benchmarking',
    });
    const result = registry.recordBenchmark({
      featureId: 'eval-harness',
      prompt: 'test prompt for scoring',
      capability: 'chat',
      passed: true,
      recordedAt: new Date().toISOString(),
    });
    expect(result.passed).toBe(true);
    expect(registry.get('eval-harness')?.status).toBe('benchmarking');
  });

  it('requires human approval before promotion', async () => {
    const manager = new EvolutionManager({ registry: new InMemoryEvolutionRegistry(), humanApprover: async () => false });
    await expect(manager.promoteFeature('eval-harness', 'human')).rejects.toThrow(/approval/i);
  });

  it('allows approved promotion and rollback with approver', async () => {
    const manager = new EvolutionManager({ registry: new InMemoryEvolutionRegistry() });
    manager.registerFeature({ feature: 'eval-harness', source: 'manual', capability: 'chat', commercialLicense: 'MIT', estimatedCost: 0, compatibility: 'any', status: 'approved' });
    const promotion = await manager.promoteFeature('eval-harness', 'human');
    expect(promotion.statusBefore).toBe('approved');
    const rollback = await manager.rollbackFeature('eval-harness', 'human', 'no longer needed');
    expect(rollback.featureId).toBe('eval-harness');
  });
});
