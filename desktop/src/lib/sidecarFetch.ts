/**
 * sidecarFetch.ts — Shared in-memory sidecar HTTP helper for Desktop Views.
 *
 * Fetches short-lived per-launch session tokens via `getSidecarCredentials()`
 * strictly in memory; never persists tokens to WebView storage.
 */

import { getSidecarCredentials, type SidecarCredentials } from './tauriBridge';

let cachedCredentials: SidecarCredentials | null = null;
let pendingCredentials: Promise<SidecarCredentials> | null = null;

export async function getActiveSidecarCredentials(forceRefresh = false): Promise<SidecarCredentials> {
  if (forceRefresh) {
    cachedCredentials = null;
    pendingCredentials = null;
  }
  if (cachedCredentials) return cachedCredentials;
  if (pendingCredentials) return pendingCredentials;

  pendingCredentials = (async () => {
    const res = await getSidecarCredentials();
    if (!res.ok) {
      pendingCredentials = null;
      throw new Error(`Sidecar unavailable: ${res.error.message}`);
    }
    cachedCredentials = res.data;
    return res.data;
  })();

  return pendingCredentials;
}

export class SidecarHttpError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'SidecarHttpError';
    this.status = status;
    this.code = code;
  }
}

export async function sidecarRequestJson<T>(
  path: string,
  options: {
    method?: string;
    userId?: string;
    body?: unknown;
    timeoutMs?: number;
  } = {},
): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { baseUrl, sessionToken } = await getActiveSidecarCredentials(attempt > 0);
    const url = new URL(`${baseUrl}${path}`);
    if (options.userId) {
      url.searchParams.set('userId', options.userId);
    }

    const res = await fetch(url.toString(), {
      method: options.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${sessionToken}`,
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
    });

    if (res.status === 401 && attempt === 0) {
      continue;
    }

    if (!res.ok) {
      const payload = (await res.json().catch(() => ({}))) as {
        error?: { message?: string; code?: string };
      };
      throw new SidecarHttpError(
        payload?.error?.message || `HTTP ${res.status}`,
        res.status,
        payload?.error?.code,
      );
    }

    return (await res.json()) as T;
  }

  throw new SidecarHttpError('Sidecar authentication failed.', 401, 'unauthorized');
}
