import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, renameSync, readFileSync, appendFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { resolve, join, dirname, sep } from 'node:path';

export interface FileStorageOptions {
  readonly dataDir: string;
  readonly subdir?: string;
}

function ensureDirectory(path: string): void {
  mkdirSync(path, { recursive: true });
}

function atomicWrite(filePath: string, data: string): void {
  ensureDirectory(dirname(filePath));
  const pid = process.pid;
  const timestamp = Date.now();
  const random = randomBytes(6).toString('hex');
  const tempPath = `${filePath}.tmp.${pid}.${timestamp}.${random}`;
  writeFileSync(tempPath, data, { encoding: 'utf8', mode: 0o600 });
  renameSync(tempPath, filePath);
}

function safeReadJson<T>(filePath: string, fallback: T): T {
  try {
    if (!existsSync(filePath)) {
      return fallback;
    }
    const content = readFileSync(filePath, 'utf8');
    if (!content.trim()) {
      return fallback;
    }
    return JSON.parse(content) as T;
  } catch {
    return fallback;
  }
}

function safeReadJsonl<T>(filePath: string): T[] {
  try {
    if (!existsSync(filePath)) {
      return [];
    }
    const content = readFileSync(filePath, 'utf8');
    if (!content.trim()) {
      return [];
    }
    return content.trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as T);
  } catch {
    return [];
  }
}

function resolveSafePath(baseDir: string, requestedPath: string): string {
  const resolvedBase = resolve(baseDir);
  const resolvedRequested = resolve(resolvedBase, requestedPath);
  const baseWithSep = resolvedBase.endsWith(sep) ? resolvedBase : resolvedBase + sep;
  if (resolvedRequested !== resolvedBase && !resolvedRequested.startsWith(baseWithSep)) {
    throw new Error('Path traversal attempt blocked');
  }
  return resolvedRequested;
}

export function createFileStorage(options: FileStorageOptions) {
  const baseDir = resolve(options.dataDir);
  const subdir = options.subdir ? join(baseDir, options.subdir) : baseDir;
  ensureDirectory(subdir);

  return {
    baseDir,
    subdir,
    atomicWrite,
    safeReadJson,
    safeReadJsonl,
    resolveSafePath,
    ensureDirectory,
  };
}

export function listJsonFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter(f => f.endsWith('.json'))
    .map(f => join(dir, f));
}

export function listJsonlFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter(f => f.endsWith('.jsonl'))
    .map(f => join(dir, f));
}

export function getFileSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}