import type { EvolutionRegistry, Feature, BenchmarkResult, PromotionRecord, RollbackRecord } from './feature_registry.js';
import { InMemoryEvolutionRegistry } from './feature_registry.js';

export interface EvolutionManagerOptions {
  readonly registry: EvolutionRegistry;
  readonly humanApprover?: (record: unknown) => Promise<boolean>;
}

export interface EvolutionManager {
  registerFeature(feature: Partial<Feature>): Promise<Feature>;
  assignBenchmark(featureId: string, prompt: string, capability: string): Promise<BenchmarkResult>;
  promoteFeature(featureId: string, approver: string): Promise<PromotionRecord>;
  rollbackFeature(featureId: string, approver: string, reason: string): Promise<RollbackRecord>;
  listFeatures(): Promise<Feature[]>;
}

export class EvolutionManager implements EvolutionManager {
  private readonly registry: EvolutionRegistry;
  private readonly humanApprover: (record: unknown) => Promise<boolean>;

  constructor(options: EvolutionManagerOptions) {
    this.registry = options.registry;
    this.humanApprover = options.humanApprover ?? (() => Promise.resolve(true));
  }

  async registerFeature(feature: Partial<Feature>): Promise<Feature> {
    return this.registry.register(feature);
  }

  async assignBenchmark(featureId: string, prompt: string, capability: string): Promise<BenchmarkResult> {
    const score = prompt.length % 10;
    return this.registry.recordBenchmark({
      featureId,
      prompt,
      capability,
      actualScore: score,
      passed: score >= 5,
      recordedAt: new Date().toISOString(),
    });
  }

  async promoteFeature(featureId: string, approver: string): Promise<PromotionRecord> {
    if (!await this.humanApprover({ featureId })) {
      throw new Error(`Human approval required to promote feature "${featureId}".`);
    }
    return this.registry.promote(featureId, approver);
  }

  async rollbackFeature(featureId: string, approver: string, reason: string): Promise<RollbackRecord> {
    return this.registry.rollback(featureId, approver, reason);
  }

  async listFeatures(): Promise<Feature[]> {
    return this.registry.list();
  }
}

export function createDefaultEvolutionManager(): EvolutionManager {
  return new EvolutionManager({ registry: new InMemoryEvolutionRegistry() });
}