/**
 * memoryApi.ts — Typed client for the M3 SQLite Memory Engine HTTP API.
 *
 * Calls /api/v1/memory/v2/* on the local sidecar using credentials from
 * getSidecarCredentials(). Bearer tokens live only in JS memory — never in
 * localStorage/sessionStorage. No ports are hardcoded.
 */

import { getSidecarCredentials, type SidecarCredentials } from './tauriBridge';

export type MemoryKind =
  | 'conversation' | 'long_term' | 'preference' | 'project' | 'semantic'
  | 'episodic' | 'procedural' | 'research' | 'technical' | 'document' | 'task';

export type MemoryProvenance = 'user_explicit' | 'extracted' | 'retrieved' | 'inferred';
export type MemoryStatus = 'active' | 'superseded' | 'expired' | 'deleted';

export interface MemoryItem {
  id: string;
  userId: string;
  workspaceId: string | null;
  kind: MemoryKind;
  provenance: MemoryProvenance;
  content: string;
  confidence: number;
  status: MemoryStatus;
  sourceRef: string | null;
  contentHash: string | null;
  contradictsId: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  uncertaintyNotice?: string | null;
}

export interface SearchResult extends MemoryItem {
  score: number;
  bm25Score: number;
  vectorScore: number;
}

export interface IndexedFolder {
  id: string;
  userId: string;
  workspaceId: string | null;
  rootPath: string;
  status: 'idle' | 'indexing' | 'done' | 'error';
  fileCount: number;
  chunkCount: number;
  lastIndexedAt: string | null;
  createdAt: string;
}

export interface KnowledgeNode {
  id: string;
  userId: string;
  workspaceId: string | null;
  entityType: string;
  name: string;
  propertiesJson: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeEdge {
  id: string;
  userId: string;
  sourceNodeId: string;
  targetNodeId: string;
  relation: string;
  weight: number;
  evidenceMemoryId: string | null;
  createdAt: string;
}

export interface ExportSnapshot {
  schemaVersion: number;
  exportedAt: string;
  userId: string;
  memoryItems: MemoryItem[];
  knowledgeNodes: KnowledgeNode[];
  knowledgeEdges: KnowledgeEdge[];
  indexedFolders: IndexedFolder[];
  indexedFiles: Array<{ id: string; folderId: string; relativePath: string; sha256: string; sizeBytes: number; mtimeMs: number; chunkCount: number; updatedAt: string }>;
  documentChunks: Array<{ id: string; folderId: string; fileId: string; userId: string; relativePath: string; chunkIndex: number; lineStart: number; lineEnd: number; content: string; vectorJson: string | null }>;
}

export interface FolderStats {
  scanned: number;
  skipped: number;
  updated: number;
  removed: number;
}

export interface MemoryApiError extends Error {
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

async function fetchMemory<T>(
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
        signal: AbortSignal.timeout(10000),
      });

      if (response.status === 401) {
        invalidateCredentials();
        lastError = new Error('Authentication failed. Sidecar may have restarted.');
        continue;
      }

      if (!response.ok) {
        const errorBody = await response.json().catch(() => ({}));
        const err = new Error(
          errorBody?.error?.message || `HTTP ${response.status}`,
        ) as MemoryApiError;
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
      if (attempt === 0) {
        invalidateCredentials();
      } else {
        break;
      }
    }
  }
  throw lastError as Error;
}

// ── Memories ───────────────────────────────────────────────────────────────────

export async function listMemories(opts: {
  userId: string;
  query?: string;
  workspaceId?: string | null;
  kind?: string | null;
  provenance?: string | null;
  status?: string | null;
  limit?: number;
  offset?: number;
}): Promise<{ items: SearchResult[]; count: number }> {
  return fetchMemory<{ items: SearchResult[]; count: number }>(
    '/items',
    {
      method: 'GET',
      userId: opts.userId,
      params: {
        q: opts.query ?? '',
        limit: String(opts.limit ?? 20),
        offset: String(opts.offset ?? 0),
        ...(opts.workspaceId !== undefined && opts.workspaceId !== null ? { workspaceId: opts.workspaceId } : {}),
        ...(opts.kind ? { kind: opts.kind } : {}),
        ...(opts.provenance ? { provenance: opts.provenance } : {}),
        ...(opts.status ? { status: opts.status } : {}),
      },
    },
  );
}

export async function createMemory(opts: {
  userId: string;
  content: string;
  kind?: string | null;
  provenance?: string | null;
  confidence?: number;
  sourceRef?: string | null;
  contentHash?: string | null;
  contradictsId?: string | null;
  expiresAt?: string | null;
}): Promise<MemoryItem> {
  return fetchMemory<{ memory: MemoryItem }>(
    '/items',
    {
      method: 'POST',
      userId: opts.userId,
      body: {
        content: opts.content,
        kind: opts.kind ?? 'semantic',
        provenance: opts.provenance ?? 'extracted',
        confidence: opts.confidence ?? 1,
        sourceRef: opts.sourceRef ?? null,
        contentHash: opts.contentHash ?? null,
        contradictsId: opts.contradictsId ?? null,
        expiresAt: opts.expiresAt ?? null,
      },
    },
  ).then((r) => r.memory);
}

export async function updateMemory(
  userId: string,
  id: string,
  opts: { content?: string; kind?: string | null; provenance?: string | null; confidence?: number; status?: string | null; sourceRef?: string | null; contradictsId?: string | null; expiresAt?: string | null },
): Promise<MemoryItem> {
  return fetchMemory<{ memory: MemoryItem }>(
    `/items/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      userId,
      body: opts,
    },
  ).then((r) => r.memory);
}

export async function deleteMemory(userId: string, id: string): Promise<void> {
  await fetchMemory<{ deleted: boolean }>(
    `/items/${encodeURIComponent(id)}`,
    { method: 'DELETE', userId },
  );
}

// ── Folders ────────────────────────────────────────────────────────────────────

export async function listFolders(userId: string): Promise<IndexedFolder[]> {
  return fetchMemory<{ folders: IndexedFolder[] }>(
    '/folders',
    { method: 'GET', userId },
  ).then((r) => r.folders);
}

export async function createFolder(userId: string, rootPath: string, workspaceId?: string | null): Promise<IndexedFolder> {
  return fetchMemory<{ folder: IndexedFolder }>(
    '/folders',
    { method: 'POST', userId, body: { rootPath, workspaceId: workspaceId ?? null } },
  ).then((r) => r.folder);
}

export async function reindexFolder(userId: string, folderId: string): Promise<FolderStats> {
  return fetchMemory<{ stats: FolderStats }>(
    `/folders/${encodeURIComponent(folderId)}/reindex`,
    { method: 'POST', userId },
  ).then((r) => r.stats);
}

export async function deleteFolder(userId: string, folderId: string): Promise<void> {
  await fetchMemory<{ deleted: boolean }>(
    `/folders/${encodeURIComponent(folderId)}`,
    { method: 'DELETE', userId },
  );
}

// ── Knowledge Graph ────────────────────────────────────────────────────────────

export async function listKnowledgeGraph(userId: string): Promise<{ nodes: KnowledgeNode[]; edges: KnowledgeEdge[] }> {
  return fetchMemory<{ nodes: KnowledgeNode[]; edges: KnowledgeEdge[] }>(
    '/graph',
    { method: 'GET', userId },
  );
}

export async function addKnowledgeNode(opts: {
  userId: string;
  workspaceId: string | null;
  entityType: string;
  name: string;
  propertiesJson?: string | null;
}): Promise<KnowledgeNode> {
  return fetchMemory<{ node: KnowledgeNode }>(
    '/graph',
    {
      method: 'POST',
      userId: opts.userId,
      body: { action: 'add_node', workspaceId: opts.workspaceId, entityType: opts.entityType, name: opts.name, propertiesJson: opts.propertiesJson ?? null },
    },
  ).then((r) => r.node);
}

export async function addKnowledgeEdge(opts: {
  userId: string;
  sourceNodeId: string;
  targetNodeId: string;
  relation: string;
  weight?: number;
  evidenceMemoryId?: string | null;
}): Promise<KnowledgeEdge> {
  return fetchMemory<{ edge: KnowledgeEdge }>(
    '/graph',
    {
      method: 'POST',
      userId: opts.userId,
      body: { action: 'add_edge', sourceNodeId: opts.sourceNodeId, targetNodeId: opts.targetNodeId, relation: opts.relation, weight: opts.weight ?? 1, evidenceMemoryId: opts.evidenceMemoryId ?? null },
    },
  ).then((r) => r.edge);
}

export async function deleteKnowledgeNode(userId: string, id: string): Promise<void> {
  await fetchMemory<{ deleted: boolean }>(
    `/graph/nodes/${encodeURIComponent(id)}`,
    { method: 'DELETE', userId },
  );
}

export async function deleteKnowledgeEdge(userId: string, id: string): Promise<void> {
  await fetchMemory<{ deleted: boolean }>(
    `/graph/edges/${encodeURIComponent(id)}`,
    { method: 'DELETE', userId },
  );
}

// ── Backup / Restore ───────────────────────────────────────────────────────────

export async function exportSnapshot(userId: string): Promise<ExportSnapshot> {
  return fetchMemory<ExportSnapshot>(
    '/export',
    { method: 'GET', userId },
  );
}

export async function importSnapshot(userId: string, snapshot: unknown): Promise<{ imported: number }> {
  return fetchMemory<{ imported: number }>(
    '/import',
    { method: 'POST', userId, body: snapshot },
  );
}
