/**
 * studioLabsApi.ts — Typed client for M10 Studio Hub & M11 Labs, Evals & Plugin SDK.
 */

import { getActiveSidecarCredentials, sidecarRequestJson } from './sidecarFetch';

export type MediaType = 'image' | 'video' | 'audio' | '3d' | 'document';

export type StudioAdapterMode = 'offline_native' | 'sovereign_local' | 'cloud_api' | 'not_running';

export interface StudioAdapterStatus {
  mediaType: MediaType;
  configured: boolean;
  mode?: StudioAdapterMode;
  licenseInfo?: { name?: string; commercialSafe?: boolean };
  estimatedCostPerUnit?: number;
}

export interface StudioJobRecord {
  id: string;
  userId: string;
  prompt: string;
  mediaType: MediaType;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  assetId?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface LabsFeatureRecord {
  id: string;
  feature: string;
  source: string;
  capability: string;
  status: string;
  commercialLicense?: string;
  benchmarkScore?: number;
  createdAt: string;
}

export interface LabsEvalRun {
  id: string;
  createdAt: string;
  dryRun: boolean;
  passRate: number;
  passedCount: number;
  totalCount: number;
  results: Array<{ skillId: string; score: number; passed: boolean; summary?: string }>;
}

export interface LabsAuditEntry {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  target: string;
  outcome: string;
}

export type PluginKind = 'skill_pack' | 'mcp_connector' | 'theme_pack' | 'export_formatter' | 'workflow_template';

export interface PluginRecord {
  id: string;
  userId: string;
  name: string;
  version: string;
  kind: PluginKind;
  description: string;
  declaredPermissions: Array<0 | 1 | 2 | 3>;
  entryConfig: Record<string, unknown>;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

// ── Studio API ──────────────────────────────────────────────────────────────

export async function listStudioAdapters(userId: string): Promise<{ adapters: StudioAdapterStatus[] }> {
  return sidecarRequestJson('/api/v1/studio/adapters', { userId });
}

export async function listStudioJobs(userId: string): Promise<{ jobs: StudioJobRecord[] }> {
  return sidecarRequestJson('/api/v1/studio/jobs', { userId });
}

export async function createStudioJob(
  userId: string,
  input: {
    prompt: string;
    mediaType: MediaType;
    parameters?: Record<string, unknown>;
    privacyMode?: 'local' | 'hybrid' | 'cloud';
  },
): Promise<{ job: StudioJobRecord }> {
  return sidecarRequestJson('/api/v1/studio/jobs', { method: 'POST', userId, body: input });
}

export interface ExportDatasetResult {
  format: 'chatml-jsonl';
  recordCount: number;
  redactedCount: number;
  exportedAt: string;
  jsonl: string;
}

export async function exportTrainingDataset(
  userId: string,
  input: {
    consentConfirmed: boolean;
    maxRecords?: number;
    includeConversations?: boolean;
    includeEvalCases?: boolean;
  },
): Promise<ExportDatasetResult> {
  return sidecarRequestJson('/api/v1/labs/dataset/export', {
    method: 'POST',
    userId,
    body: input,
  });
}

export async function cancelStudioJob(userId: string, jobId: string): Promise<{ cancelled: boolean; jobId: string }> {
  return sidecarRequestJson(`/api/v1/studio/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: 'POST',
    userId,
    body: {},
  });
}

export async function fetchStudioAssetText(userId: string, assetId: string): Promise<string> {
  const { baseUrl, sessionToken } = await getActiveSidecarCredentials();
  const url = `${baseUrl}/api/v1/studio/assets/${encodeURIComponent(assetId)}?userId=${encodeURIComponent(userId)}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${sessionToken}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

// ── Labs & Evals API ────────────────────────────────────────────────────────

export async function listLabsFeatures(status?: string): Promise<{ features: LabsFeatureRecord[] }> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : '';
  return sidecarRequestJson(`/api/v1/labs/features${qs}`);
}

export async function registerLabsFeature(input: {
  name: string;
  source: string;
  capability: string;
  commercialLicense?: string;
}): Promise<{ feature: LabsFeatureRecord }> {
  return sidecarRequestJson('/api/v1/labs/features', { method: 'POST', body: input });
}

export async function runLabsEval(input: {
  dryRun?: boolean;
  skillIds?: string[];
  passThreshold?: number;
  recordToFeatureId?: string;
}): Promise<LabsEvalRun> {
  return sidecarRequestJson('/api/v1/labs/evals/run', { method: 'POST', body: input });
}

export async function listLabsEvals(limit = 20): Promise<{ runs: LabsEvalRun[]; limit: number }> {
  return sidecarRequestJson(`/api/v1/labs/evals?limit=${encodeURIComponent(String(limit))}`);
}

export async function promoteLabsFeature(
  featureId: string,
  approvedBy: string,
  approvalNote: string,
): Promise<{ feature: LabsFeatureRecord }> {
  return sidecarRequestJson(`/api/v1/labs/features/${encodeURIComponent(featureId)}/promote`, {
    method: 'POST',
    body: { approvedBy, approvalNote },
  });
}

export async function rollbackLabsFeature(
  featureId: string,
  rolledBackBy: string,
  reason: string,
): Promise<{ feature: LabsFeatureRecord }> {
  return sidecarRequestJson(`/api/v1/labs/features/${encodeURIComponent(featureId)}/rollback`, {
    method: 'POST',
    body: { rolledBackBy, reason },
  });
}

export async function listLabsAudit(limit = 50): Promise<{ entries: LabsAuditEntry[]; limit: number }> {
  return sidecarRequestJson(`/api/v1/labs/audit?limit=${encodeURIComponent(String(limit))}`);
}

// ── Plugin SDK API ──────────────────────────────────────────────────────────

export async function listPlugins(userId: string): Promise<{ plugins: PluginRecord[]; kinds: PluginKind[] }> {
  return sidecarRequestJson('/api/v1/plugins', { userId });
}

export async function registerPlugin(
  userId: string,
  manifest: {
    name: string;
    version: string;
    kind: PluginKind;
    description?: string;
    declaredPermissions: Array<0 | 1 | 2 | 3>;
    entryConfig?: Record<string, unknown>;
  },
): Promise<{ plugin: PluginRecord }> {
  return sidecarRequestJson('/api/v1/plugins', { method: 'POST', userId, body: manifest });
}

export async function setPluginEnabled(
  userId: string,
  pluginId: string,
  enabled: boolean,
): Promise<{ plugin: PluginRecord }> {
  return sidecarRequestJson(`/api/v1/plugins/${encodeURIComponent(pluginId)}`, {
    method: 'PATCH',
    userId,
    body: { enabled },
  });
}

export async function deletePlugin(userId: string, pluginId: string): Promise<{ deleted: boolean }> {
  return sidecarRequestJson(`/api/v1/plugins/${encodeURIComponent(pluginId)}`, {
    method: 'DELETE',
    userId,
  });
}
