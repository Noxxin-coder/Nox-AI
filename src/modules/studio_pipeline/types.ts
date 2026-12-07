export type JobStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type MediaType =
  | 'image'
  | 'video'
  | 'audio'
  | '3d'
  | 'document';

export interface StudioJob {
  readonly id: string;
  readonly mediaType: MediaType;
  readonly status: JobStatus;
  readonly prompt: string;
  readonly parameters: Record<string, unknown>;
  progress: number;
  readonly userId?: string;
  readonly createdAt: string;
  startedAt?: string;
  completedAt?: string;
  readonly error?: string;
  readonly cost?: number;
  readonly license?: string;
  readonly metadata?: Record<string, unknown>;
}

export interface StudioJobOptions {
  readonly prompt: string;
  readonly mediaType: MediaType;
  readonly userId?: string;
  readonly parameters?: Record<string, unknown>;
  readonly priority?: number;
}

export const VALID_TRANSITIONS: ReadonlyMap<JobStatus, readonly JobStatus[]> = new Map([
  ['queued', ['running', 'cancelled']],
  ['running', ['completed', 'failed', 'cancelled']],
  ['completed', []],
  ['failed', []],
  ['cancelled', []],
]);

export function isValidTransition(from: JobStatus, to: JobStatus): boolean {
  const allowed = VALID_TRANSITIONS.get(from);
  return allowed !== undefined && allowed.includes(to);
}

export function assertValidTransition(from: JobStatus, to: JobStatus): void {
  if (!isValidTransition(from, to)) {
    throw new Error(`Invalid job state transition: "${from}" -> "${to}".`);
  }
}

export interface AdapterLicenseInfo {
  readonly licenseId: string;
  readonly commercialAllowed: boolean;
  readonly revenueCapUsd?: number;
  readonly attributionRequired: boolean;
  readonly modelName: string;
}

export interface StudioAdapterRunOptions {
  readonly abortSignal?: AbortSignal;
  readonly assetStore?: import('./asset_store.js').StudioAssetStore;
  readonly onProgress?: (progress: number) => void;
  readonly fetch?: typeof fetch;
  readonly pollIntervalMs?: number;
  readonly timeoutMs?: number;
}

export type StudioAdapterMode = 'offline_native' | 'sovereign_local' | 'cloud_api' | 'not_running';

export interface StudioAdapter {
  readonly mediaType: MediaType;
  readonly license: string;
  readonly estimatedCostPerUnit?: number;
  readonly licenseInfo?: AdapterLicenseInfo;
  readonly configured?: boolean;
  readonly mode?: StudioAdapterMode;
  generate(
    job: StudioJob,
    options?: StudioAdapterRunOptions,
  ): Promise<{ content: string | Uint8Array; mimeType?: string; cost?: number; license?: string }>;
}

export class ProviderNotConfiguredError extends Error {
  constructor(public readonly mediaType: MediaType, guidance: string) {
    super(`Studio adapter for "${mediaType}" is not configured. ${guidance}`);
    this.name = 'ProviderNotConfiguredError';
  }
}

export interface CreateJobResult {
  readonly job: StudioJob;
  readonly pending: boolean;
}