import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { SqliteDriver } from './sqlite_driver.js';
import type { EmbeddingProviderAdapter } from './rag/embeddings.js';

// ── Types ──────────────────────────────────────────────────────────────────────

export type MemoryKind =
  | 'conversation'
  | 'long_term'
  | 'preference'
  | 'project'
  | 'semantic'
  | 'episodic'
  | 'procedural'
  | 'research'
  | 'technical'
  | 'document'
  | 'task';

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
}

export interface AddMemoryOptions {
  userId: string;
  workspaceId?: string | null;
  kind?: string | null;
  provenance?: string | null;
  content: string;
  confidence?: number;
  sourceRef?: string | null;
  contentHash?: string | null;
  contradictsId?: string | null;
  expiresAt?: string | null;
  vector?: number[] | null;
  embeddingModel?: string | null;
  embeddingDimensions?: number | null;
}

export interface AddMemoryResult {
  memory: MemoryItem;
  deduplicated: boolean;
  contradictions: MemoryItem[];
}

export interface SearchOptions {
  userId: string;
  query: string;
  workspaceId?: string | null;
  kind?: string | null;
  provenance?: string | null;
  status?: string | null;
  limit?: number;
  offset?: number;
  includeVector?: boolean;
  vector?: number[] | null;
  embeddingModel?: string | null;
}

export interface SearchResult {
  id: string;
  userId: string;
  workspaceId: string | null;
  kind: MemoryKind;
  provenance: MemoryProvenance;
  content: string;
  confidence: number;
  status: MemoryStatus;
  sourceRef: string | null;
  createdAt: string;
  updatedAt: string;
  score: number; // RRF combined score
  bm25Score: number;
  vectorScore: number;
  uncertaintyNotice: string | null;
  contradictsId: string | null;
  expiresAt: string | null;
}

export interface UpdateMemoryOptions {
  kind?: string | null;
  provenance?: string | null;
  content?: string;
  confidence?: number;
  status?: string | null;
  sourceRef?: string | null;
  contentHash?: string | null;
  contradictsId?: string | null;
  expiresAt?: string | null;
  vector?: number[] | null;
  embeddingModel?: string | null;
  embeddingDimensions?: number | null;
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

export interface IndexedFile {
  id: string;
  folderId: string;
  relativePath: string;
  sha256: string;
  sizeBytes: number;
  mtimeMs: number;
  chunkCount: number;
  updatedAt: string;
}

export interface DocumentChunk {
  id: string;
  folderId: string;
  fileId: string;
  userId: string;
  relativePath: string;
  chunkIndex: number;
  lineStart: number;
  lineEnd: number;
  content: string;
  vectorJson: string | null;
}

export interface IndexStats {
  skippedCount: number;
  updatedCount: number;
  removedCount: number;
}

export interface ExportSnapshot {
  schemaVersion: number;
  exportedAt: string;
  userId: string;
  memoryItems: MemoryItem[];
  knowledgeNodes: KnowledgeNode[];
  knowledgeEdges: KnowledgeEdge[];
  indexedFolders: IndexedFolder[];
  indexedFiles: IndexedFile[];
  documentChunks: DocumentChunk[];
}

export interface SqliteMemoryEngineOptions {
  dataDir?: string;
  embeddingModel?: string;
  embeddingDimensions?: number;
  embeddingProvider?: EmbeddingProviderAdapter;
}

export class SqliteMemoryEngine {
  readonly driver: SqliteDriver;
  readonly embeddingModel: string;
  readonly embeddingDimensions: number;
  private embeddingProvider: EmbeddingProviderAdapter | undefined;
  public initialized = false;

  constructor(options: SqliteMemoryEngineOptions = {}) {
    const mode = options.dataDir ? 'file' : 'memory';
    this.driver = new SqliteDriver({
      mode,
      ...(options.dataDir ? { dbPath: join(options.dataDir, 'noxxin.db') } : {}),
    });
    this.embeddingModel = options.embeddingModel ?? 'local-stub';
    this.embeddingDimensions = options.embeddingDimensions ?? 384;
    this.embeddingProvider = options.embeddingProvider;
  }

  setEmbeddingProvider(provider: EmbeddingProviderAdapter | undefined): void {
    this.embeddingProvider = provider;
  }

  hasConfiguredEmbeddings(): boolean {
    return Boolean(this.embeddingProvider?.isConfigured());
  }

  open(): void {
    if (this.initialized) return;
    this.driver.open();
    this._createSchema();
    this.initialized = true;
  }

  close(): void {
    if (!this.initialized) return;
    this.driver.close();
    this.initialized = false;
  }

  // ── Schema ───────────────────────────────────────────────────────────────

  private _createSchema(): void {
    this.driver.exec(`
      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root_path TEXT,
        privacy_mode TEXT DEFAULT 'private',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS memory_items (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        workspace_id TEXT,
        kind TEXT NOT NULL DEFAULT 'semantic',
        provenance TEXT NOT NULL DEFAULT 'extracted',
        content TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 1.0,
        status TEXT NOT NULL DEFAULT 'active',
        source_ref TEXT,
        content_hash TEXT,
        contradicts_id TEXT,
        expires_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_memory_items_user_workspace_status
        ON memory_items(user_id, workspace_id, status);
      CREATE INDEX IF NOT EXISTS idx_memory_items_user_hash
        ON memory_items(user_id, content_hash);
      CREATE INDEX IF NOT EXISTS idx_memory_items_user_created
        ON memory_items(user_id, created_at DESC);

      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
        content,
        source_ref,
        content=memory_items,
        content_rowid=rowid
      );

      CREATE TABLE IF NOT EXISTS memory_embeddings (
        memory_id TEXT PRIMARY KEY,
        model TEXT NOT NULL,
        dimensions INTEGER NOT NULL,
        vector_json TEXT NOT NULL,
        FOREIGN KEY (memory_id) REFERENCES memory_items(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS knowledge_nodes (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        workspace_id TEXT,
        entity_type TEXT NOT NULL,
        name TEXT NOT NULL,
        properties_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_knowledge_nodes_user
        ON knowledge_nodes(user_id, entity_type);

      CREATE TABLE IF NOT EXISTS knowledge_edges (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        source_node_id TEXT NOT NULL,
        target_node_id TEXT NOT NULL,
        relation TEXT NOT NULL,
        weight REAL NOT NULL DEFAULT 1.0,
        evidence_memory_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_knowledge_edges_user
        ON knowledge_edges(user_id, source_node_id, target_node_id);

      CREATE TABLE IF NOT EXISTS indexed_folders (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        workspace_id TEXT,
        root_path TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'idle',
        file_count INTEGER NOT NULL DEFAULT 0,
        chunk_count INTEGER NOT NULL DEFAULT 0,
        last_indexed_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_indexed_folders_user
        ON indexed_folders(user_id);

      CREATE TABLE IF NOT EXISTS indexed_files (
        id TEXT PRIMARY KEY,
        folder_id TEXT NOT NULL,
        relative_path TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        mtime_ms INTEGER NOT NULL,
        chunk_count INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (folder_id) REFERENCES indexed_folders(id) ON DELETE CASCADE
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_indexed_files_folder_path
        ON indexed_files(folder_id, relative_path);

      CREATE TABLE IF NOT EXISTS document_chunks (
        id TEXT PRIMARY KEY,
        folder_id TEXT NOT NULL,
        file_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        relative_path TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        line_start INTEGER NOT NULL,
        line_end INTEGER NOT NULL,
        content TEXT NOT NULL,
        vector_json TEXT,
        FOREIGN KEY (file_id) REFERENCES indexed_files(id) ON DELETE CASCADE,
        FOREIGN KEY (folder_id) REFERENCES indexed_folders(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_document_chunks_file
        ON document_chunks(file_id, chunk_index);

      CREATE VIRTUAL TABLE IF NOT EXISTS document_chunks_fts USING fts5(
        content,
        content=document_chunks,
        content_rowid=rowid
      );
    `);

    // FTS sync triggers for memory_items
    this.driver.exec(`
      CREATE TRIGGER IF NOT EXISTS memory_fts_ai AFTER INSERT ON memory_items BEGIN
        INSERT INTO memory_fts(rowid, content, source_ref)
        VALUES (new.rowid, new.content, new.source_ref);
      END;
      CREATE TRIGGER IF NOT EXISTS memory_fts_ad AFTER DELETE ON memory_items BEGIN
        INSERT INTO memory_fts(memory_fts, rowid, content, source_ref)
        VALUES ('delete', old.rowid, old.content, old.source_ref);
      END;
      CREATE TRIGGER IF NOT EXISTS memory_fts_au AFTER UPDATE ON memory_items BEGIN
        INSERT INTO memory_fts(memory_fts, rowid, content, source_ref)
        VALUES ('delete', old.rowid, old.content, old.source_ref);
        INSERT INTO memory_fts(rowid, content, source_ref)
        VALUES (new.rowid, new.content, new.source_ref);
      END;
    `);

    // FTS sync triggers for document_chunks
    this.driver.exec(`
      CREATE TRIGGER IF NOT EXISTS document_chunks_fts_ai AFTER INSERT ON document_chunks BEGIN
        INSERT INTO document_chunks_fts(rowid, content)
        VALUES (new.rowid, new.content);
      END;
      CREATE TRIGGER IF NOT EXISTS document_chunks_fts_ad AFTER DELETE ON document_chunks BEGIN
        INSERT INTO document_chunks_fts(document_chunks_fts, rowid, content)
        VALUES ('delete', old.rowid, old.content);
      END;
      CREATE TRIGGER IF NOT EXISTS document_chunks_fts_au AFTER UPDATE ON document_chunks BEGIN
        INSERT INTO document_chunks_fts(document_chunks_fts, rowid, content)
        VALUES ('delete', old.rowid, old.content);
        INSERT INTO document_chunks_fts(rowid, content)
        VALUES (new.rowid, new.content);
      END;
    `);
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private _now(): string {
    return new Date().toISOString();
  }

  private _hashContent(content: string): string {
    return createHash('sha256').update(content, 'utf8').digest('hex');
  }

  private _normalizeKind(kind?: string): MemoryKind {
    const valid: MemoryKind[] = [
      'conversation', 'long_term', 'preference', 'project', 'semantic',
      'episodic', 'procedural', 'research', 'technical', 'document', 'task',
    ];
    return valid.includes(kind as MemoryKind) ? (kind as MemoryKind) : 'semantic';
  }

  private _normalizeProvenance(prov?: string): MemoryProvenance {
    const valid: MemoryProvenance[] = ['user_explicit', 'extracted', 'retrieved', 'inferred'];
    return valid.includes(prov as MemoryProvenance) ? (prov as MemoryProvenance) : 'extracted';
  }

  private _normalizeStatus(st?: string): MemoryStatus {
    const valid: MemoryStatus[] = ['active', 'superseded', 'expired', 'deleted'];
    return valid.includes(st as MemoryStatus) ? (st as MemoryStatus) : 'active';
  }

  private _parseVector(json: string | null): number[] | null {
    if (!json) return null;
    try {
      const arr = JSON.parse(json);
      if (Array.isArray(arr) && arr.every((v) => typeof v === 'number')) return arr;
    } catch { /* ignore */ }
    return null;
  }

  private _cosineSimilarity(a: number[], b: number[]): number {
    if (a.length !== b.length || a.length === 0) return 0;
    let dot = 0, na = 0, nb = 0;
    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i];
      na += a[i] * a[i];
      nb += b[i] * b[i];
    }
    const denom = Math.sqrt(na) * Math.sqrt(nb);
    return denom === 0 ? 0 : dot / denom;
  }

  private _rowToMemoryItem(row: Record<string, unknown>): MemoryItem {
    return {
      id: String(row.id),
      userId: String(row.user_id),
      workspaceId: row.workspace_id ? String(row.workspace_id) : null,
      kind: this._normalizeKind(String(row.kind)),
      provenance: this._normalizeProvenance(String(row.provenance)),
      content: String(row.content ?? ''),
      confidence: Number(row.confidence ?? 1),
      status: this._normalizeStatus(String(row.status)),
      sourceRef: row.source_ref ? String(row.source_ref) : null,
      contentHash: row.content_hash ? String(row.content_hash) : null,
      contradictsId: row.contradicts_id ? String(row.contradicts_id) : null,
      expiresAt: row.expires_at ? String(row.expires_at) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private _rowToKnowledgeNode(row: Record<string, unknown>): KnowledgeNode {
    return {
      id: String(row.id),
      userId: String(row.user_id),
      workspaceId: row.workspace_id ? String(row.workspace_id) : null,
      entityType: String(row.entity_type),
      name: String(row.name),
      propertiesJson: row.properties_json ? String(row.properties_json) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private _rowToKnowledgeEdge(row: Record<string, unknown>): KnowledgeEdge {
    return {
      id: String(row.id),
      userId: String(row.user_id),
      sourceNodeId: String(row.source_node_id),
      targetNodeId: String(row.target_node_id),
      relation: String(row.relation),
      weight: Number(row.weight ?? 1),
      evidenceMemoryId: row.evidence_memory_id ? String(row.evidence_memory_id) : null,
      createdAt: String(row.created_at),
    };
  }

  private _sanitizeFts5Query(query: string): string {
    // Strip dangerous FTS5 operators and syntax to avoid injection/syntax errors.
    let q = query.trim();
    // Remove FTS5 operators: OR, AND, NOT, NEAR, :, ^, *, (, ), "
    q = q.replace(/\b(OR|AND|NOT|NEAR)\b/gi, ' ');
    q = q.replace(/[\:*\(\)"\-]/g, ' ');
    // Collapse whitespace
    q = q.replace(/\s+/g, ' ').trim();
    return q;
  }

  private _isExpired(item: MemoryItem): boolean {
    if (!item.expiresAt) return false;
    return new Date(item.expiresAt) <= new Date();
  }

  // ── Legacy Migration ───────────────────────────────────────────────────────

  migrateLegacyV1(dataDir: string): { migrated: number; skipped: number } {
    const memoryDir = join(dataDir, 'memory');
    if (!existsSync(memoryDir)) return { migrated: 0, skipped: 0 };

    let migrated = 0;
    let skipped = 0;
    const files = (readdirSync(memoryDir) as string[]).filter((f: string) => f.endsWith('.json'));
    for (const file of files) {
      if (file === 'disabled.json') {
        skipped++;
        continue;
      }
      try {
        const raw = readFileSync(join(memoryDir, file), 'utf8');
        const records = JSON.parse(raw);
        if (!Array.isArray(records)) {
          skipped++;
          continue;
        }
        for (const rec of records) {
          if (!rec || typeof rec !== 'object' || !rec.content || !rec.userId || !rec.id) {
            skipped++;
            continue;
          }
          const already = this.driver.get(
            'SELECT 1 FROM memory_items WHERE id = ? LIMIT 1',
            [rec.id]
          );
          if (already) {
            skipped++;
            continue;
          }
          this.addMemory({
            userId: String(rec.userId),
            workspaceId: null,
            kind: 'semantic',
            provenance: 'extracted',
            content: String(rec.content),
            confidence: 1,
            sourceRef: `legacy:${file}`,
            contentHash: this._hashContent(String(rec.content)),
            expiresAt: null,
            vector: null,
          });
          migrated++;
        }
      } catch {
        skipped++;
      }
    }
    return { migrated, skipped };
  }

  // ── Add Memory ─────────────────────────────────────────────────────────────

  addMemory(options: AddMemoryOptions): AddMemoryResult {
    this._ensureOpen();
    const now = this._now();
    const content = options.content.trim();
    const contentHash = options.contentHash ?? this._hashContent(content);

    // Duplicate detection
    const existing = this.driver.get(
      'SELECT * FROM memory_items WHERE user_id = ? AND content_hash = ? AND status != ? LIMIT 1',
      [options.userId, contentHash, 'deleted']
    );
    if (existing) {
      return {
        memory: this._rowToMemoryItem(existing as Record<string, unknown>),
        deduplicated: true,
        contradictions: [],
      };
    }

    // Contradiction detection: active memories sharing key subject/preference prefixes
    const contradictions: MemoryItem[] = [];
    const kind = this._normalizeKind(options.kind ?? undefined);
    const provenance = this._normalizeProvenance(options.provenance ?? undefined);
    const status: MemoryStatus = 'active';

    // Look for conflicting preference/fact memories with same subject prefix
    const subjectPrefix = content.slice(0, 60).toLowerCase();
    const workspaceParam = options.workspaceId ?? null;
    const candidates = this.driver.all(
      `SELECT * FROM memory_items
       WHERE user_id = ?
         AND (workspace_id = ? OR (workspace_id IS NULL AND ? IS NULL))
         AND status = 'active'
         AND kind IN ('preference', 'semantic', 'technical')
         AND lower(substr(content, 1, 60)) = ?
       LIMIT 20`,
      [options.userId, workspaceParam, workspaceParam, subjectPrefix]
    );
    for (const c of candidates) {
      const item = this._rowToMemoryItem(c as Record<string, unknown>);
      contradictions.push(item);
    }

    const id = `${Date.now().toString(36)}-${createHash('sha256').update(content + now).digest('hex').slice(0, 12)}`;

    this.driver.transaction(() => {
      this.driver.run(
        `INSERT INTO memory_items
          (id, user_id, workspace_id, kind, provenance, content, confidence, status,
           source_ref, content_hash, contradicts_id, expires_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id, options.userId, options.workspaceId ?? null, kind, provenance, content,
          options.confidence ?? 1, status, options.sourceRef ?? null, contentHash,
          options.contradictsId ?? null, options.expiresAt ?? null, now, now,
        ]
      );
      if (options.vector) {
        this.driver.run(
          `INSERT INTO memory_embeddings (memory_id, model, dimensions, vector_json)
           VALUES (?, ?, ?, ?)`,
          [id, this.embeddingModel, options.embeddingDimensions ?? this.embeddingDimensions, JSON.stringify(options.vector)]
        );
      }
    });

    const memory: MemoryItem = {
      id, userId: options.userId, workspaceId: options.workspaceId ?? null, kind, provenance,
      content, confidence: options.confidence ?? 1, status, sourceRef: options.sourceRef ?? null,
      contentHash, contradictsId: options.contradictsId ?? null, expiresAt: options.expiresAt ?? null,
      createdAt: now, updatedAt: now,
    };

    return { memory, deduplicated: false, contradictions };
  }

  // ── CRUD ───────────────────────────────────────────────────────────────────

  getMemory(userId: string, id: string): MemoryItem | undefined {
    this._ensureOpen();
    const row = this.driver.get(
      'SELECT * FROM memory_items WHERE id = ? AND user_id = ? AND status != ? LIMIT 1',
      [id, userId, 'deleted']
    );
    if (!row) return undefined;
    return this._rowToMemoryItem(row as Record<string, unknown>);
  }

  listMemories(userId: string, options: { workspaceId?: string | null; kind?: MemoryKind | null; status?: MemoryStatus | null; limit?: number; offset?: number } = {}): MemoryItem[] {
    this._ensureOpen();
    let sql = 'SELECT * FROM memory_items WHERE user_id = ? AND status != ?';
    const params: unknown[] = [userId, 'deleted'];
    if (options.workspaceId !== undefined) {
      sql += ' AND workspace_id = ?';
      params.push(options.workspaceId);
    }
    if (options.kind) {
      sql += ' AND kind = ?';
      params.push(options.kind);
    }
    if (options.status) {
      sql += ' AND status = ?';
      params.push(options.status);
    }
    sql += ' ORDER BY created_at DESC';
    if (options.limit) {
      sql += ' LIMIT ?';
      params.push(options.limit);
    }
    if (options.offset) {
      sql += ' OFFSET ?';
      params.push(options.offset);
    }
    return this.driver.all(sql, params).map(r => this._rowToMemoryItem(r as Record<string, unknown>));
  }

  updateMemory(userId: string, id: string, options: UpdateMemoryOptions): MemoryItem | undefined {
    this._ensureOpen();
    const existing = this.getMemory(userId, id);
    if (!existing) return undefined;

    const fields: string[] = [];
    const params: unknown[] = [];
    if (options.kind !== undefined) { fields.push('kind = ?'); params.push(options.kind); }
    if (options.provenance !== undefined) { fields.push('provenance = ?'); params.push(options.provenance); }
    if (options.content !== undefined) {
      fields.push('content = ?');
      params.push(options.content.trim());
      params.push(this._hashContent(options.content.trim()));
      fields.push('content_hash = ?');
    }
    if (options.confidence !== undefined) { fields.push('confidence = ?'); params.push(options.confidence); }
    if (options.status !== undefined) { fields.push('status = ?'); params.push(options.status); }
    if (options.sourceRef !== undefined) { fields.push('source_ref = ?'); params.push(options.sourceRef); }
    if (options.contradictsId !== undefined) { fields.push('contradicts_id = ?'); params.push(options.contradictsId); }
    if (options.expiresAt !== undefined) { fields.push('expires_at = ?'); params.push(options.expiresAt); }
    if (options.vector !== null && options.vector !== undefined) {
      this.driver.run(
        `INSERT OR REPLACE INTO memory_embeddings (memory_id, model, dimensions, vector_json)
         VALUES (?, ?, ?, ?)`,
        [id, this.embeddingModel, options.embeddingDimensions ?? this.embeddingDimensions, JSON.stringify(options.vector)]
      );
    }
    fields.push('updated_at = ?');
    params.push(this._now());
    params.push(id, userId);

    this.driver.run(
      `UPDATE memory_items SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`,
      params
    );

    return this.getMemory(userId, id);
  }

  deleteMemory(userId: string, id: string): boolean {
    this._ensureOpen();
    const info = this.driver.run(
      'UPDATE memory_items SET status = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status != ?',
      ['deleted', this._now(), id, userId, 'deleted']
    );
    return info.changes > 0;
  }

  purgeExpired(userId?: string): number {
    this._ensureOpen();
    const now = this._now();
    const params: unknown[] = ['deleted', now];
    let sql = 'UPDATE memory_items SET status = ?, updated_at = ? WHERE expires_at IS NOT NULL AND expires_at <= ? AND status = ?';
    params.push(now, 'active');
    if (userId) {
      sql += ' AND user_id = ?';
      params.push(userId);
    }
    const info = this.driver.run(sql, params);
    return info.changes;
  }

  // ── Hybrid Search ──────────────────────────────────────────────────────────

  search(options: SearchOptions): SearchResult[] {
    this._ensureOpen();
    const limit = Math.min(options.limit ?? 20, 100);
    const offset = options.offset ?? 0;
    const query = options.query.trim();
    const sanitized = this._sanitizeFts5Query(query);
    const hasFts = sanitized.length > 0;

    // BM25 via FTS5 on memory_items
    let bm25Rows: Record<string, unknown>[] = [];
    if (hasFts) {
      let ftsSql = `
        SELECT mi.*, bm25(memory_fts) AS bm25_score
        FROM memory_fts
        JOIN memory_items mi ON mi.rowid = memory_fts.rowid
        WHERE memory_fts MATCH ?
          AND mi.user_id = ? AND mi.status != ? AND mi.status != ?
      `;
      const ftsParams: unknown[] = [sanitized, options.userId, 'deleted', 'expired'];
      if (options.workspaceId !== undefined) { ftsSql += ' AND mi.workspace_id = ?'; ftsParams.push(options.workspaceId); }
      if (options.kind) { ftsSql += ' AND mi.kind = ?'; ftsParams.push(options.kind); }
      if (options.provenance) { ftsSql += ' AND mi.provenance = ?'; ftsParams.push(options.provenance); }
      ftsSql += ` ORDER BY bm25_score LIMIT ?`;
      ftsParams.push(limit * 3);
      bm25Rows = this.driver.all(ftsSql, ftsParams);
    }

    // Vector cosine on memory_embeddings
    let vectorRows: Record<string, unknown>[] = [];
    if (options.includeVector && options.vector) {
      vectorRows = this.driver.all(
        `SELECT mi.*, me.vector_json, me.model, me.dimensions
         FROM memory_embeddings me
         JOIN memory_items mi ON mi.id = me.memory_id
         WHERE mi.user_id = ? AND mi.status != ? AND mi.status != ?`,
        [options.userId, 'deleted', 'expired']
      );
    }

    // FTS5 on document_chunks (authorized folders)
    let chunkRows: Record<string, unknown>[] = [];
    if (hasFts) {
      chunkRows = this.driver.all(
        `SELECT dc.*, bm25(document_chunks_fts) AS bm25_score
         FROM document_chunks_fts
         JOIN document_chunks dc ON dc.rowid = document_chunks_fts.rowid
         WHERE document_chunks_fts MATCH ?
           AND dc.user_id = ?
         ORDER BY bm25_score LIMIT ?`,
        [sanitized, options.userId, limit * 3]
      );
    }

    // Combine & score via rank-based RRF (preserve cosine ordering on vector hits)
    const rankedVectors = vectorRows
      .map((row) => {
        const vec = this._parseVector(String(row.vector_json ?? null));
        const vScore = vec ? this._cosineSimilarity(options.vector ?? [], vec) : 0;
        return { row, vScore };
      })
      .sort((a, b) => b.vScore - a.vScore);

    const seen = new Set<string>();
    const results: SearchResult[] = [];

    const addResult = (
      row: Record<string, unknown>,
      bm25Rank: number,
      vectorRank: number,
      bm25Score: number,
      vectorScore: number,
    ): void => {
      const id = String(row.id);
      if (seen.has(id)) return;
      seen.add(id);

      const rrfScore =
        (bm25Rank > 0 ? 1 / (60 + bm25Rank) : 0) +
        (vectorRank > 0 ? 1 / (60 + vectorRank) : 0) +
        vectorScore * 0.01;

      const item = this._rowToMemoryItem(row as Record<string, unknown>);
      const uncertaintyNotice = this._uncertaintyNotice(item);

      results.push({
        ...item,
        score: rrfScore,
        bm25Score,
        vectorScore,
        uncertaintyNotice,
        contradictsId: item.contradictsId,
        expiresAt: item.expiresAt,
      });
    };

    bm25Rows.forEach((row, idx) => addResult(row, idx + 1, 0, 1, 0));
    rankedVectors.forEach(({ row, vScore }, idx) => addResult(row, 0, idx + 1, 0, vScore));
    chunkRows.forEach((row, idx) => addResult(row as Record<string, unknown>, idx + 1, 0, 1, 0));

    results.sort((a, b) => b.score - a.score);
    return results.slice(offset, offset + limit);
  }

  async addMemoryWithEmbedding(options: AddMemoryOptions): Promise<AddMemoryResult>;
  async addMemoryWithEmbedding(
    userId: string,
    options: Omit<AddMemoryOptions, 'userId'> & { category?: string },
  ): Promise<AddMemoryResult>;
  async addMemoryWithEmbedding(
    optionsOrUserId: AddMemoryOptions | string,
    maybeOptions?: Omit<AddMemoryOptions, 'userId'> & { category?: string },
  ): Promise<AddMemoryResult> {
    const options: AddMemoryOptions = typeof optionsOrUserId === 'string'
      ? {
          ...(maybeOptions as Omit<AddMemoryOptions, 'userId'>),
          userId: optionsOrUserId,
          kind: maybeOptions?.kind ?? maybeOptions?.category ?? 'semantic',
        }
      : optionsOrUserId;
    let vector = options.vector ?? null;
    if (!vector && this.embeddingProvider?.isConfigured()) {
      try {
        const vectors = await this.embeddingProvider.embed([options.content.trim()]);
        if (vectors[0] && vectors[0].length > 0) {
          vector = vectors[0];
        }
      } catch {
        // Non-fatal: store memory even if embedding worker is offline
      }
    }
    return this.addMemory({
      ...options,
      vector,
      embeddingModel: options.embeddingModel ?? this.embeddingProvider?.id ?? this.embeddingModel,
      embeddingDimensions: vector ? vector.length : options.embeddingDimensions,
    });
  }

  async semanticSearch(options: SearchOptions): Promise<SearchResult[]>;
  async semanticSearch(userId: string, query: string, limit?: number): Promise<SearchResult[]>;
  async semanticSearch(
    optionsOrUserId: SearchOptions | string,
    maybeQuery?: string,
    maybeLimit?: number,
  ): Promise<SearchResult[]> {
    const options: SearchOptions = typeof optionsOrUserId === 'string'
      ? {
          userId: optionsOrUserId,
          query: maybeQuery ?? '',
          ...(maybeLimit !== undefined ? { limit: maybeLimit } : {}),
        }
      : optionsOrUserId;
    let vector = options.vector ?? null;
    let includeVector = options.includeVector ?? false;
    if (!vector && options.query.trim() && this.embeddingProvider?.isConfigured()) {
      try {
        const vectors = await this.embeddingProvider.embed([options.query.trim()]);
        if (vectors[0] && vectors[0].length > 0) {
          vector = vectors[0];
          includeVector = true;
        }
      } catch {
        // Non-fatal fallback to BM25
      }
    }
    return this.search({ ...options, vector, includeVector });
  }

  private _uncertaintyNotice(item: MemoryItem): string | null {
    if (item.provenance === 'inferred' || item.confidence < 0.6) {
      return `Uncertain memory (provenance: ${item.provenance}, confidence: ${item.confidence.toFixed(2)}). Do not treat as established fact.`;
    }
    return null;
  }

  // ── Knowledge Graph ────────────────────────────────────────────────────────

  addKnowledgeNode(userId: string, workspaceId: string | null, entityType: string, name: string, propertiesJson: string | null): KnowledgeNode {
    this._ensureOpen();
    const id = `${Date.now().toString(36)}-${createHash('sha256').update(name + userId).digest('hex').slice(0, 12)}`;
    const now = this._now();
    this.driver.run(
      `INSERT INTO knowledge_nodes (id, user_id, workspace_id, entity_type, name, properties_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, userId, workspaceId, entityType, name, propertiesJson, now, now]
    );
    return { id, userId, workspaceId, entityType, name, propertiesJson, createdAt: now, updatedAt: now };
  }

  listKnowledgeNodes(userId: string, workspaceId?: string | null): KnowledgeNode[] {
    this._ensureOpen();
    let sql = 'SELECT * FROM knowledge_nodes WHERE user_id = ?';
    const params: unknown[] = [userId];
    if (workspaceId !== undefined) { sql += ' AND workspace_id = ?'; params.push(workspaceId); }
    sql += ' ORDER BY name';
    return this.driver.all(sql, params).map(r => this._rowToKnowledgeNode(r as Record<string, unknown>));
  }

  addKnowledgeEdge(userId: string, sourceNodeId: string, targetNodeId: string, relation: string, weight: number, evidenceMemoryId: string | null): KnowledgeEdge {
    this._ensureOpen();
    const id = `${Date.now().toString(36)}-${createHash('sha256').update(sourceNodeId + targetNodeId + relation).digest('hex').slice(0, 12)}`;
    const now = this._now();
    this.driver.run(
      `INSERT INTO knowledge_edges (id, user_id, source_node_id, target_node_id, relation, weight, evidence_memory_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, userId, sourceNodeId, targetNodeId, relation, weight, evidenceMemoryId, now]
    );
    return { id, userId, sourceNodeId, targetNodeId, relation, weight, evidenceMemoryId, createdAt: now };
  }

  listKnowledgeEdges(userId: string): KnowledgeEdge[] {
    this._ensureOpen();
    return this.driver.all(
      'SELECT * FROM knowledge_edges WHERE user_id = ? ORDER BY created_at DESC',
      [userId]
    ).map(r => this._rowToKnowledgeEdge(r as Record<string, unknown>));
  }

  deleteKnowledgeNode(userId: string, id: string): boolean {
    this._ensureOpen();
    const info = this.driver.run('DELETE FROM knowledge_nodes WHERE id = ? AND user_id = ?', [id, userId]);
    return info.changes > 0;
  }

  deleteKnowledgeEdge(userId: string, id: string): boolean {
    this._ensureOpen();
    const info = this.driver.run('DELETE FROM knowledge_edges WHERE id = ? AND user_id = ?', [id, userId]);
    return info.changes > 0;
  }

  // ── Backup / Export / Import ───────────────────────────────────────────────

  exportSnapshot(userId: string): ExportSnapshot {
    this._ensureOpen();
    return {
      schemaVersion: 2,
      exportedAt: this._now(),
      userId,
      memoryItems: this.listMemories(userId, { status: 'active' }).map(m => ({ ...m })),
      knowledgeNodes: this.listKnowledgeNodes(userId),
      knowledgeEdges: this.listKnowledgeEdges(userId),
      indexedFolders: this.listFolders(userId),
      indexedFiles: this.listFiles(userId),
      documentChunks: this.listChunks(userId),
    };
  }

  importSnapshot(userId: string, snapshot: unknown): { imported: number } {
    this._ensureOpen();
    const s = snapshot as ExportSnapshot;
    if (s.schemaVersion !== 2 || s.userId !== userId) {
      throw new Error('Invalid snapshot schema or user mismatch.');
    }

    let imported = 0;
    this.driver.transaction(() => {
      for (const item of s.memoryItems ?? []) {
        try {
          this.driver.run(
            `INSERT OR IGNORE INTO memory_items
              (id, user_id, workspace_id, kind, provenance, content, confidence, status,
               source_ref, content_hash, contradicts_id, expires_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [item.id, item.userId, item.workspaceId, item.kind, item.provenance, item.content,
             item.confidence, item.status, item.sourceRef, item.contentHash, item.contradictsId,
             item.expiresAt, item.createdAt, item.updatedAt]
          );
          imported++;
        } catch { /* skip corrupt row */ }
      }
      for (const node of s.knowledgeNodes ?? []) {
        try {
          this.driver.run(
            `INSERT OR IGNORE INTO knowledge_nodes (id, user_id, workspace_id, entity_type, name, properties_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [node.id, node.userId, node.workspaceId, node.entityType, node.name, node.propertiesJson, node.createdAt, node.updatedAt]
          );
          imported++;
        } catch { /* skip */ }
      }
      for (const edge of s.knowledgeEdges ?? []) {
        try {
          this.driver.run(
            `INSERT OR IGNORE INTO knowledge_edges (id, user_id, source_node_id, target_node_id, relation, weight, evidence_memory_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [edge.id, edge.userId, edge.sourceNodeId, edge.targetNodeId, edge.relation, edge.weight, edge.evidenceMemoryId, edge.createdAt]
          );
          imported++;
        } catch { /* skip */ }
      }
    });
    return { imported };
  }

  // ── Folder Indexer support (delegated) ─────────────────────────────────────

  listFolders(userId: string): IndexedFolder[] {
    this._ensureOpen();
    return this.driver.all(
      'SELECT * FROM indexed_folders WHERE user_id = ? ORDER BY created_at DESC',
      [userId]
    ).map(r => this._rowToFolder(r as Record<string, unknown>));
  }

  getFolder(userId: string, id: string): IndexedFolder | undefined {
    this._ensureOpen();
    const row = this.driver.get('SELECT * FROM indexed_folders WHERE id = ? AND user_id = ? LIMIT 1', [id, userId]);
    return row ? this._rowToFolder(row as Record<string, unknown>) : undefined;
  }

  createFolder(userId: string, workspaceId: string | null, rootPath: string): IndexedFolder {
    this._ensureOpen();
    const id = `${Date.now().toString(36)}-${createHash('sha256').update(rootPath + userId).digest('hex').slice(0, 12)}`;
    const now = this._now();
    this.driver.run(
      `INSERT INTO indexed_folders (id, user_id, workspace_id, root_path, status, file_count, chunk_count, last_indexed_at, created_at)
       VALUES (?, ?, ?, ?, ?, 0, 0, null, ?)`,
      [id, userId, workspaceId, rootPath, 'idle', now]
    );
    return { id, userId, workspaceId, rootPath, status: 'idle', fileCount: 0, chunkCount: 0, lastIndexedAt: null, createdAt: now };
  }

  deleteFolder(userId: string, id: string): boolean {
    this._ensureOpen();
    const info = this.driver.run('DELETE FROM indexed_folders WHERE id = ? AND user_id = ?', [id, userId]);
    return info.changes > 0;
  }

  updateFolderStats(userId: string, id: string, stats: { fileCount: number; chunkCount: number; lastIndexedAt: string; status: string }): void {
    this._ensureOpen();
    this.driver.run(
      `UPDATE indexed_folders SET file_count = ?, chunk_count = ?, last_indexed_at = ?, status = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
      [stats.fileCount, stats.chunkCount, stats.lastIndexedAt, stats.status, this._now(), id, userId]
    );
  }

  listFiles(userId?: string, folderId?: string): IndexedFile[] {
    this._ensureOpen();
    let sql = 'SELECT * FROM indexed_files';
    const params: unknown[] = [];
    const conds: string[] = [];
    if (userId) { conds.push('folder_id IN (SELECT id FROM indexed_folders WHERE user_id = ?)'); params.push(userId); }
    if (folderId) { conds.push('folder_id = ?'); params.push(folderId); }
    if (conds.length) sql += ' WHERE ' + conds.join(' AND ');
    sql += ' ORDER BY relative_path';
    return this.driver.all(sql, params).map(r => this._rowToFile(r as Record<string, unknown>));
  }

  listChunks(userId?: string): DocumentChunk[] {
    this._ensureOpen();
    let sql = 'SELECT * FROM document_chunks';
    const params: unknown[] = [];
    if (userId) { sql += ' WHERE user_id = ?'; params.push(userId); }
    sql += ' ORDER BY relative_path, chunk_index';
    return this.driver.all(sql, params).map(r => this._rowToChunk(r as Record<string, unknown>));
  }

  upsertFile(userId: string, folderId: string, relativePath: string, sha256: string, sizeBytes: number, mtimeMs: number, chunkCount: number): IndexedFile {
    this._ensureOpen();
    const id = `${Date.now().toString(36)}-${createHash('sha256').update(relativePath + folderId).digest('hex').slice(0, 12)}`;
    const now = this._now();
    this.driver.run(
      `INSERT OR REPLACE INTO indexed_files (id, folder_id, relative_path, sha256, size_bytes, mtime_ms, chunk_count, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, folderId, relativePath, sha256, sizeBytes, mtimeMs, chunkCount, now]
    );
    return { id, folderId, relativePath, sha256, sizeBytes, mtimeMs, chunkCount, updatedAt: now };
  }

  deleteFile(fileId: string): void {
    this._ensureOpen();
    this.driver.run('DELETE FROM indexed_files WHERE id = ?', [fileId]);
  }

  upsertChunk(chunk: Omit<DocumentChunk, 'id'>): DocumentChunk {
    this._ensureOpen();
    const id = `${Date.now().toString(36)}-${createHash('sha256').update(chunk.relativePath + chunk.chunkIndex.toString()).digest('hex').slice(0, 12)}`;
    const now = this._now();
    this.driver.run(
      `INSERT INTO document_chunks (id, folder_id, file_id, user_id, relative_path, chunk_index, line_start, line_end, content, vector_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, chunk.folderId, chunk.fileId, chunk.userId, chunk.relativePath, chunk.chunkIndex, chunk.lineStart, chunk.lineEnd, chunk.content, chunk.vectorJson ?? null]
    );
    return { ...chunk, id };
  }

  deleteChunksForFile(fileId: string): void {
    this._ensureOpen();
    this.driver.run('DELETE FROM document_chunks WHERE file_id = ?', [fileId]);
  }

  private _rowToFolder(row: Record<string, unknown>): IndexedFolder {
    return {
      id: String(row.id),
      userId: String(row.user_id),
      workspaceId: row.workspace_id ? String(row.workspace_id) : null,
      rootPath: String(row.root_path),
      status: String(row.status) as 'idle' | 'indexing' | 'done' | 'error',
      fileCount: Number(row.file_count),
      chunkCount: Number(row.chunk_count),
      lastIndexedAt: row.last_indexed_at ? String(row.last_indexed_at) : null,
      createdAt: String(row.created_at),
    };
  }

  private _rowToFile(row: Record<string, unknown>): IndexedFile {
    return {
      id: String(row.id),
      folderId: String(row.folder_id),
      relativePath: String(row.relative_path),
      sha256: String(row.sha256),
      sizeBytes: Number(row.size_bytes),
      mtimeMs: Number(row.mtime_ms),
      chunkCount: Number(row.chunk_count),
      updatedAt: String(row.updated_at),
    };
  }

  private _rowToChunk(row: Record<string, unknown>): DocumentChunk {
    return {
      id: String(row.id),
      folderId: String(row.folder_id),
      fileId: String(row.file_id),
      userId: String(row.user_id),
      relativePath: String(row.relative_path),
      chunkIndex: Number(row.chunk_index),
      lineStart: Number(row.line_start),
      lineEnd: Number(row.line_end),
      content: String(row.content),
      vectorJson: row.vector_json ? String(row.vector_json) : null,
    };
  }

  // ── Internal ───────────────────────────────────────────────────────────────

  private _ensureOpen(): void {
    if (!this.initialized || this.driver === null) {
      throw new Error('SqliteMemoryEngine is not open. Call open() first.');
    }
  }
}
