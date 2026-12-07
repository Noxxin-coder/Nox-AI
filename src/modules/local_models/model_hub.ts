import { createHash } from 'node:crypto';
import {
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  closeSync,
} from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { assertSafeSurfaceUrl } from '../security_guard/url_validator.js';
import type { HardwareProfile } from './hardware_profiler.js';

export type SovereignModelRole = 'chat' | 'coding' | 'reasoning' | 'embedding' | 'audio' | 'image';

export interface SovereignCatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly repo: string;
  readonly filename: string;
  readonly downloadUrl: string;
  readonly license: 'Apache-2.0' | 'MIT';
  readonly commercialAllowed: true;
  readonly sizeBytes: number;
  readonly minRamMb: number;
  readonly minVramMb: number;
  readonly quantization: string;
  readonly roles: readonly SovereignModelRole[];
  readonly sha256?: string;
  readonly description: string;
}

export interface InstalledModelRecord {
  readonly id: string;
  readonly name: string;
  readonly filename: string;
  readonly filePath: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly license: string;
  readonly role: SovereignModelRole;
  readonly source: 'hub' | 'imported';
  readonly installedAt: string;
}

export interface ModelDownloadOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (downloadedBytes: number, totalBytes: number | null) => void;
  readonly expectedSha256?: string;
}

export interface ModelHubOptions {
  readonly dataDir?: string;
  readonly modelsDir?: string;
  readonly fetchImpl?: typeof fetch;
}

export class ModelHubError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'ModelHubError';
  }
}

export const SOVEREIGN_MODEL_CATALOG: readonly SovereignCatalogEntry[] = [
  {
    id: 'noxxin-core-3b-q4',
    name: 'NOXXIN Core 3B (Qwen2.5-3B Q4_K_M)',
    repo: 'Qwen/Qwen2.5-3B-Instruct-GGUF',
    filename: 'qwen2.5-3b-instruct-q4_k_m.gguf',
    downloadUrl: 'https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/main/qwen2.5-3b-instruct-q4_k_m.gguf',
    license: 'Apache-2.0',
    commercialAllowed: true,
    sizeBytes: 2_100_000_000,
    minRamMb: 4096,
    minVramMb: 3072,
    quantization: 'Q4_K_M',
    roles: ['chat', 'coding'],
    description: 'Fastest lightweight Apache-2.0 model — ideal for laptops, CPUs, and 4 GB GPUs.',
  },
  {
    id: 'noxxin-core-7b-q4',
    name: 'NOXXIN Core 7B (Qwen2.5-7B Q4_K_M)',
    repo: 'Qwen/Qwen2.5-7B-Instruct-GGUF',
    filename: 'qwen2.5-7b-instruct-q4_k_m.gguf',
    downloadUrl: 'https://huggingface.co/Qwen/Qwen2.5-7B-Instruct-GGUF/resolve/main/qwen2.5-7b-instruct-q4_k_m.gguf',
    license: 'Apache-2.0',
    commercialAllowed: true,
    sizeBytes: 4_680_000_000,
    minRamMb: 8192,
    minVramMb: 6144,
    quantization: 'Q4_K_M',
    roles: ['chat', 'coding', 'reasoning'],
    description: 'Balanced default Apache-2.0 flagship for chat, tool use, and daily engineering.',
  },
  {
    id: 'noxxin-coder-7b-q4',
    name: 'NOXXIN Coder 7B (Qwen2.5-Coder-7B Q4_K_M)',
    repo: 'Qwen/Qwen2.5-Coder-7B-Instruct-GGUF',
    filename: 'qwen2.5-coder-7b-instruct-q4_k_m.gguf',
    downloadUrl: 'https://huggingface.co/Qwen/Qwen2.5-Coder-7B-Instruct-GGUF/resolve/main/qwen2.5-coder-7b-instruct-q4_k_m.gguf',
    license: 'Apache-2.0',
    commercialAllowed: true,
    sizeBytes: 4_680_000_000,
    minRamMb: 8192,
    minVramMb: 6144,
    quantization: 'Q4_K_M',
    roles: ['coding'],
    description: 'Specialized Apache-2.0 software engineering and code generation model.',
  },
  {
    id: 'noxxin-phi4-14b-q4',
    name: 'NOXXIN Reasoner 14B (Phi-4 Q4_K_M)',
    repo: 'bartowski/phi-4-GGUF',
    filename: 'phi-4-Q4_K_M.gguf',
    downloadUrl: 'https://huggingface.co/bartowski/phi-4-GGUF/resolve/main/phi-4-Q4_K_M.gguf',
    license: 'MIT',
    commercialAllowed: true,
    sizeBytes: 9_050_000_000,
    minRamMb: 16384,
    minVramMb: 12288,
    quantization: 'Q4_K_M',
    roles: ['reasoning', 'coding'],
    description: 'High-accuracy MIT reasoning & STEM model for 12 GB+ GPUs or 16 GB+ workstations.',
  },
  {
    id: 'noxxin-embed-nomic',
    name: 'NOXXIN Embeddings (Nomic Embed v1.5 Q4_K_M)',
    repo: 'nomic-ai/nomic-embed-text-v1.5-GGUF',
    filename: 'nomic-embed-text-v1.5.Q4_K_M.gguf',
    downloadUrl: 'https://huggingface.co/nomic-ai/nomic-embed-text-v1.5-GGUF/resolve/main/nomic-embed-text-v1.5.Q4_K_M.gguf',
    license: 'Apache-2.0',
    commercialAllowed: true,
    sizeBytes: 85_000_000,
    minRamMb: 512,
    minVramMb: 256,
    quantization: 'Q4_K_M',
    roles: ['embedding'],
    description: 'Compact local embedding model for semantic SQLite memory & folder RAG.',
  },
];

const GGUF_MAGIC = Buffer.from('GGUF', 'ascii');

export function isGgufMagicValid(filePath: string): boolean {
  if (!existsSync(filePath)) return false;
  try {
    const fd = openSync(filePath, 'r');
    try {
      const header = Buffer.alloc(4);
      const bytesRead = readSync(fd, header, 0, 4, 0);
      return bytesRead === 4 && header.subarray(0, 4).equals(GGUF_MAGIC);
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
}

async function computeSha256(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolvePromise, reject) => {
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolvePromise());
    stream.on('error', reject);
  });
  return hash.digest('hex');
}

function sanitizeId(raw: string): string {
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || `model-${Date.now().toString(36)}`;
}

export class ModelHubManager {
  readonly modelsDir: string;
  private readonly manifestPath: string;
  private readonly fetchImpl: typeof fetch;
  private readonly persistent: boolean;
  private readonly inMemoryManifest = new Map<string, InstalledModelRecord>();

  constructor(options: ModelHubOptions = {}) {
    this.persistent = Boolean(options.dataDir || options.modelsDir);
    const baseDir = options.modelsDir ?? (options.dataDir ? join(resolve(options.dataDir), 'models') : join(process.cwd(), '.nox-data', 'models'));
    this.modelsDir = resolve(baseDir);
    this.manifestPath = join(this.modelsDir, 'models-manifest.json');
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  listCatalog(): readonly SovereignCatalogEntry[] {
    return SOVEREIGN_MODEL_CATALOG;
  }

  getCatalogEntry(catalogId: string): SovereignCatalogEntry | undefined {
    return SOVEREIGN_MODEL_CATALOG.find((e) => e.id === catalogId);
  }

  recommendCatalogId(profile: HardwareProfile): string {
    const totalVramMb = profile.gpus.reduce((sum, g) => sum + g.totalVramMb, 0);
    if (totalVramMb >= 12288 && profile.totalRamMb >= 16384) {
      return 'noxxin-phi4-14b-q4';
    }
    if (totalVramMb >= 6144 || profile.totalRamMb >= 10240) {
      return 'noxxin-core-7b-q4';
    }
    return 'noxxin-core-3b-q4';
  }

  private readManifest(): InstalledModelRecord[] {
    if (!this.persistent) {
      return Array.from(this.inMemoryManifest.values());
    }
    if (!existsSync(this.manifestPath)) {
      return [];
    }
    try {
      const raw = readFileSync(this.manifestPath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      return (parsed as InstalledModelRecord[]).filter((item) => item && typeof item.filePath === 'string' && existsSync(item.filePath));
    } catch {
      return [];
    }
  }

  private writeManifest(records: InstalledModelRecord[]): void {
    if (!this.persistent) {
      this.inMemoryManifest.clear();
      for (const r of records) this.inMemoryManifest.set(r.id, r);
      return;
    }
    mkdirSync(this.modelsDir, { recursive: true });
    const tmp = `${this.manifestPath}.tmp`;
    writeFileSync(tmp, JSON.stringify(records, null, 2), 'utf8');
    renameSync(tmp, this.manifestPath);
  }

  listInstalled(): InstalledModelRecord[] {
    return this.readManifest();
  }

  getInstalledModel(modelId: string): InstalledModelRecord | undefined {
    return this.readManifest().find((m) => m.id === modelId);
  }

  async downloadModel(catalogId: string, options: ModelDownloadOptions = {}): Promise<InstalledModelRecord> {
    const entry = this.getCatalogEntry(catalogId);
    if (!entry) {
      throw new ModelHubError('UNKNOWN_CATALOG_MODEL', `Unknown sovereign catalog model "${catalogId}".`);
    }
    if (!entry.commercialAllowed) {
      throw new ModelHubError('LICENSE_NOT_COMMERCIAL_SAFE', `Model "${catalogId}" is not licensed for commercial use.`);
    }

    assertSafeSurfaceUrl(entry.downloadUrl, { allowHttp: false });
    mkdirSync(this.modelsDir, { recursive: true });

    const targetPath = join(this.modelsDir, entry.filename);
    const tmpPath = `${targetPath}.download.tmp`;

    const response = await this.fetchImpl(entry.downloadUrl, {
      method: 'GET',
      signal: options.signal,
    });
    if (!response.ok || !response.body) {
      throw new ModelHubError('DOWNLOAD_FAILED', `Model download failed: HTTP ${response.status} ${response.statusText}`);
    }

    const totalHeader = response.headers.get('content-length');
    const totalBytes = totalHeader ? Number.parseInt(totalHeader, 10) : entry.sizeBytes;
    let downloadedBytes = 0;

    try {
      const nodeReadable = Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream);
      nodeReadable.on('data', (chunk: Buffer) => {
        downloadedBytes += chunk.byteLength;
        options.onProgress?.(downloadedBytes, Number.isFinite(totalBytes) ? totalBytes : null);
      });
      await pipeline(nodeReadable, createWriteStream(tmpPath));

      if (!isGgufMagicValid(tmpPath)) {
        throw new ModelHubError('INVALID_GGUF', `Downloaded file for "${catalogId}" does not have a valid GGUF header.`);
      }

      const sha256 = await computeSha256(tmpPath);
      const expected = options.expectedSha256 ?? entry.sha256;
      if (expected && sha256.toLowerCase() !== expected.toLowerCase()) {
        throw new ModelHubError('CHECKSUM_MISMATCH', `SHA-256 mismatch for "${catalogId}": expected ${expected}, got ${sha256}.`);
      }

      renameSync(tmpPath, targetPath);
      const sizeBytes = statSync(targetPath).size;
      const record: InstalledModelRecord = {
        id: entry.id,
        name: entry.name,
        filename: entry.filename,
        filePath: targetPath,
        sizeBytes,
        sha256,
        license: entry.license,
        role: entry.roles[0] ?? 'chat',
        source: 'hub',
        installedAt: new Date().toISOString(),
      };

      const existing = this.readManifest().filter((m) => m.id !== record.id);
      existing.push(record);
      this.writeManifest(existing);
      return record;
    } catch (err) {
      rmSync(tmpPath, { force: true });
      throw err;
    }
  }

  async importLocalModel(
    sourcePath: string,
    options: { name?: string; role?: SovereignModelRole; id?: string; copyFile?: boolean } = {},
  ): Promise<InstalledModelRecord> {
    const resolvedSource = resolve(sourcePath);
    if (!existsSync(resolvedSource) || !statSync(resolvedSource).isFile()) {
      throw new ModelHubError('MODEL_FILE_NOT_FOUND', `Model file not found: "${sourcePath}".`);
    }
    if (extname(resolvedSource).toLowerCase() !== '.gguf') {
      throw new ModelHubError('INVALID_EXTENSION', 'Only .gguf model files can be imported into the Sovereign Engine.');
    }
    if (!isGgufMagicValid(resolvedSource)) {
      throw new ModelHubError('INVALID_GGUF', `File "${basename(resolvedSource)}" is not a valid GGUF binary (missing GGUF magic header).`);
    }

    mkdirSync(this.modelsDir, { recursive: true });
    const filename = basename(resolvedSource).replace(/[^A-Za-z0-9._-]/g, '_');
    const shouldCopy = options.copyFile !== false;
    const destPath = shouldCopy ? join(this.modelsDir, filename) : resolvedSource;
    if (shouldCopy && resolve(destPath) !== resolvedSource) {
      copyFileSync(resolvedSource, destPath);
    }

    const sha256 = await computeSha256(destPath);
    const sizeBytes = statSync(destPath).size;
    const id = sanitizeId(options.id ?? basename(filename, '.gguf'));
    const record: InstalledModelRecord = {
      id,
      name: options.name?.trim() || basename(filename, '.gguf'),
      filename,
      filePath: destPath,
      sizeBytes,
      sha256,
      license: 'Custom/Local',
      role: options.role ?? 'chat',
      source: 'imported',
      installedAt: new Date().toISOString(),
    };

    const existing = this.readManifest().filter((m) => m.id !== record.id);
    existing.push(record);
    this.writeManifest(existing);
    return record;
  }

  deleteModel(modelId: string): boolean {
    const current = this.readManifest();
    const target = current.find((m) => m.id === modelId);
    if (!target) return false;

    const resolvedTarget = resolve(target.filePath);
    const resolvedModelsDir = resolve(this.modelsDir);
    if (resolvedTarget.startsWith(resolvedModelsDir) && existsSync(resolvedTarget)) {
      rmSync(resolvedTarget, { force: true });
    }
    this.writeManifest(current.filter((m) => m.id !== modelId));
    return true;
  }
}
