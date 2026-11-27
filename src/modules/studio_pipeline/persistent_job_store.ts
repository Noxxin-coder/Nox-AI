import { join } from 'node:path';
import { createFileStorage } from '../persistence/file_storage.js';
import { StudioAccessError, StudioAssetError } from './errors.js';
import type { StudioJob, JobStatus, MediaType, StudioJobOptions } from './types.js';

const RESTART_RECOVERY_MARKER = 'Interrupted by server restart';

export interface PersistentStudioJobStoreOptions {
  readonly dataDir?: string;
  readonly auditLogger?: {
    log(entry: { actor: string; action: string; target: string; outcome: string; metadata?: Record<string, unknown> }): Promise<void>;
  };
}

export interface StudioJobPatch {
  readonly status?: JobStatus;
  readonly progress?: number;
  readonly error?: string;
  readonly completedAt?: string;
  readonly cost?: number;
  readonly license?: string;
  readonly metadata?: Record<string, unknown>;
}

export class PersistentStudioJobStore {
  private readonly storage: ReturnType<typeof createFileStorage>;
  private readonly jobs = new Map<string, StudioJob>();
  private readonly userJobs = new Map<string, Set<string>>();
  private readonly auditLogger: PersistentStudioJobStoreOptions['auditLogger'];
  private readonly crashRecoveryOnBoot = true;

  constructor(options: PersistentStudioJobStoreOptions = {}) {
    this.storage = createFileStorage({ dataDir: options.dataDir ?? '/tmp/nox-studio-jobs-nonexistent', subdir: 'studio/jobs' });
    this.auditLogger = options.auditLogger;
    if (this.crashRecoveryOnBoot) {
      this.recoverOrphanedJobs();
    }
  }

  private jobsPath(): string {
    return join(this.storage.subdir, 'jobs.json');
  }

  private recoverOrphanedJobs(): void {
    const jobs = this.storage.safeReadJson<StudioJob[]>(this.jobsPath(), []);
    if (!Array.isArray(jobs)) {
      return;
    }
    let changed = false;
    for (const job of jobs) {
      if (job.status === 'running') {
        const recovered: StudioJob = {
          ...job,
          status: 'failed',
          error: RESTART_RECOVERY_MARKER,
          completedAt: new Date().toISOString(),
        };
        this.jobs.set(job.id, recovered);
        const userSet = this.userJobs.get(recovered.userId ?? '') ?? new Set<string>();
        userSet.add(recovered.id);
        this.userJobs.set(recovered.userId ?? '', userSet);
        changed = true;
      } else {
        // Load other statuses as-is
        this.jobs.set(job.id, job);
        const userSet = this.userJobs.get(job.userId ?? '') ?? new Set<string>();
        userSet.add(job.id);
        this.userJobs.set(job.userId ?? '', userSet);
      }
    }
    if (changed) {
      this.persist();
    }
  }

  private persist(): void {
    const allJobs = Array.from(this.jobs.values());
    this.storage.atomicWrite(this.jobsPath(), JSON.stringify(allJobs));
  }

  async createJob(userId: string, options: StudioJobOptions): Promise<StudioJob> {
    const now = new Date().toISOString();
    const job: StudioJob = {
      id: `studio_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      mediaType: options.mediaType,
      status: 'queued',
      prompt: options.prompt,
      parameters: options.parameters ?? {},
      progress: 0,
      userId,
      createdAt: now,
      cost: undefined,
      license: undefined,
      metadata: {},
    };
    this.jobs.set(job.id, job);
    const userSet = this.userJobs.get(userId) ?? new Set<string>();
    userSet.add(job.id);
    this.userJobs.set(userId, userSet);
    this.persist();
    return job;
  }

  async getJob(userId: string, jobId: string): Promise<StudioJob> {
    const owner = this.resolveJobOwner(jobId);
    if (owner !== undefined && owner !== userId) {
      await this.auditLogger?.log({
        actor: userId,
        action: 'studio_job.read',
        target: jobId,
        outcome: 'denied',
        metadata: { ownerId: owner },
      });
      throw new StudioAccessError('read', 'job', userId, jobId, owner);
    }
    const job = this.jobs.get(jobId);
    if (!job) {
      throw new StudioAccessError('read', 'job', userId, jobId, userId);
    }
    if (job.userId !== userId) {
      throw new StudioAccessError('read', 'job', userId, jobId, job.userId ?? userId);
    }
    return job;
  }

  async listJobs(userId: string): Promise<StudioJob[]> {
    const jobIds = this.userJobs.get(userId) ?? new Set<string>();
    const result: StudioJob[] = [];
    for (const jobId of jobIds) {
      const job = this.jobs.get(jobId);
      if (job && job.userId === userId) {
        result.push(job);
      }
    }
    return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async transition(userId: string, jobId: string, status: JobStatus, patch?: StudioJobPatch): Promise<StudioJob> {
    const job = await this.getJob(userId, jobId);
    if (status === job.status) {
      return job;
    }
    const { assertValidTransition } = await import('./types.js');
    assertValidTransition(job.status, status);
    const next: StudioJob = { ...job, status, ...(patch ?? {}) };
    if (status === 'running') {
      next.startedAt = new Date().toISOString();
    }
    if (status === 'completed') {
      next.completedAt = new Date().toISOString();
      next.progress = 100;
    }
    this.jobs.set(jobId, next);
    this.persist();
    return next;
  }

  async cancelJob(userId: string, jobId: string): Promise<StudioJob> {
    const job = await this.getJob(userId, jobId);
    if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
      return job;
    }
    const next = await this.transition(userId, jobId, 'cancelled');
    return next;
  }

  async deleteJob(userId: string, jobId: string): Promise<boolean> {
    const owner = this.resolveJobOwner(jobId);
    if (owner !== undefined && owner !== userId) {
      await this.auditLogger?.log({
        actor: userId,
        action: 'studio_job.delete',
        target: jobId,
        outcome: 'denied',
        metadata: { ownerId: owner },
      });
      throw new StudioAccessError('delete', 'job', userId, jobId, owner);
    }
    const job = this.jobs.get(jobId);
    if (!job || job.userId !== userId) {
      return false;
    }
    this.jobs.delete(jobId);
    const userSet = this.userJobs.get(userId) ?? new Set<string>();
    userSet.delete(jobId);
    this.userJobs.set(userId, userSet);
    this.persist();
    return true;
  }

  private resolveJobOwner(jobId: string): string | undefined {
    for (const [userId, set] of this.userJobs) {
      if (set.has(jobId) && this.jobs.get(jobId)?.userId === userId) {
        return userId;
      }
    }
    return undefined;
  }
}
