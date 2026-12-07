/**
 * modelsApi.ts — Typed client for the M4 Hardware / Models / FinOps HTTP API.
 *
 * Calls /api/v1/hardware/*, /api/v1/models/*, and /api/v1/finops/* on the local
 * sidecar using credentials from getSidecarCredentials(). Bearer tokens live only
 * in JS memory — never in localStorage/sessionStorage. No ports are hardcoded.
 */

import { getSidecarCredentials, type SidecarCredentials } from './tauriBridge';

export type AccelerationBackend = 'cuda' | 'metal' | 'vulkan' | 'rocm' | 'cpu';
export type ModelFit = 'optimal_gpu' | 'partial_offload' | 'cpu_only' | 'incompatible';
export type Quantization = 'Q4_K_M' | 'Q5_K_M' | 'Q8_0' | 'FP16';
export type SuggestedRuntime = 'ollama' | 'llama.cpp';
export type LocalRuntimeKind = 'ollama' | 'llama.cpp';

export interface GpuInfo {
  name: string;
  vendor: string;
  totalVramMb: number;
  freeVramMb: number;
}

export interface HardwareProfile {
  platform: string;
  arch: string;
  cpuModel: string;
  cpuCores: number;
  totalRamMb: number;
  freeRamMb: number;
  freeDiskMb: number;
  gpus: GpuInfo[];
  accelerationBackend: AccelerationBackend;
  detectedAt: string;
}

export interface ModelRecommendation {
  modelId: string;
  name: string;
  paramsBillions: number;
  roles: string[];
  fit: ModelFit;
  recommendedQuantization: Quantization;
  estimatedVramMb: number;
  estimatedRamMb: number;
  reason: string;
  suggestedRuntime: SuggestedRuntime;
}

export interface RuntimeModelInfo {
  name: string;
  sizeBytes?: number;
  loaded: boolean;
  vramMb?: number;
}

export interface RuntimeStatus {
  kind: LocalRuntimeKind;
  baseUrl: string;
  available: boolean;
  models: RuntimeModelInfo[];
  loadedModels: string[];
  error?: string;
}

export interface DetectRuntimesResult {
  ollama: RuntimeStatus;
  llamaCpp: RuntimeStatus;
}

export interface BenchmarkResult {
  runtime: LocalRuntimeKind;
  model: string;
  ttftMs: number;
  totalMs: number;
  tokensOut: number;
  tokensPerSec: number;
}

export interface ProviderBreakdown {
  providerId: string;
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
  requests: number;
}

export interface FinOpsSummary {
  userId: string;
  todayUsd: number;
  monthUsd: number;
  todayTokensIn: number;
  todayTokensOut: number;
  monthTokensIn: number;
  monthTokensOut: number;
  avgLatencyMs: number;
  byProvider: ProviderBreakdown[];
  budget: { dailyUsdLimit: number; monthlyUsdLimit: number };
}

export interface ModelsApiError extends Error {
  code: string;
  status: number;
}

// ── Credentials cache (memory only) ────────────────────────────────────────────

let _cachedCredentials: SidecarCredentials | null = null;
let _credentialsPromise: Promise<SidecarCredentials> | null = null;

async function getCredentials(): Promise<SidecarCredentials> {
  if (_cachedCredentials) return _cachedCredentials;
  if (_credentialsPromise) return _credentialsPromise;
  _credentialsPromise = (async () => {
    const result = await getSidecarCredentials();
    if (!result.ok) {
      throw new Error(`Failed to get sidecar credentials: ${result.error.message}`);
    }
    _cachedCredentials = result.data;
    return result.data;
  })();
  return _credentialsPromise;
}

function invalidateCredentials(): void {
  _cachedCredentials = null;
  _credentialsPromise = null;
}

// ── Request helper ─────────────────────────────────────────────────────────────

async function fetchModels<T>(
  path: string,
  opts: { method?: string; userId?: string; body?: unknown; params?: Record<string, string>; timeoutMs?: number } = {},
): Promise<T> {
  const { baseUrl, sessionToken } = await getCredentials();
  const url = new URL(`${baseUrl}${path}`);
  if (opts.userId) url.searchParams.set('userId', opts.userId);
  if (opts.params) {
    for (const [key, value] of Object.entries(opts.params)) {
      url.searchParams.set(key, value);
    }
  }

  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url.toString(), {
        method: opts.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${sessionToken}`,
          ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(opts.timeoutMs ?? 15000),
      });

      if (response.status === 401) {
        invalidateCredentials();
        lastError = new Error('Authentication failed. Sidecar may have restarted.');
        continue;
      }

      if (!response.ok) {
        const errorBody = await response.json().catch(() => ({}));
        const err = new Error(errorBody?.error?.message || `HTTP ${response.status}`) as ModelsApiError;
        err.code = errorBody?.error?.code || 'HTTP_ERROR';
        err.status = response.status;
        throw err;
      }

      return (await response.json()) as T;
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error('Request timed out. Sidecar may be unresponsive.');
      }
      lastError = error;
      if (attempt === 0 && !(error as ModelsApiError).status) {
        invalidateCredentials();
      } else {
        break;
      }
    }
  }
  throw lastError as Error;
}

// ── Hardware ───────────────────────────────────────────────────────────────────

export async function getHardwareProfile(userId: string, refresh = false): Promise<{ profile: HardwareProfile }> {
  return fetchModels<{ profile: HardwareProfile }>('/api/v1/hardware/profile', {
    userId,
    params: refresh ? { refresh: '1' } : undefined,
  });
}

// ── Models ─────────────────────────────────────────────────────────────────────

export async function getModelRecommendations(
  userId: string,
  contextLength = 8192,
): Promise<{ profile: HardwareProfile; contextLength: number; recommendations: ModelRecommendation[] }> {
  return fetchModels('/api/v1/models/recommendations', {
    userId,
    params: { contextLength: String(contextLength) },
  });
}

export async function getLocalRuntimes(userId: string): Promise<DetectRuntimesResult> {
  return fetchModels<DetectRuntimesResult>('/api/v1/models/local', { userId });
}

export async function unloadModel(
  userId: string,
  runtime: LocalRuntimeKind,
  model: string,
): Promise<{ ok: boolean; message: string }> {
  return fetchModels('/api/v1/models/local/unload', {
    method: 'POST',
    userId,
    body: { runtime, model },
  });
}

export async function benchmarkModel(
  userId: string,
  runtime: LocalRuntimeKind,
  model: string,
): Promise<{ benchmark: BenchmarkResult }> {
  return fetchModels<{ benchmark: BenchmarkResult }>('/api/v1/models/local/benchmark', {
    method: 'POST',
    userId,
    body: { runtime, model },
  });
}

// ── FinOps ─────────────────────────────────────────────────────────────────────

export async function getFinOpsSummary(userId: string): Promise<FinOpsSummary> {
  return fetchModels<FinOpsSummary>('/api/v1/finops/summary', { userId });
}

export async function setFinOpsBudget(
  userId: string,
  dailyUsdLimit: number,
  monthlyUsdLimit: number,
): Promise<{ budget: { dailyUsdLimit: number; monthlyUsdLimit: number } }> {
  return fetchModels('/api/v1/finops/budget', {
    method: 'PUT',
    userId,
    body: { dailyUsdLimit, monthlyUsdLimit },
  });
}

// ── Sovereign Local AI, Model Hub & Self-Hosted Cloud ─────────────────────────

export type BinaryKind = 'llama-server' | 'whisper-cli' | 'piper' | 'sd-server' | 'blender';

export interface SovereignEngineStatus {
  running: boolean;
  modelId: string | null;
  port: number | null;
  baseUrl: string | null;
  pid: number | null;
  binaryAvailable: boolean;
  lastActiveModelId: string | null;
  error: string | null;
}

export interface SovereignOnboardingState {
  needsSetup: boolean;
  hasBinary: boolean;
  installedModelCount: number;
  activeModelId: string | null;
  lastActiveModelId: string | null;
  recommendedCatalogId: string;
  recommendedModelName: string;
  recommendedSizeBytes: number;
  hardwareSummary: string;
}

export interface SovereignCatalogEntry {
  id: string;
  name: string;
  repo: string;
  filename: string;
  downloadUrl: string;
  license: 'Apache-2.0' | 'MIT';
  commercialAllowed: true;
  sizeBytes: number;
  minRamMb: number;
  minVramMb: number;
  quantization: string;
  roles: string[];
  description: string;
}

export interface InstalledModelRecord {
  id: string;
  name: string;
  filename: string;
  filePath: string;
  sizeBytes: number;
  sha256: string;
  license: string;
  role: string;
  source: 'hub' | 'imported';
  installedAt: string;
}

export interface SovereignBinaryStatus {
  kind: BinaryKind;
  displayName: string;
  found: boolean;
  path: string | null;
  source: 'env' | 'managed' | 'path' | 'missing';
  license: string;
  homepage: string;
  downloadAvailable: boolean;
}

export interface SovereignCloudStatus {
  configured: boolean;
  model: string;
  endpointHost: string | null;
}

export interface SovereignStatusResponse {
  engine: SovereignEngineStatus;
  binaries: Record<BinaryKind, SovereignBinaryStatus>;
  embeddings: { id: string; model: string; configured: boolean };
  cloud: SovereignCloudStatus;
  installedModels: InstalledModelRecord[];
}

export async function getSovereignStatus(userId: string): Promise<SovereignStatusResponse> {
  return fetchModels<SovereignStatusResponse>('/api/v1/sovereign/status', { userId });
}

export async function getSovereignOnboarding(userId: string): Promise<SovereignOnboardingState> {
  return fetchModels<SovereignOnboardingState>('/api/v1/sovereign/onboarding', { userId });
}

export async function runSovereignSetup(
  userId: string,
  catalogId?: string,
): Promise<{ ok: boolean; modelId?: string; status?: SovereignEngineStatus; errorCode?: string; message: string }> {
  return fetchModels('/api/v1/sovereign/setup', {
    method: 'POST',
    userId,
    body: catalogId ? { catalogId } : {},
    timeoutMs: 300_000,
  });
}

export async function getSovereignCatalog(
  userId: string,
): Promise<{ models: SovereignCatalogEntry[]; recommendationId: string }> {
  return fetchModels('/api/v1/sovereign/catalog', { userId });
}

export async function downloadSovereignModel(
  userId: string,
  catalogId: string,
): Promise<{ model: InstalledModelRecord }> {
  return fetchModels('/api/v1/sovereign/models/download', {
    method: 'POST',
    userId,
    body: { catalogId },
    timeoutMs: 300_000,
  });
}

export async function importSovereignModel(
  userId: string,
  path: string,
  name?: string,
): Promise<{ model: InstalledModelRecord }> {
  return fetchModels('/api/v1/sovereign/models/import', {
    method: 'POST',
    userId,
    body: { path, ...(name ? { name } : {}) },
    timeoutMs: 300_000,
  });
}

export async function startSovereignModel(
  userId: string,
  modelId: string,
): Promise<{ status: SovereignEngineStatus }> {
  return fetchModels('/api/v1/sovereign/models/start', {
    method: 'POST',
    userId,
    body: { modelId },
  });
}

export async function stopSovereignEngine(userId: string): Promise<{ status: SovereignEngineStatus }> {
  return fetchModels('/api/v1/sovereign/models/stop', {
    method: 'POST',
    userId,
    body: {},
  });
}

export async function deleteSovereignModel(
  userId: string,
  modelId: string,
): Promise<{ deleted: boolean; modelId: string }> {
  return fetchModels(`/api/v1/sovereign/models/${encodeURIComponent(modelId)}`, {
    method: 'DELETE',
    userId,
  });
}

export async function downloadSovereignBinary(
  userId: string,
  kind: BinaryKind,
): Promise<{ result: { kind: BinaryKind; path: string; sha256: string; bytes: number } }> {
  return fetchModels('/api/v1/sovereign/binaries/download', {
    method: 'POST',
    userId,
    body: { kind },
    timeoutMs: 300_000,
  });
}