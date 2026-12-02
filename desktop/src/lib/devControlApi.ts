/**
 * devControlApi.ts — Typed client for M8 NOXXIN CONTROL & M9 Developer/Data IDE.
 */

import { sidecarRequestJson } from './sidecarFetch';

export type ActionTier = 0 | 1 | 2 | 3;
export type SafeCommandPreset = 'git_status' | 'git_diff' | 'npm_typecheck' | 'npm_test' | 'npm_build' | 'node_version';
export type DataFormat = 'csv' | 'json' | 'markdown' | 'html';

export interface ActionLedgerEntry {
  id: string;
  userId: string;
  tier: ActionTier;
  actionType: string;
  target: string;
  status: string;
  detail: string;
  rollbackJson: string | null;
  rolledBackAt: string | null;
  createdAt: string;
}

export interface ControlApprovalRecord {
  id: string;
  userId: string;
  ledgerId: string;
  tier: ActionTier;
  actionType: string;
  target: string;
  payloadJson: string;
  status: 'pending' | 'approved' | 'denied';
  decisionNote: string | null;
  decidedAt: string | null;
  createdAt: string;
}

export interface DevFileEntry {
  path: string;
  name: string;
  kind: 'file' | 'directory';
  size: number;
}

export interface DevCommandResult {
  preset: SafeCommandPreset;
  exitCode: number;
  stdout: string;
  stderr: string;
  ledgerId: string;
}

export interface ColumnProfile {
  name: string;
  inferredType: 'number' | 'boolean' | 'string' | 'empty';
  nullCount: number;
  min?: number;
  max?: number;
  avg?: number;
}

export interface DataAnalysisReport {
  title: string;
  format: DataFormat;
  rowCount: number;
  columnCount: number;
  columns: ColumnProfile[];
  previewRows: Record<string, unknown>[];
  summaryText: string;
  exports: {
    markdown: string;
    json: string;
    csv: string;
    html: string;
  };
}

export async function listControlLedger(userId: string, limit = 50): Promise<{ ledger: ActionLedgerEntry[] }> {
  return sidecarRequestJson(`/api/v1/control/ledger?limit=${encodeURIComponent(String(limit))}`, { userId });
}

export async function listControlApprovals(userId: string): Promise<{ approvals: ControlApprovalRecord[] }> {
  return sidecarRequestJson('/api/v1/control/approvals', { userId });
}

export async function decideControlApproval(
  userId: string,
  approvalId: string,
  decision: 'approved' | 'denied',
  note?: string,
): Promise<{ approval: ControlApprovalRecord }> {
  return sidecarRequestJson(`/api/v1/control/approvals/${encodeURIComponent(approvalId)}/decide`, {
    method: 'POST',
    userId,
    body: { decision, note },
  });
}

export async function rollbackControlAction(
  userId: string,
  ledgerId: string,
): Promise<{ ledgerEntry: ActionLedgerEntry }> {
  return sidecarRequestJson('/api/v1/control/actions', {
    method: 'POST',
    userId,
    body: { action: 'rollback', ledgerId },
  });
}

export async function listDevFiles(
  userId: string,
  workspacePath: string,
): Promise<{ root: string; files: DevFileEntry[] }> {
  return sidecarRequestJson(`/api/v1/dev/files?workspacePath=${encodeURIComponent(workspacePath)}`, { userId });
}

export async function readDevFile(
  userId: string,
  workspacePath: string,
  path: string,
): Promise<{ path: string; content: string; bytes: number }> {
  return sidecarRequestJson(
    `/api/v1/dev/file?workspacePath=${encodeURIComponent(workspacePath)}&path=${encodeURIComponent(path)}`,
    { userId },
  );
}

export async function writeDevFile(
  userId: string,
  workspacePath: string,
  path: string,
  content: string,
): Promise<{ path: string; bytes: number; ledgerEntry: ActionLedgerEntry }> {
  return sidecarRequestJson('/api/v1/dev/file', {
    method: 'PUT',
    userId,
    body: { workspacePath, path, content },
  });
}

export async function deleteDevFile(
  userId: string,
  workspacePath: string,
  path: string,
  approvalId?: string,
): Promise<{ deleted?: boolean; approvalRequired?: boolean; approval?: ControlApprovalRecord; ledgerEntry?: ActionLedgerEntry }> {
  return sidecarRequestJson('/api/v1/dev/file', {
    method: 'DELETE',
    userId,
    body: { workspacePath, path, ...(approvalId ? { approvalId } : {}) },
  });
}

export async function getDevGitStatus(
  userId: string,
  workspacePath: string,
): Promise<{ status: DevCommandResult; diff: DevCommandResult }> {
  return sidecarRequestJson(`/api/v1/dev/git?workspacePath=${encodeURIComponent(workspacePath)}`, { userId });
}

export async function runDevPreset(
  userId: string,
  workspacePath: string,
  preset: SafeCommandPreset,
): Promise<{ result: DevCommandResult }> {
  return sidecarRequestJson('/api/v1/dev/run', {
    method: 'POST',
    userId,
    body: { workspacePath, preset },
  });
}

export async function analyzeData(
  userId: string,
  input: { content: string; format?: DataFormat; title?: string },
): Promise<{ report: DataAnalysisReport }> {
  return sidecarRequestJson('/api/v1/data/analyze', {
    method: 'POST',
    userId,
    body: input,
  });
}
