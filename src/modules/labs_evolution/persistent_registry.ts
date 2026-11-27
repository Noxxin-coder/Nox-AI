import { join, resolve } from 'node:path';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import {
  type Feature,
  type BenchmarkResult,
  type PromotionRecord,
  type RollbackRecord,
  type FeatureStatus,
  EvolutionRegistry,
  FeatureValidationError,
  isStatusTransitionValid,
} from './feature_registry.js';
import { createFileStorage } from '../persistence/file_storage.js';

export interface PersistentEvolutionRegistryOptions {
  readonly dataDir: string;
}

export class PersistentEvolutionRegistry implements EvolutionRegistry {
  private readonly dataDir: string;
  private readonly registryPath: string;
  private readonly features = new Map<string, Feature>();

  constructor(options: PersistentEvolutionRegistryOptions) {
    this.dataDir = options.dataDir;
    this.registryPath = join(resolve(this.dataDir), 'labs', 'evolution_registry.json');
    mkdirSync(resolve(this.dataDir, 'labs'), { recursive: true });
    this.hydrate();
  }

  private hydrate(): void {
    this.features.clear();
    try {
      if (!existsSync(this.registryPath)) return;
      const content = readFileSync(this.registryPath, 'utf8');
      if (!content.trim()) return;
      const data = JSON.parse(content) as Feature[];
      for (const feature of data) {
        const id = feature.id ?? (feature.feature ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
        this.features.set(id, feature);
      }
    } catch {
      // Start fresh if corrupt.
    }
  }

  private flush(): void {
    mkdirSync(resolve(this.dataDir, 'labs'), { recursive: true });
    writeFileSync(this.registryPath, JSON.stringify([...this.features.values()]), { encoding: 'utf8', mode: 0o600 });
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
    this.flush();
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
    if (!isStatusTransitionValid(feature.status, newStatus)) {
      throw new Error(`Invalid status transition from "${feature.status}" to "${newStatus}".`);
    }
    const updated: Feature = { ...feature, status: newStatus, updatedAt: new Date().toISOString() };
    this.features.set(id, updated);
    this.flush();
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
    this.flush();
    return result;
  }

  promote(featureId: string, approver: string): PromotionRecord {
    const feature = this.features.get(featureId);
    if (!feature) {
      throw new Error(`Feature "${featureId}" not found; cannot promote.`);
    }
    const statusBefore = feature.status;
    this.updateStatus(featureId, 'promoted' as FeatureStatus);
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
    // Rollback is always allowed from 'promoted' regardless of transition order.
    const updated: Feature = { ...feature, status: 'rolled_back' as FeatureStatus, updatedAt: new Date().toISOString() };
    this.features.set(featureId, updated);
    this.flush();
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