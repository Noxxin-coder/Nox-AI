/**
 * primeResearchApi.ts — Typed client for M6 MCP Client, Deep Research & M7 NOXXIN PRIME DAG.
 */

import { sidecarRequestJson } from './sidecarFetch';
import type { OperatingMode } from './tauriBridge';

export interface McpServerRecord {
  id: string;
  userId: string;
  name: string;
  url: string;
  allowedTools: string[];
  enabled: boolean;
  createdAt: string;
}

export interface McpDiscoveredTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface ResearchSource {
  url: string;
  title: string;
  snippet: string;
  fetchedExcerpt?: string;
  subQuery: string;
  retrievedAt: string;
}

export interface ResearchContradiction {
  topic: string;
  sourceA: string;
  sourceB: string;
  detail: string;
}

export interface DeepResearchReport {
  id: string;
  userId: string;
  query: string;
  subQueries: string[];
  executiveSummary: string;
  keyFindings: string[];
  contradictions: ResearchContradiction[];
  sources: ResearchSource[];
  sanitizedContext: string;
  providerConfigured: boolean;
  createdAt: string;
}

export type PrimeMode =
  | 'autonomous'
  | 'direct'
  | 'collaboration'
  | 'debate'
  | 'council'
  | 'swarm'
  | 'sequential'
  | 'deep_research'
  | 'architect'
  | 'critic'
  | 'review'
  | 'simulation';

export type WorkspacePrivacyMode = 'local_only' | 'hybrid' | 'cloud_allowed';
export type PrimeNodeStatus = 'pending' | 'running' | 'completed' | 'failed' | 'paused' | 'cancelled';
export type PrimeRunStatus = 'queued' | 'running' | 'paused' | 'completed' | 'cancelled' | 'failed' | 'LOOP_LIMIT_EXCEEDED';

export interface WorkspaceRecord {
  id: string;
  userId: string;
  name: string;
  rootPath: string | null;
  privacyMode: WorkspacePrivacyMode;
  createdAt: string;
  updatedAt: string;
}

export interface PrimeDagNode {
  id: string;
  label: string;
  role: string;
  dependsOn: string[];
  depth: number;
  status: PrimeNodeStatus;
  retries: number;
  output?: string;
  error?: string;
}

export interface PrimeCheckpoint {
  id: string;
  runId: string;
  nodeId: string;
  status: PrimeNodeStatus;
  snapshotJson: string;
  createdAt: string;
}

export interface PrimeRunRecord {
  id: string;
  userId: string;
  workspaceId: string | null;
  goal: string;
  mode: PrimeMode;
  privacyMode: OperatingMode;
  status: PrimeRunStatus;
  nodes: PrimeDagNode[];
  error?: string;
  createdAt: string;
  updatedAt: string;
}

// ── MCP Client API ──────────────────────────────────────────────────────────

export async function listMcpServers(userId: string): Promise<{ servers: McpServerRecord[] }> {
  return sidecarRequestJson('/api/v1/mcp/servers', { userId });
}

export async function registerMcpServer(
  userId: string,
  input: { name: string; url: string; allowedTools?: string[] },
): Promise<{ server: McpServerRecord }> {
  return sidecarRequestJson('/api/v1/mcp/servers', { method: 'POST', userId, body: input });
}

export async function deleteMcpServer(userId: string, serverId: string): Promise<{ deleted: boolean }> {
  return sidecarRequestJson(`/api/v1/mcp/servers/${encodeURIComponent(serverId)}`, {
    method: 'DELETE',
    userId,
  });
}

export async function discoverMcpTools(
  userId: string,
  serverId: string,
): Promise<{ serverInfo: unknown; tools: McpDiscoveredTool[] }> {
  return sidecarRequestJson(`/api/v1/mcp/servers/${encodeURIComponent(serverId)}/tools`, {
    method: 'POST',
    userId,
    body: {},
  });
}

export async function callMcpTool(
  userId: string,
  serverId: string,
  toolName: string,
  args: Record<string, unknown> = {},
): Promise<{ result: unknown }> {
  return sidecarRequestJson(`/api/v1/mcp/servers/${encodeURIComponent(serverId)}/call`, {
    method: 'POST',
    userId,
    body: { toolName, arguments: args },
  });
}

// ── Deep Research API ───────────────────────────────────────────────────────

export async function runDeepResearch(
  userId: string,
  input: {
    query: string;
    maxSubQueries?: number;
    maxSourcesPerQuery?: number;
    enableFetch?: boolean;
    privacyMode?: OperatingMode;
  },
): Promise<{ report: DeepResearchReport }> {
  return sidecarRequestJson('/api/v1/research/deep', { method: 'POST', userId, body: input });
}

export async function listResearchReports(
  userId: string,
  limit = 30,
): Promise<{ reports: DeepResearchReport[] }> {
  return sidecarRequestJson(`/api/v1/research/reports?limit=${encodeURIComponent(String(limit))}`, {
    userId,
  });
}

export async function getResearchReport(
  userId: string,
  reportId: string,
): Promise<{ report: DeepResearchReport }> {
  return sidecarRequestJson(`/api/v1/research/reports/${encodeURIComponent(reportId)}`, {
    userId,
  });
}

// ── Workspaces & NOXXIN PRIME DAG API ───────────────────────────────────────

export async function listWorkspaces(userId: string): Promise<{ workspaces: WorkspaceRecord[] }> {
  return sidecarRequestJson('/api/v1/workspaces', { userId });
}

export async function createWorkspace(
  userId: string,
  input: { name: string; rootPath?: string; privacyMode?: WorkspacePrivacyMode },
): Promise<{ workspace: WorkspaceRecord }> {
  return sidecarRequestJson('/api/v1/workspaces', { method: 'POST', userId, body: input });
}

export async function deleteWorkspace(userId: string, workspaceId: string): Promise<{ deleted: boolean }> {
  return sidecarRequestJson(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}`, {
    method: 'DELETE',
    userId,
  });
}

export async function listPrimeRuns(
  userId: string,
): Promise<{ runs: PrimeRunRecord[]; modes: PrimeMode[] }> {
  return sidecarRequestJson('/api/v1/prime/runs', { userId });
}

export async function startPrimeRun(
  userId: string,
  input: {
    goal: string;
    mode?: PrimeMode;
    workspaceId?: string | null;
    privacyMode?: OperatingMode;
    autoExecute?: boolean;
  },
): Promise<{ run: PrimeRunRecord; checkpoints: PrimeCheckpoint[] }> {
  return sidecarRequestJson('/api/v1/prime/runs', { method: 'POST', userId, body: input });
}

export async function getPrimeRun(
  userId: string,
  runId: string,
): Promise<{ run: PrimeRunRecord; checkpoints: PrimeCheckpoint[] }> {
  return sidecarRequestJson(`/api/v1/prime/runs/${encodeURIComponent(runId)}`, { userId });
}

export async function pausePrimeRun(userId: string, runId: string): Promise<{ run: PrimeRunRecord }> {
  return sidecarRequestJson(`/api/v1/prime/runs/${encodeURIComponent(runId)}/pause`, {
    method: 'POST',
    userId,
    body: {},
  });
}

export async function resumePrimeRun(userId: string, runId: string): Promise<{ run: PrimeRunRecord }> {
  return sidecarRequestJson(`/api/v1/prime/runs/${encodeURIComponent(runId)}/resume`, {
    method: 'POST',
    userId,
    body: {},
  });
}

export async function cancelPrimeRun(userId: string, runId: string): Promise<{ run: PrimeRunRecord }> {
  return sidecarRequestJson(`/api/v1/prime/runs/${encodeURIComponent(runId)}/cancel`, {
    method: 'POST',
    userId,
    body: {},
  });
}
