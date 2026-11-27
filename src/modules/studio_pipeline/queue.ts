import { isValidTransition, type JobStatus, type MediaType, type StudioAdapter, type StudioJob, type StudioJobOptions } from './types.js';

export interface StudioJobQueueOptions {
  readonly adapters: Record<MediaType, StudioAdapter>;
}

export class StudioJobQueue {
  private readonly jobs: Map<string, StudioJob>;
  private readonly adapters: Record<MediaType, StudioAdapter>;
  private jobCounter = 0;

  constructor(options: StudioJobQueueOptions) {
    this.jobs = new Map();
    this.adapters = options.adapters;
  }

  private generateId(): string {
    return `studio_${Date.now().toString(36)}_${(this.jobCounter += 1).toString(36)}`;
  }

  getAdapter(mediaType: MediaType): StudioAdapter {
    const adapter = this.adapters[mediaType];
    if (!adapter) {
      throw new Error(`No studio adapter configured for media type "${mediaType}".`);
    }
    return adapter;
  }

  async createJob(options: StudioJobOptions): Promise<StudioJob> {
    const now = new Date().toISOString();
    const adapter = this.getAdapter(options.mediaType);
    const job: StudioJob = {
      id: this.generateId(),
      mediaType: options.mediaType,
      status: 'queued',
      prompt: options.prompt,
      parameters: options.parameters ?? {},
      progress: 0,
      userId: options.userId,
      createdAt: now,
      cost: undefined,
      license: adapter.license,
      metadata: {},
    };
    this.jobs.set(job.id, job);
    return job;
  }

  getJob(id: string): StudioJob | undefined {
    return this.jobs.get(id);
  }

  async transition(id: string, status: JobStatus): Promise<StudioJob> {
    const job = this.jobs.get(id);
    if (!job) {
      throw new Error(`Studio job "${id}" not found.`);
    }
    if (status === job.status) {
      return job;
    }
    if (!isValidTransition(job.status, status)) {
      throw new Error(`Invalid job state transition: "${job.status}" -> "${status}".`);
    }

    const now = new Date().toISOString();
    const next: StudioJob = { ...job, status };
    if (status === 'running') {
      next.startedAt = now;
    } else if (status === 'completed' || status === 'failed' || status === 'cancelled') {
      next.completedAt = now;
      if (status === 'completed') {
        next.progress = 100;
      }
    }
    this.jobs.set(id, next);
    return next;
  }

  async cancelJob(id: string): Promise<StudioJob> {
    const job = this.jobs.get(id);
    if (!job) {
      throw new Error(`Studio job "${id}" not found.`);
    }
    if (job.status === 'completed' || job.status === 'cancelled') {
      return job;
    }
    return this.transition(id, 'cancelled');
  }

  async runJob(id: string): Promise<StudioJob> {
    const job = this.jobs.get(id);
    if (!job) {
      throw new Error(`Studio job "${id}" not found.`);
    }
    const adapter = this.getAdapter(job.mediaType);

    await this.transition(id, 'running');
    try {
      const result = await adapter.generate(this.getJob(id)!);
      const completed = this.getJob(id)!;
      await this.transition(id, 'completed');
      const done = this.getJob(id)!;
      const next: StudioJob = {
        ...done,
        cost: result.cost ?? done.cost,
        license: result.license ?? done.license,
        metadata: {
          ...done.metadata,
          adapterLicense: adapter.license,
          completedAt: new Date().toISOString(),
        },
      };
      this.jobs.set(id, next);
      return next;
    } catch (error) {
      const failed = this.getJob(id)!;
      const next: StudioJob = {
        ...failed,
        status: 'failed',
        error: error instanceof Error ? error.message : 'Adapter generation failed.',
        completedAt: new Date().toISOString(),
      };
      this.jobs.set(id, next);
      return next;
    }
  }

  listJobs(): StudioJob[] {
    return Array.from(this.jobs.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  listJobsForUser(userId: string): StudioJob[] {
    return this.listJobs().filter((job) => job.userId === userId);
  }

  deleteJob(id: string): boolean {
    return this.jobs.delete(id);
  }
}

export function createStudioJobQueue(options: StudioJobQueueOptions): StudioJobQueue {
  return new StudioJobQueue(options);
}