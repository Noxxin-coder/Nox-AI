/**
 * tauriBridge.ts — Typed IPC wrapper for all Tauri command calls.
 *
 * Rules enforced here:
 * - `get_secret` is intentionally ABSENT — secrets never travel to the WebView.
 * - All errors are caught and surfaced as typed `BridgeError` values.
 * - `invoke` is re-exported only through typed wrappers.
 */

import { invoke } from '@tauri-apps/api/core';

// ── Error type ────────────────────────────────────────────────────────────────

export interface BridgeError {
  code: string;
  message: string;
}

function toBridgeError(e: unknown): BridgeError {
  if (typeof e === 'string') return { code: 'TAURI_ERROR', message: e };
  if (e instanceof Error) return { code: 'RUNTIME_ERROR', message: e.message };
  return { code: 'UNKNOWN_ERROR', message: String(e) };
}

type Result<T> = { ok: true; data: T } | { ok: false; error: BridgeError };

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<Result<T>> {
  try {
    const data = await invoke<T>(cmd, args ?? {});
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: toBridgeError(e) };
  }
}

// ── App info ──────────────────────────────────────────────────────────────────

export interface AppInfo {
  appVersion: string;
  tauriVersion: string;
  osType: string;
  osVersion: string;
  arch: string;
  appDataDir: string;
  logDir: string;
}

export async function getAppInfo(): Promise<Result<AppInfo>> {
  return call<AppInfo>('get_app_info');
}

// ── Settings ──────────────────────────────────────────────────────────────────

export type OperatingMode = 'local' | 'hybrid' | 'cloud';
export type Theme = 'dark' | 'light';
export type ReleaseChannel = 'stable' | 'beta';

export interface DesktopSettings {
  theme: Theme;
  operatingMode: OperatingMode;
  launchOnStartup: boolean;
  minimizeToTray: boolean;
  releaseChannel: ReleaseChannel;
}

export async function getSettings(): Promise<Result<DesktopSettings>> {
  return call<DesktopSettings>('get_settings');
}

export async function saveSettings(settings: DesktopSettings): Promise<Result<null>> {
  return call<null>('save_settings', { settings });
}

// ── Secrets (write-only from frontend — no read-back) ─────────────────────────

export type SecretKey =
  | 'NOX_GEMINI_API_KEY'
  | 'NOX_ANTHROPIC_API_KEY'
  | 'NOX_PROVIDER_API_KEY'
  | 'NOX_PROVIDER_BASE_URL'
  | 'BRAVE_SEARCH_API_KEY'
  | 'TAVILY_API_KEY';

export async function setSecret(key: SecretKey, value: string): Promise<Result<null>> {
  return call<null>('set_secret', { key, value });
}

export async function hasSecret(key: SecretKey): Promise<Result<boolean>> {
  return call<boolean>('has_secret', { key });
}

export async function deleteSecret(key: SecretKey): Promise<Result<null>> {
  return call<null>('delete_secret', { key });
}

// ── Sidecar ───────────────────────────────────────────────────────────────────

export type SidecarState =
  | 'stopped'
  | 'starting'
  | 'healthy'
  | 'degraded'
  | 'error'
  | 'not_built';

export interface SidecarStatus {
  state: SidecarState;
  port: number | null;
  skillsLoaded: number | null;
  modulesReady: number | null;
  pid: number | null;
  restartCount: number;
  lastError: string | null;
}

export async function getSidecarStatus(): Promise<Result<SidecarStatus>> {
  return call<SidecarStatus>('get_sidecar_status');
}

export async function restartSidecar(): Promise<Result<null>> {
  return call<null>('restart_sidecar');
}

/** Returns the base URL and a one-time session token for the local sidecar API.
 *  The token is ephemeral, lives only in JS memory, and is never persisted. */
export interface SidecarCredentials {
  baseUrl: string;
  sessionToken: string;
}

export async function getSidecarCredentials(): Promise<Result<SidecarCredentials>> {
  return call<SidecarCredentials>('get_sidecar_credentials');
}

// ── Hardware snapshot ─────────────────────────────────────────────────────────

export interface SystemSnapshot {
  cpuCores: number;
  cpuUsagePercent: number;
  totalRamMib: number;
  usedRamMib: number;
  osName: string;
  osVersion: string;
  hostName: string;
}

export async function getSystemSnapshot(): Promise<Result<SystemSnapshot>> {
  return call<SystemSnapshot>('get_system_snapshot');
}

// ── Diagnostics ────────────────────────────────────────────────────────────────

export interface DiagnosticsExport {
  filePath: string;
  sizeBytes: number;
  redactedCount: number;
  generatedAt: string;
}

export async function exportDiagnostics(): Promise<Result<DiagnosticsExport>> {
  return call<DiagnosticsExport>('export_diagnostics');
}
