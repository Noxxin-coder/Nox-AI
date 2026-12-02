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
  opts: { method?: string; userId?: string; body?: unknown; params?: Record<string, string> } = {},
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
        signal: AbortSignal.timeout(15000),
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