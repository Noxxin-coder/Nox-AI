export type FeatureStatus =
  | 'discovered'
  | 'benchmarking'
  | 'proposed'
  | 'approved'
  | 'rejected'
  | 'promoted'
  | 'rolled_back';

export interface Feature {
  readonly feature: string;
  readonly source: string;
  readonly capability: string;
  readonly requirements: readonly string[];
  readonly commercialLicense: string;
  readonly estimatedCost: number;
  readonly compatibility: string;
  readonly benchmarkScore?: number;
  readonly status: FeatureStatus;
  readonly id?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface BenchmarkResult {
  readonly featureId: string;
  readonly prompt: string;
  readonly capability: string;
  readonly actualScore?: number;
  readonly passed: boolean;
  readonly notes?: string;
  readonly recordedAt: string;
}

export interface PromotionRecord {
  readonly featureId: string;
  readonly promotedAt: string;
  readonly approver: string;
  readonly notes?: string;
  readonly statusBefore: FeatureStatus;
}

export interface RollbackRecord {
  readonly featureId: string;
  readonly rolledBackAt: string;
  readonly approver: string;
  readonly notes?: string;
  readonly reason: string;
}

export class FeatureValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FeatureValidationError';
  }
}

export const FEATURE_STATUS_ORDER: Record<FeatureStatus, number> = {
  discovered: 0,
  benchmarking: 1,
  proposed: 2,
  approved: 3,
  rejected: 3,
  promoted: 4,
  rolled_back: 2,
};

export function isStatusTransitionValid(from: FeatureStatus, to: FeatureStatus): boolean {
  return FEATURE_STATUS_ORDER[to] >= FEATURE_STATUS_ORDER[from];
}

export function isPromotable(status: FeatureStatus): boolean {
  return status === 'approved' || status === 'benchmarking';
}

export function isRollbackable(status: FeatureStatus): boolean {
  return status === 'promoted';
}

export { PersistentEvolutionRegistry } from './persistent_registry.js';

export interface EvolutionRegistry {
  register(feature: Partial<Feature>): Feature;
  get(id: string): Feature | undefined;
  list(): Feature[];
  updateStatus(id: string, newStatus: FeatureStatus): Feature;
  recordBenchmark(result: BenchmarkResult): BenchmarkResult;
  promote(featureId: string, approver: string): PromotionRecord;
  rollback(featureId: string, approver: string, reason: string): RollbackRecord;
}

export class InMemoryEvolutionRegistry implements EvolutionRegistry {
  private readonly features: Map<string, Feature>;

  constructor() {
    this.features = new Map();
  }

  register(feature: Partial<Feature>): Feature {
    const id = feature.id ?? (feature.feature ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    if (!id) {
      throw new FeatureValidationError('Feature id is required.');
    }
    if (this.features.has(id)) {
      throw new FeatureValidationError(`Feature "${id}" already registered.`);
    }
    const full: Feature = {
      feature: feature.feature ?? id,
      source: feature.source ?? 'unknown',
      capability: feature.capability ?? 'chat',
      requirements: feature.requirements ?? [],
      commercialLicense: feature.commercialLicense ?? 'MIT',
      estimatedCost: feature.estimatedCost ?? 0,
      compatibility: feature.compatibility ?? 'any',
      benchmarkScore: feature.benchmarkScore,
      status: feature.status ?? 'discovered',
      id,
      createdAt: feature.createdAt ?? new Date().toISOString(),
      updatedAt: feature.updatedAt ?? new Date().toISOString(),
    };
    this.features.set(id, full);
    return full;
  }

  get(id: string): Feature | undefined {
    return this.features.get(id);
  }

  list(): Feature[] {
    return Array.from(this.features.values());
  }

  updateStatus(id: string, newStatus: FeatureStatus): Feature {
    const feature = this.features.get(id);
    if (!feature) {
      throw new Error(`Feature "${id}" not found.`);
    }
    const updated: Feature = { ...feature, status: newStatus, updatedAt: new Date().toISOString() };
    this.features.set(id, updated);
    return updated;
  }

  recordBenchmark(result: BenchmarkResult): BenchmarkResult {
    const existing = this.features.get(result.featureId);
    if (!existing) {
      throw new Error(`Feature "${result.featureId}" not registered; cannot record benchmark.`);
    }
    const updated: Feature = {
      ...existing,
      status: result.passed ? 'benchmarking' : 'rejected',
      benchmarkScore: result.actualScore,
      updatedAt: new Date().toISOString(),
    };
    this.features.set(result.featureId, updated);
    return result;
  }

  promote(featureId: string, approver: string): PromotionRecord {
    const feature = this.features.get(featureId);
    if (!feature) {
      throw new Error(`Feature "${featureId}" not found; cannot promote.`);
    }
    const statusBefore = feature.status;
    this.updateStatus(featureId, 'promoted');
    const record: PromotionRecord = {
      featureId,
      promotedAt: new Date().toISOString(),
      approver,
      statusBefore,
      notes: `Promoted feature "${feature.feature}" after human approval.`,
    };
    return record;
  }

  rollback(featureId: string, approver: string, reason: string): RollbackRecord {
    const feature = this.features.get(featureId);
    if (!feature) {
      throw new Error(`Feature "${featureId}" not found; cannot roll back.`);
    }
    this.updateStatus(featureId, 'rolled_back');
    const record: RollbackRecord = {
      featureId,
      rolledBackAt: new Date().toISOString(),
      approver,
      notes: reason,
      reason,
    };
    return record;
  }
}
