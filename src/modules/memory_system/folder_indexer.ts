import { createHash } from 'node:crypto';
import { existsSync, lstatSync, realpathSync, readdirSync, readFileSync, statSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { SqliteMemoryEngine } from './sqlite_memory_engine.js';

// ── Constants ──────────────────────────────────────────────────────────────────

const MAX_FILE_SIZE = 2 * 1024 * 1024; // 2 MB
const MAX_FILES_PER_FOLDER = 2000;
const CHUNK_CHARS = 1200;
const CHUNK_OVERLAP = 150;

const INDEXABLE_EXTENSIONS = new Set([
  '.md', '.txt', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.rs', '.go', '.java', '.json', '.yaml', '.yml', '.toml',
  '.csv', '.html', '.css', '.sql',
]);

export const HIDDEN_DIR_NAMES = new Set([
  '.git', 'node_modules', '.nox-data', '.vercel', 'dist', 'target',
  '.ssh', '.aws', '.gnupg',
]);

const SECRET_FILE_NAMES = new Set([
  '.env', '.env.local', '.env.development', '.env.production', '.env.test',
  'secret.pem', 'id_rsa', 'id_ed25519',
]);
const SECRET_FILE_EXTENSIONS = new Set(['.pem', '.key', '.p12', '.pfx']);

// ── System root denylist ───────────────────────────────────────────────────────

export const FORBIDDEN_SYSTEM_ROOTS = [
  '/', '/etc', '/usr', '/bin', '/sbin', '/boot', '/System',
  'C:\\', 'C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)',
  'C:\\Users\\Public', 'C:\\$Recycle.Bin',
];

export function isForbiddenSystemRoot(folderPath: string): boolean {
  const normalized = resolve(folderPath).toLowerCase();
  for (const root of FORBIDDEN_SYSTEM_ROOTS) {
    const r = resolve(root).toLowerCase();
    if (normalized === r || normalized.startsWith(r + sep) || normalized.startsWith(r.replace('\\', '/') + '/')) {
      return true;
    }
  }
  return false;
}

// ── Secret / hidden path checks ────────────────────────────────────────────────

export function isSecretFileName(name: string): boolean {
  const lower = name.toLowerCase();
  if (SECRET_FILE_NAMES.has(lower)) return true;
  if (lower.startsWith('.env') && lower !== '.env.example') return true;
  const ext = lower.slice(lower.lastIndexOf('.'));
  if (SECRET_FILE_EXTENSIONS.has(ext)) return true;
  return false;
}

function pathContainsHiddenOrSecret(dirParts: string[]): boolean {
  for (const part of dirParts) {
    if (HIDDEN_DIR_NAMES.has(part.toLowerCase())) return true;
    if (isSecretFileName(part)) return true;
  }
  return false;
}

// ── Symlink safety ─────────────────────────────────────────────────────────────

function isPathInsideRoot(targetPath: string, canonicalRoot: string): boolean {
  const relative = sep === '\\'
    ? targetPath.toLowerCase().slice(canonicalRoot.toLowerCase().length)
    : targetPath.slice(canonicalRoot.length);
  if (relative.startsWith(sep) || relative.startsWith('/')) return true;
  return relative === '' || relative.startsWith('.') === false;
}

function symlinkEscapesRoot(entryPath: string, canonicalRoot: string): { escapes: boolean; target?: string } {
  let lst: Stats;
  try {
    lst = lstatSync(entryPath);
  } catch {
    return { escapes: true };
  }
  if (!lst.isSymbolicLink()) return { escapes: false };
  let target: string;
  try {
    target = realpathSync(entryPath);
  } catch {
    return { escapes: true }; // broken symlink → treat as escape
  }
  try {
    const canonicalTarget = realpathSync(target);
    const relative = sep === '\\'
      ? canonicalTarget.toLowerCase().slice(canonicalRoot.toLowerCase().length)
      : canonicalTarget.slice(canonicalRoot.length);
    if (relative.startsWith('..') || relative.startsWith('/') || (sep === '\\' && relative.startsWith('\\'))) {
      return { escapes: true, target: canonicalTarget };
    }
    return { escapes: false, target: canonicalTarget };
  } catch {
    return { escapes: true }; // target does not exist → treat as escape
  }
}

// ── Chunking ───────────────────────────────────────────────────────────────────

function chunkText(content: string): Array<{ content: string; lineStart: number; lineEnd: number }> {
  const lines = content.split('\n');
  const chunks: Array<{ content: string; lineStart: number; lineEnd: number }> = [];
  let current = '';
  let startLine = 1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNum = i + 1;
    const addition = current ? current + '\n' + line : line;
    if (addition.length > CHUNK_CHARS && current) {
      chunks.push({ content: current, lineStart: startLine, lineEnd: lineNum - 1 });
      const overlapLines = current.split('\n').slice(-Math.ceil(CHUNK_OVERLAP / 60));
      current = overlapLines.join('\n') + '\n' + line;
      startLine = lineNum - overlapLines.length;
    } else {
      current = addition;
    }
  }
  if (current.trim()) {
    chunks.push({ content: current, lineStart: startLine, lineEnd: lines.length });
  }
  return chunks;
}

// ── FolderIndexer ──────────────────────────────────────────────────────────────

export interface IndexOptions {
  userId: string;
  folderId: string;
  workspaceId: string | null;
  rootPath: string;
  engine: SqliteMemoryEngine;
  onProgress?: (stats: { scanned: number; skipped: number; updated: number; removed: number }) => void;
}

export class FolderIndexer {
  private engine: SqliteMemoryEngine;
  private cancelled = false;

  constructor(engine: SqliteMemoryEngine) {
    this.engine = engine;
  }

  cancel(): void {
    this.cancelled = true;
  }

  authorizeFolder(userId: string, folderPath: string, workspaceId: string | null): { ok: true; folder: { id: string; rootPath: string } } | { ok: false; code: string; message: string } {
    if (!folderPath || !folderPath.trim()) {
      return { ok: false, code: 'INVALID_FOLDER_PATH', message: 'Folder path is required.' };
    }
    const trimmed = folderPath.trim();

    // Check forbidden system roots BEFORE resolving (covers paths that don't exist on this OS)
    if (isForbiddenSystemRoot(trimmed)) {
      return { ok: false, code: 'FORBIDDEN_FOLDER_PATH', message: 'Authorizing system directories is not permitted.' };
    }

    let canonicalRoot: string;
    try {
      canonicalRoot = realpathSync(trimmed);
    } catch {
      return { ok: false, code: 'INVALID_FOLDER_PATH', message: 'Folder path does not exist or cannot be resolved.' };
    }
    if (!existsSync(canonicalRoot)) {
      return { ok: false, code: 'INVALID_FOLDER_PATH', message: 'Folder path does not exist.' };
    }
    // Check forbidden system roots on the canonical resolved path too
    if (isForbiddenSystemRoot(canonicalRoot)) {
      return { ok: false, code: 'FORBIDDEN_FOLDER_PATH', message: 'Authorizing system directories is not permitted.' };
    }
    let st: Stats;
    try {
      st = statSync(canonicalRoot);
    } catch {
      return { ok: false, code: 'INVALID_FOLDER_PATH', message: 'Cannot stat folder path.' };
    }
    if (!st.isDirectory()) {
      return { ok: false, code: 'INVALID_FOLDER_PATH', message: 'Path is not a directory.' };
    }

    // Persist folder via engine
    const folder = this.engine.createFolder(userId, workspaceId, canonicalRoot);
    return { ok: true, folder: { id: folder.id, rootPath: folder.rootPath } };
  }

  async indexFolder(options: IndexOptions): Promise<{ ok: true; stats: IndexStats } | { ok: false; code: string; message: string }> {
    const { userId, folderId, workspaceId, rootPath, engine, onProgress } = options;
    this.cancelled = false;

    // Check forbidden system roots BEFORE resolving (covers paths that don't exist on this OS)
    if (isForbiddenSystemRoot(rootPath)) {
      return { ok: false, code: 'FORBIDDEN_FOLDER_PATH', message: 'Indexing system directories is not permitted.' };
    }

    let canonicalRoot: string;
    try {
      canonicalRoot = realpathSync(rootPath);
    } catch {
      return { ok: false, code: 'INVALID_FOLDER_PATH', message: 'Folder path does not exist or cannot be resolved.' };
    }
    if (!existsSync(canonicalRoot)) {
      return { ok: false, code: 'INVALID_FOLDER_PATH', message: 'Folder path does not exist.' };
    }
    if (isForbiddenSystemRoot(canonicalRoot)) {
      return { ok: false, code: 'FORBIDDEN_FOLDER_PATH', message: 'Indexing system directories is not permitted.' };
    }

    // Snapshot current DB files for this folder to detect deletions
    const existingFiles = new Map<string, { id: string; sha256: string }>();
    for (const f of engine.listFiles(userId, folderId)) {
      existingFiles.set(f.relativePath, { id: f.id, sha256: f.sha256 });
    }

    const seen = new Set<string>();
    let scanned = 0;
    let skipped = 0;
    let updated = 0;
    let removed = 0;
    const visitedDirs = new Set<string>();

    const walk = (dir: string): void => {
      if (this.cancelled) return;
      let canonicalDir: string;
      try {
        canonicalDir = realpathSync(dir);
      } catch {
        return;
      }
      if (visitedDirs.has(canonicalDir)) return; // cycle guard
      visitedDirs.add(canonicalDir);

      let entries: string[];
      try {
        entries = readdirSync(dir);
      } catch {
        return;
      }
      for (const name of entries) {
        if (this.cancelled) return;
        const entryPath = join(dir, name);
        const rel = name;

        // Skip hidden/secret dirs and files
        if (HIDDEN_DIR_NAMES.has(name.toLowerCase())) continue;
        if (isSecretFileName(name)) continue;

        // Symlink safety: inspect with lstatSync FIRST
        const symlinkCheck = symlinkEscapesRoot(entryPath, canonicalRoot);
        if (symlinkCheck.escapes) continue;

        let st: Stats;
        try {
          st = statSync(entryPath);
        } catch {
          continue;
        }

        if (st.isDirectory()) {
          walk(entryPath);
        } else if (st.isFile()) {
          scanned++;
          if (scanned > MAX_FILES_PER_FOLDER) continue;
          const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
          if (!INDEXABLE_EXTENSIONS.has(ext)) continue;
          // Build proper relative path from root
          const fullRel = dir === rootPath ? rel : join(dir.slice(rootPath.length + 1), rel);
          seen.add(fullRel);

          if (fullRel.length > 0 && pathContainsHiddenOrSecret(fullRel.split(sep))) continue;

          // Size cap
          let size = 0;
          let mtime = 0;
          try {
            size = st.size;
            mtime = st.mtimeMs;
          } catch {
            continue;
          }
          if (size > MAX_FILE_SIZE) continue;

          // Hash
          let sha = '';
          try {
            const buf = readFileSync(entryPath);
            sha = createHash('sha256').update(buf).digest('hex');
          } catch {
            continue;
          }

          const existing = existingFiles.get(fullRel);
          if (existing && existing.sha256 === sha) {
            skipped++;
            seen.add(fullRel);
            continue;
          }

          // Chunk & index
          let content = '';
          try {
            content = readFileSync(entryPath, 'utf8');
          } catch {
            continue;
          }
          const chunks = chunkText(content);

          // Remove old chunks for this file if re-indexing
          if (existing) {
            engine.deleteChunksForFile(existing.id);
            updated++;
          } else {
            updated++;
          }

          let fileId = existing?.id;
          if (!fileId) {
            const rec = engine.upsertFile(userId, folderId, fullRel, sha, size, mtime, chunks.length);
            fileId = rec.id;
          } else {
            engine.upsertFile(userId, folderId, fullRel, sha, size, mtime, chunks.length);
          }

          const now = new Date().toISOString();
          let chunkIdx = 0;
          for (const ch of chunks) {
            engine.upsertChunk({
              folderId,
              fileId,
              userId,
              relativePath: fullRel,
              chunkIndex: chunkIdx,
              lineStart: ch.lineStart,
              lineEnd: ch.lineEnd,
              content: ch.content,
              vectorJson: null,
            });
            chunkIdx++;
          }
        }
      }
    };

    walk(canonicalRoot);

    // Remove deleted files
    for (const [rel, info] of existingFiles) {
      if (!seen.has(rel)) {
        engine.deleteChunksForFile(info.id);
        engine.deleteFile(info.id);
        removed++;
      }
    }

    // Update folder stats
    const allFiles = engine.listFiles(userId, folderId);
    const totalChunks = allFiles.reduce((sum, f) => sum + f.chunkCount, 0);
    engine.updateFolderStats(userId, folderId, {
      fileCount: allFiles.length,
      chunkCount: totalChunks,
      lastIndexedAt: new Date().toISOString(),
      status: 'done',
    });

    onProgress?.({ scanned, skipped, updated, removed });
    return { ok: true, stats: { scanned, skipped, updated, removed } };
  }
}

export interface IndexStats {
  scanned: number;
  skipped: number;
  updated: number;
  removed: number;
}
