import { StudioAccessError, StudioAssetError } from './errors.js';
import type { StudioAdapter, StudioJob, MediaType, JobStatus } from './types.js';
import type { StudioAssetStore } from './asset_store.js';
import { PrivacyPolicyViolationError } from '../core_router/errors.js';
import type { PrivacyMode } from '../core_router/provider_types.js';

export type AdapterLicenseInfo = import('./types.js').AdapterLicenseInfo;
export type StudioAdapterExtended = StudioAdapter;

export interface StudioWorkerRunnerOptions {
  readonly adapters: Record<MediaType, StudioAdapter>;
  readonly assetStore: StudioAssetStore;
  readonly auditLogger?: {
    log(entry: { actor: string; action: string; target: string; outcome: string; metadata?: Record<string, unknown> }): Promise<void>;
  };
  readonly concurrencyCap?: number;
  readonly onProgress?: (progress: number) => void;
  readonly fetch?: typeof fetch;
  readonly pollIntervalMs?: number;
  readonly timeoutMs?: number;
}

export interface RunnerJobRecord {
  readonly id: string;
  readonly userId: string;
  readonly prompt: string;
  readonly mediaType: MediaType;
  readonly parameters: Record<string, unknown>;
  readonly status: JobStatus;
  readonly progress: number;
  readonly createdAt: string;
  readonly startedAt?: string;
  readonly completedAt?: string;
  readonly error?: string;
  readonly cost?: number;
  readonly license?: string;
  readonly assetId?: string;
}

export class StudioWorkerRunner {
  private readonly adapters: Record<MediaType, StudioAdapter>;
  private readonly assetStore: StudioAssetStore;
  private readonly auditLogger: StudioWorkerRunnerOptions['auditLogger'];
  private readonly concurrencyCap: number;
  private readonly activeRuns = new Set<string>();
  private readonly abortControllers = new Map<string, AbortController>();
  private readonly progressCallbacks = new Map<string, (progress: number) => void>();
  private readonly jobs = new Map<string, RunnerJobRecord>();
  private readonly completions = new Map<string, Promise<void>>();
  private readonly onProgress?: (progress: number) => void;
  private readonly fetch?: typeof fetch;
  private readonly pollIntervalMs: number;
  private readonly timeoutMs: number;

  constructor(options: StudioWorkerRunnerOptions) {
    this.adapters = options.adapters;
    this.assetStore = options.assetStore;
    this.auditLogger = options.auditLogger;
    this.concurrencyCap = options.concurrencyCap ?? 3;
    this.onProgress = options.onProgress;
    this.fetch = options.fetch;
    this.pollIntervalMs = options.pollIntervalMs ?? 2000;
    this.timeoutMs = options.timeoutMs ?? 300000;
  }

  async submit(
    userId: string,
    prompt: string,
    mediaType: MediaType,
    parameters?: Record<string, unknown>,
    options?: { privacyMode?: PrivacyMode },
  ): Promise<RunnerJobRecord> {
    const adapter = this.adapters[mediaType];
    if (!adapter) {
      throw new Error(`No adapter configured for media type "${mediaType}".`);
    }

    const mode = adapter.mode ?? (adapter.configured ? 'cloud_api' : 'not_running');
    if (options?.privacyMode === 'local' && mode === 'cloud_api') {
      throw new PrivacyPolicyViolationError(
        `privacyMode "local" blocks cloud Studio worker for "${mediaType}". Configure a loopback Sovereign local worker instead.`,
      );
    }

    const job: RunnerJobRecord = {
      id: `studio_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      userId,
      prompt,
      mediaType,
      parameters: parameters ?? {},
      status: 'queued',
      progress: 0,
      createdAt: new Date().toISOString(),
      license: adapter.license,
    };

    this.jobs.set(job.id, job);

    await this.auditLogger?.log({
      actor: userId,
      action: 'studio_job.submit',
      target: job.id,
      outcome: 'success',
      metadata: { mediaType },
    });

    const run = this.runJob(job, adapter);
    this.completions.set(job.id, run);
    void run.finally(() => this.completions.delete(job.id));
    return job;
  }

  /**
   * Awaits a job's completion (bounded by timeoutMs) and returns the settled
   * record. Used on serverless hosts where the Lambda freezes after the HTTP
   * response, so fast jobs must settle before responding.
   */
  async waitForJob(userId: string, jobId: string, timeoutMs = 25_000): Promise<RunnerJobRecord | undefined> {
    const completion = this.completions.get(jobId);
    if (completion) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          completion,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, timeoutMs);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    return this.getJobStatus(userId, jobId);
  }

  async cancelJob(userId: string, jobId: string): Promise<void> {
    const owner = this.resolveJobOwner(jobId);
    if (owner !== undefined && owner !== userId) {
      await this.auditLogger?.log({
        actor: userId,
        action: 'studio_job.cancel',
        target: jobId,
        outcome: 'denied',
        metadata: { ownerId: owner },
      });
      throw new StudioAccessError('cancel', 'job', userId, jobId, owner);
    }

    const controller = this.abortControllers.get(jobId);
    if (controller) {
      controller.abort();
    }

    await this.auditLogger?.log({
      actor: userId,
      action: 'studio_job.cancel',
      target: jobId,
      outcome: 'success',
    });
  }

  listJobs(userId: string): RunnerJobRecord[] {
    return [...this.jobs.values()].filter((job) => job.userId === userId);
  }

  get activeJobCount(): number {
    return this.activeRuns.size;
  }

  async shutdown(timeoutMs = 15000): Promise<{ drainedJobs: number; abortedJobs: number; timedOut: boolean }> {
    const initialActive = this.activeRuns.size;
    if (initialActive === 0) {
      return { drainedJobs: 0, abortedJobs: 0, timedOut: false };
    }
    const deadline = Date.now() + timeoutMs;
    while (this.activeRuns.size > 0 && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
    if (this.activeRuns.size === 0) {
      return { drainedJobs: initialActive, abortedJobs: 0, timedOut: false };
    }
    // Timed out — abort remaining jobs.
    const aborted = this.activeRuns.size;
    for (const controller of this.abortControllers.values()) {
      controller.abort();
    }
    // Wait briefly for abort to propagate.
    const abortDeadline = Date.now() + 2000;
    while (this.activeRuns.size > 0 && Date.now() < abortDeadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
    return { drainedJobs: 0, abortedJobs: aborted, timedOut: true };
  }

  setProgressCallback(jobId: string, callback: (progress: number) => void): void {
    this.progressCallbacks.set(jobId, callback);
  }

  async getJobStatus(userId: string, jobId: string): Promise<RunnerJobRecord | undefined> {
    const job = this.jobs.get(jobId);
    if (!job) {
      return undefined;
    }
    if (job.userId !== userId) {
      throw new StudioAccessError('read', 'job', userId, jobId, job.userId);
    }
    return job;
  }

  private resolveJobOwner(jobId: string): string | undefined {
    return this.jobs.get(jobId)?.userId;
  }

  private updateProgress(jobId: string, progress: number): void {
    const job = this.jobs.get(jobId);
    if (job) {
      this.jobs.set(jobId, { ...job, progress });
    }
    this.progressCallbacks.get(jobId)?.(progress);
  }

  private async runJob(job: RunnerJobRecord, adapter: StudioAdapter): Promise<void> {
    if (this.activeRuns.size >= this.concurrencyCap) {
      await new Promise<void>(resolve => setTimeout(resolve, 50));
    }

    this.jobs.set(job.id, { ...job, status: 'running', startedAt: new Date().toISOString() });
    const controller = new AbortController();
    this.abortControllers.set(job.id, controller);
    this.activeRuns.add(job.id);

    await this.auditLogger?.log({
      actor: job.userId,
      action: 'studio_job.start',
      target: job.id,
      outcome: 'success',
      metadata: { mediaType: job.mediaType },
    });

    try {
      this.updateProgress(job.id, 10);
      const result = await adapter.generate(
        { ...job, status: 'running' },
        {
          abortSignal: controller.signal,
          assetStore: this.assetStore,
          onProgress: this.onProgress,
          fetch: this.fetch,
          pollIntervalMs: this.pollIntervalMs,
          timeoutMs: this.timeoutMs,
        },
      );
      this.updateProgress(job.id, 90);

      if (controller.signal.aborted) {
        this.jobs.set(job.id, {
          ...job,
          status: 'cancelled',
          completedAt: new Date().toISOString(),
        });
        return;
      }

      let assetId: string | undefined;
      if (result.mimeType && (typeof result.content === 'string' || result.content instanceof Uint8Array)) {
        try {
          const asset = await this.assetStore.saveAsset(job.userId, result.mimeType, result.content);
          assetId = asset.id;
        } catch (error) {
          if (error instanceof StudioAssetError && error.code === 'invalid_mime') {
            const mdAsset = await this.assetStore.saveAsset(job.userId, 'text/markdown', result.content);
            assetId = mdAsset.id;
          } else {
            throw error;
          }
        }
      }

      this.updateProgress(job.id, 100);
      this.jobs.set(job.id, {
        ...job,
        status: 'completed',
        progress: 100,
        completedAt: new Date().toISOString(),
        cost: result.cost,
        license: result.license ?? job.license,
        assetId,
      });

      await this.auditLogger?.log({
        actor: job.userId,
        action: 'studio_job.complete',
        target: job.id,
        outcome: 'success',
        metadata: { mediaType: job.mediaType, cost: result.cost, assetId },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Adapter execution failed.';
      this.jobs.set(job.id, {
        ...job,
        status: 'failed',
        completedAt: new Date().toISOString(),
        error: message,
      });

      await this.auditLogger?.log({
        actor: job.userId,
        action: 'studio_job.fail',
        target: job.id,
        outcome: 'error',
        metadata: { mediaType: job.mediaType, error: message },
      });
    } finally {
      this.activeRuns.delete(job.id);
      this.abortControllers.delete(job.id);
    }
  }
}