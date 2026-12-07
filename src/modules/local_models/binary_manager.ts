import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import {
  chmodSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { SecurityError } from '../security_guard/errors.js';
import { assertSafeSurfaceUrl } from '../security_guard/url_validator.js';

export type BinaryKind = 'llama-server' | 'whisper-cli' | 'piper' | 'sd-server' | 'blender';

export interface BinaryCatalogEntry {
  readonly kind: BinaryKind;
  readonly displayName: string;
  readonly license: string;
  readonly homepage: string;
  readonly envVar: string;
  readonly executableNames: Record<'win32' | 'linux' | 'darwin', string>;
  readonly downloadUrls: Partial<Record<'win32' | 'linux' | 'darwin', string>>;
  readonly description: string;
}

export interface BinaryStatus {
  readonly kind: BinaryKind;
  readonly displayName: string;
  readonly found: boolean;
  readonly path: string | null;
  readonly source: 'env' | 'managed' | 'path' | 'missing';
  readonly license: string;
  readonly homepage: string;
  readonly downloadAvailable: boolean;
}

export interface BinaryDownloadOptions {
  readonly platform?: 'win32' | 'linux' | 'darwin';
  readonly expectedSha256?: string;
  readonly signal?: AbortSignal;
  readonly onProgress?: (downloadedBytes: number, totalBytes: number | null) => void;
  readonly overrideUrl?: string;
}

export interface BinaryDownloadResult {
  readonly kind: BinaryKind;
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface BinaryManagerOptions {
  readonly dataDir?: string;
  readonly binDir?: string;
  readonly platform?: 'win32' | 'linux' | 'darwin';
  readonly fetchImpl?: typeof fetch;
  readonly pathLookup?: (executableName: string) => Promise<string | null>;
  readonly extractArchive?: (archivePath: string, destDir: string, kind: BinaryKind) => Promise<string>;
}

export class BinaryNotFoundError extends Error {
  readonly code = 'BINARY_NOT_FOUND';
  constructor(public readonly kind: BinaryKind, message: string) {
    super(message);
    this.name = 'BinaryNotFoundError';
  }
}

export class BinaryChecksumError extends Error {
  readonly code = 'CHECKSUM_MISMATCH';
  constructor(public readonly kind: BinaryKind, expected: string, actual: string) {
    super(`SHA-256 checksum mismatch for "${kind}": expected ${expected}, got ${actual}.`);
    this.name = 'BinaryChecksumError';
  }
}

export const BINARY_CATALOG: Record<BinaryKind, BinaryCatalogEntry> = {
  'llama-server': {
    kind: 'llama-server',
    displayName: 'NOXXIN Native Engine (llama.cpp)',
    license: 'MIT',
    homepage: 'https://github.com/ggml-org/llama.cpp',
    envVar: 'NOX_LLAMA_SERVER_BIN',
    executableNames: {
      win32: 'llama-server.exe',
      linux: 'llama-server',
      darwin: 'llama-server',
    },
    downloadUrls: {
      win32: 'https://github.com/ggml-org/llama.cpp/releases/latest/download/llama-b4900-bin-win-cpu-x64.zip',
      linux: 'https://github.com/ggml-org/llama.cpp/releases/latest/download/llama-b4900-bin-ubuntu-x64.zip',
      darwin: 'https://github.com/ggml-org/llama.cpp/releases/latest/download/llama-b4900-bin-macos-arm64.zip',
    },
    description: 'Local GGUF inference & embeddings HTTP server (OpenAI-compatible loopback).',
  },
  'whisper-cli': {
    kind: 'whisper-cli',
    displayName: 'Whisper.cpp ASR',
    license: 'MIT',
    homepage: 'https://github.com/ggml-org/whisper.cpp',
    envVar: 'NOX_WHISPER_BIN',
    executableNames: {
      win32: 'whisper-cli.exe',
      linux: 'whisper-cli',
      darwin: 'whisper-cli',
    },
    downloadUrls: {
      win32: 'https://github.com/ggml-org/whisper.cpp/releases/latest/download/whisper-bin-x64.zip',
    },
    description: 'Offline speech-to-text transcription binary.',
  },
  piper: {
    kind: 'piper',
    displayName: 'Piper Neural TTS',
    license: 'MIT',
    homepage: 'https://github.com/rhasspy/piper',
    envVar: 'NOX_PIPER_BIN',
    executableNames: {
      win32: 'piper.exe',
      linux: 'piper',
      darwin: 'piper',
    },
    downloadUrls: {
      win32: 'https://github.com/rhasspy/piper/releases/latest/download/piper_windows_amd64.zip',
      linux: 'https://github.com/rhasspy/piper/releases/latest/download/piper_linux_x86_64.tar.gz',
      darwin: 'https://github.com/rhasspy/piper/releases/latest/download/piper_macos_aarch64.tar.gz',
    },
    description: 'Fast local neural text-to-speech engine.',
  },
  'sd-server': {
    kind: 'sd-server',
    displayName: 'Stable-Diffusion.cpp Server',
    license: 'MIT',
    homepage: 'https://github.com/leejet/stable-diffusion.cpp',
    envVar: 'NOX_SD_SERVER_BIN',
    executableNames: {
      win32: 'sd-server.exe',
      linux: 'sd-server',
      darwin: 'sd-server',
    },
    downloadUrls: {
      win32: 'https://github.com/leejet/stable-diffusion.cpp/releases/latest/download/sd-master-win-avx2-x64.zip',
    },
    description: 'Local C++ Stable Diffusion image & video frame generator.',
  },
  blender: {
    kind: 'blender',
    displayName: 'Blender 3D Bridge',
    license: 'GPL-3.0',
    homepage: 'https://www.blender.org/download/',
    envVar: 'NOX_BLENDER_BIN',
    executableNames: {
      win32: 'blender.exe',
      linux: 'blender',
      darwin: 'blender',
    },
    downloadUrls: {},
    description: 'Local headless Blender executable for 3D scene/GLB generation.',
  },
};

function normalizePlatform(raw?: string): 'win32' | 'linux' | 'darwin' {
  if (raw === 'win32' || raw === 'darwin' || raw === 'linux') return raw;
  return process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux';
}

export async function verifyFileSha256(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolvePromise, reject) => {
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolvePromise());
    stream.on('error', reject);
  });
  return hash.digest('hex');
}

function defaultPathLookup(executableName: string, platform: 'win32' | 'linux' | 'darwin'): Promise<string | null> {
  const cmd = platform === 'win32' ? 'where.exe' : 'which';
  return new Promise((resolvePromise) => {
    const child = execFile(cmd, [executableName], { timeout: 2500 }, (err, stdout) => {
      if (err || !stdout) {
        resolvePromise(null);
        return;
      }
      const firstLine = stdout.split(/\r?\n/).map((s) => s.trim()).find((s) => s.length > 0);
      if (firstLine && existsSync(firstLine)) {
        resolvePromise(firstLine);
      } else {
        resolvePromise(null);
      }
    });
    child.unref?.();
  });
}

function defaultExtractArchive(
  archivePath: string,
  destDir: string,
  kind: BinaryKind,
  platform: 'win32' | 'linux' | 'darwin',
): Promise<string> {
  mkdirSync(destDir, { recursive: true });
  const exeName = BINARY_CATALOG[kind].executableNames[platform];
  const lower = archivePath.toLowerCase();

  // Direct binary download (already executable or raw binary)
  if (!lower.endsWith('.zip') && !lower.endsWith('.tar.gz') && !lower.endsWith('.tgz')) {
    const targetPath = join(destDir, exeName);
    renameSync(archivePath, targetPath);
    if (platform !== 'win32') chmodSync(targetPath, 0o755);
    return Promise.resolve(targetPath);
  }

  return new Promise((resolvePromise, reject) => {
    if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
      const child = execFile('tar', ['-xzf', archivePath, '-C', destDir], { timeout: 120_000 }, (err) => {
        if (err) {
          reject(new Error(`Failed to extract archive: ${err.message}`));
          return;
        }
        const candidate = findExecutableRecursive(destDir, exeName);
        if (!candidate) {
          reject(new BinaryNotFoundError(kind, `Extracted archive did not contain "${exeName}".`));
          return;
        }
        if (platform !== 'win32') chmodSync(candidate, 0o755);
        resolvePromise(candidate);
      });
      child.unref?.();
      return;
    }

    // ZIP extraction: tar on Windows 10+/macOS/Linux (bsdtar handles .zip natively without shell)
    const child = execFile('tar', ['-xf', archivePath, '-C', destDir], { timeout: 120_000 }, (err) => {
      if (err) {
        reject(new Error(`Failed to extract zip archive: ${err.message}`));
        return;
      }
      const candidate = findExecutableRecursive(destDir, exeName);
      if (!candidate) {
        reject(new BinaryNotFoundError(kind, `Extracted archive did not contain "${exeName}".`));
        return;
      }
      if (platform !== 'win32') chmodSync(candidate, 0o755);
      resolvePromise(candidate);
    });
    child.unref?.();
  });
}

function findExecutableRecursive(dir: string, targetName: string): string | null {
  if (!existsSync(dir)) return null;
  const { readdirSync } = require('node:fs') as typeof import('node:fs');
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = findExecutableRecursive(full, targetName);
      if (nested) return nested;
    } else if (entry.isFile() && entry.name.toLowerCase() === targetName.toLowerCase()) {
      return full;
    }
  }
  return null;
}

export class BinaryManager {
  readonly binDir: string;
  readonly platform: 'win32' | 'linux' | 'darwin';
  private readonly fetchImpl: typeof fetch;
  private readonly pathLookupFn: (executableName: string) => Promise<string | null>;
  private readonly extractArchiveFn: (archivePath: string, destDir: string, kind: BinaryKind) => Promise<string>;

  constructor(options: BinaryManagerOptions = {}) {
    this.platform = normalizePlatform(options.platform);
    const baseDir = options.binDir ?? (options.dataDir ? join(resolve(options.dataDir), 'binaries') : join(process.cwd(), '.nox-data', 'binaries'));
    this.binDir = resolve(baseDir);
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.pathLookupFn = options.pathLookup ?? ((name) => defaultPathLookup(name, this.platform));
    this.extractArchiveFn = options.extractArchive ?? ((archive, dest, kind) => defaultExtractArchive(archive, dest, kind, this.platform));
  }

  async resolveBinaryPath(kind: BinaryKind): Promise<{
    readonly found: boolean;
    readonly path: string | null;
    readonly source: 'env' | 'managed' | 'path' | 'missing';
  }> {
    const entry = BINARY_CATALOG[kind];
    const envOverride = process.env[entry.envVar]?.trim();
    if (envOverride && existsSync(envOverride)) {
      return { found: true, path: resolve(envOverride), source: 'env' };
    }

    const exeName = entry.executableNames[this.platform];
    const directManaged = join(this.binDir, kind, exeName);
    if (existsSync(directManaged) && statSync(directManaged).isFile()) {
      return { found: true, path: directManaged, source: 'managed' };
    }
    const nestedManaged = findExecutableRecursive(join(this.binDir, kind), exeName);
    if (nestedManaged) {
      return { found: true, path: nestedManaged, source: 'managed' };
    }

    const onPath = await this.pathLookupFn(exeName);
    if (onPath) {
      return { found: true, path: onPath, source: 'path' };
    }

    return { found: false, path: null, source: 'missing' };
  }

  async getStatus(): Promise<Record<BinaryKind, BinaryStatus>> {
    const kinds = Object.keys(BINARY_CATALOG) as BinaryKind[];
    const entries = await Promise.all(
      kinds.map(async (kind) => {
        const meta = BINARY_CATALOG[kind];
        const resolved = await this.resolveBinaryPath(kind);
        const status: BinaryStatus = {
          kind,
          displayName: meta.displayName,
          found: resolved.found,
          path: resolved.path,
          source: resolved.source,
          license: meta.license,
          homepage: meta.homepage,
          downloadAvailable: Boolean(meta.downloadUrls[this.platform]),
        };
        return [kind, status] as const;
      }),
    );
    return Object.fromEntries(entries) as Record<BinaryKind, BinaryStatus>;
  }

  async downloadBinary(kind: BinaryKind, options: BinaryDownloadOptions = {}): Promise<BinaryDownloadResult> {
    const plat = normalizePlatform(options.platform ?? this.platform);
    const entry = BINARY_CATALOG[kind];
    const url = options.overrideUrl ?? entry.downloadUrls[plat];
    if (!url) {
      throw new BinaryNotFoundError(
        kind,
        `No automated download URL is configured for "${kind}" on platform "${plat}". Install manually from ${entry.homepage} or set ${entry.envVar}.`,
      );
    }

    // Enforce HTTPS + non-private SSRF guard
    assertSafeSurfaceUrl(url, { allowHttp: false });

    const targetSubdir = join(this.binDir, kind);
    mkdirSync(targetSubdir, { recursive: true });
    const urlPathName = basename(new URL(url).pathname) || `${kind}.bin`;
    const safeArchiveName = urlPathName.replace(/[^A-Za-z0-9._-]/g, '_');
    const tmpArchivePath = join(targetSubdir, `${safeArchiveName}.download.tmp`);

    const response = await this.fetchImpl(url, {
      method: 'GET',
      signal: options.signal,
    });
    if (!response.ok || !response.body) {
      throw new Error(`Failed to download ${kind}: HTTP ${response.status} ${response.statusText}`);
    }

    const totalHeader = response.headers.get('content-length');
    const totalBytes = totalHeader ? Number.parseInt(totalHeader, 10) : null;
    let downloadedBytes = 0;

    try {
      const nodeReadable = Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream);
      nodeReadable.on('data', (chunk: Buffer) => {
        downloadedBytes += chunk.byteLength;
        options.onProgress?.(downloadedBytes, Number.isFinite(totalBytes) ? totalBytes : null);
      });
      await pipeline(nodeReadable, createWriteStream(tmpArchivePath));

      const sha256 = await verifyFileSha256(tmpArchivePath);
      if (options.expectedSha256 && sha256.toLowerCase() !== options.expectedSha256.toLowerCase()) {
        throw new BinaryChecksumError(kind, options.expectedSha256, sha256);
      }

      const exePath = await this.extractArchiveFn(tmpArchivePath, targetSubdir, kind);
      if (!exePath.startsWith(targetSubdir)) {
        throw new SecurityError(`Extracted binary escaped target directory: ${exePath}`);
      }
      if (existsSync(tmpArchivePath)) {
        rmSync(tmpArchivePath, { force: true });
      }
      return { kind, path: exePath, sha256, bytes: downloadedBytes };
    } catch (err) {
      rmSync(tmpArchivePath, { force: true });
      throw err;
    }
  }
}
