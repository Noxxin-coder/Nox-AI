import { join, resolve } from 'node:path';
import { createFileStorage } from '../persistence/file_storage.js';
import type { SkillEvalRunReport } from './eval_runner.js';

export const MAX_EVAL_RUNS = 50;

export interface EvalRunStore {
  save(report: SkillEvalRunReport): void;
  get(id: string): SkillEvalRunReport | undefined;
  list(limit?: number): SkillEvalRunReport[];
  count(): number;
}

function newestFirst(runs: readonly SkillEvalRunReport[], limit?: number): SkillEvalRunReport[] {
  const ordered = [...runs].reverse();
  if (typeof limit === 'number' && Number.isFinite(limit) && limit >= 0) {
    return ordered.slice(0, limit);
  }
  return ordered;
}

export class InMemoryEvalRunStore implements EvalRunStore {
  private readonly maxRuns: number;
  private readonly runs: SkillEvalRunReport[] = [];

  constructor(options: { maxRuns?: number } = {}) {
    this.maxRuns = options.maxRuns ?? MAX_EVAL_RUNS;
  }

  save(report: SkillEvalRunReport): void {
    const index = this.runs.findIndex((r) => r.id === report.id);
    if (index >= 0) {
      this.runs[index] = report;
    } else {
      this.runs.push(report);
    }
    this.trim();
  }

  get(id: string): SkillEvalRunReport | undefined {
    return this.runs.find((r) => r.id === id);
  }

  list(limit?: number): SkillEvalRunReport[] {
    return newestFirst(this.runs, limit);
  }

  count(): number {
    return this.runs.length;
  }

  private trim(): void {
    while (this.runs.length > this.maxRuns) {
      this.runs.shift();
    }
  }
}

export interface PersistentEvalRunStoreOptions {
  readonly dataDir: string;
  readonly maxRuns?: number;
}

export class PersistentEvalRunStore implements EvalRunStore {
  private readonly maxRuns: number;
  private readonly filePath: string;
  private readonly storage: ReturnType<typeof createFileStorage>;
  private runs: SkillEvalRunReport[];

  constructor(options: PersistentEvalRunStoreOptions) {
    this.maxRuns = options.maxRuns ?? MAX_EVAL_RUNS;
    this.storage = createFileStorage({ dataDir: options.dataDir, subdir: 'labs' });
    this.filePath = join(resolve(options.dataDir), 'labs', 'eval_runs.json');
    this.runs = this.hydrate();
  }

  private hydrate(): SkillEvalRunReport[] {
    const data = this.storage.safeReadJson<SkillEvalRunReport[]>(this.filePath, []);
    if (!Array.isArray(data)) {
      return [];
    }
    const valid = data.filter((r): r is SkillEvalRunReport => Boolean(r) && typeof r === 'object' && typeof (r as SkillEvalRunReport).id === 'string');
    return valid.slice(-this.maxRuns);
  }

  save(report: SkillEvalRunReport): void {
    const index = this.runs.findIndex((r) => r.id === report.id);
    if (index >= 0) {
      this.runs[index] = report;
    } else {
      this.runs.push(report);
    }
    this.trim();
    this.flush();
  }

  get(id: string): SkillEvalRunReport | undefined {
    return this.runs.find((r) => r.id === id);
  }

  list(limit?: number): SkillEvalRunReport[] {
    return newestFirst(this.runs, limit);
  }

  count(): number {
    return this.runs.length;
  }

  private trim(): void {
    while (this.runs.length > this.maxRuns) {
      this.runs.shift();
    }
  }

  private flush(): void {
    this.storage.atomicWrite(this.filePath, JSON.stringify(this.runs));
  }
}