import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, statSync, writeFileSync, mkdirSync, existsSync, readdirSync, unlinkSync } from 'node:fs';
import { resolve, join, dirname, basename } from 'node:path';
import { createFileStorage } from '../persistence/file_storage.js';
import { StudioAssetError, StudioAccessError } from './errors.js';
import type { AuditLogger } from '../security_guard/index.js';

const MIME_EXTENSIONS: ReadonlyMap<string, string> = new Map([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/webp', '.webp'],
  ['audio/mpeg', '.mp3'],
  ['audio/wav', '.wav'],
  ['audio/ogg', '.ogg'],
  ['video/mp4', '.mp4'],
  ['text/markdown', '.md'],
  ['text/csv', '.csv'],
  ['text/html', '.html'],
  ['text/plain', '.txt'],
  ['application/json', '.json'],
  ['model/gltf-binary', '.glb'],
]);

const BINARY_MIME_TYPES = new Set([
  'image/png', 'image/jpeg', 'image/webp',
  'audio/mpeg', 'audio/wav', 'audio/ogg',
  'video/mp4',
]);

const DOCUMENT_MIME_TYPES = new Set([
  'text/markdown', 'text/csv', 'text/html', 'text/plain', 'application/json',
]);

export interface StudioAsset {
  readonly id: string;
  readonly userId: string;
  readonly mimeType: string;
  readonly size: number;
  readonly filePath: string;
  readonly createdAt: string;
}

export interface StudioAssetMetadata {
  readonly id: string;
  readonly userId: string;
  readonly mimeType: string;
  readonly size: number;
  readonly createdAt: string;
}

export interface StudioAssetStore {
  saveAsset(userId: string, mimeType: string, content: Uint8Array | string): Promise<StudioAsset>;
  getAsset(userId: string, assetId: string): Promise<{ asset: StudioAsset; data: Uint8Array }>;
  deleteAsset(userId: string, assetId: string): Promise<boolean>;
  listAssets(userId: string): Promise<StudioAssetMetadata[]>;
}

const DEFAULT_BINARY_CAP = 25 * 1024 * 1024;
const DEFAULT_DOCUMENT_CAP = 5 * 1024 * 1024;

function userIdHash(userId: string): string {
  return createHash('sha256').update(userId).digest('hex');
}

function validateUserId(userId: string): void {
  if (!userId || userId.includes('..') || userId.includes('/') || userId.includes('\\')) {
    throw new StudioAssetError('path_traversal', 'Invalid userId: contains path traversal characters.');
  }
}

function validateAssetId(assetId: string): void {
  if (!assetId || assetId.includes('..') || assetId.includes('/') || assetId.includes('\\')) {
    throw new StudioAssetError('path_traversal', 'Invalid assetId: contains path traversal characters.');
  }
}

function toUint8Array(content: Uint8Array | string): Uint8Array {
  return typeof content === 'string' ? new TextEncoder().encode(content) : new Uint8Array(content);
}

export class LocalStudioAssetStore implements StudioAssetStore {
  private readonly storage: ReturnType<typeof createFileStorage>;
  private readonly binaryCap: number;
  private readonly documentCap: number;
  private readonly auditLogger: AuditLogger | undefined;

  constructor(options: {
    readonly dataDir: string;
    readonly auditLogger?: AuditLogger;
    readonly binaryCap?: number;
    readonly documentCap?: number;
  }) {
    this.storage = createFileStorage({ dataDir: options.dataDir, subdir: 'studio_assets' });
    this.binaryCap = options.binaryCap ?? DEFAULT_BINARY_CAP;
    this.documentCap = options.documentCap ?? DEFAULT_DOCUMENT_CAP;
    this.auditLogger = options.auditLogger;
  }

  private userDir(userId: string): string {
    validateUserId(userId);
    const hash = userIdHash(userId);
    return join(this.storage.subdir, hash);
  }

  private assetPath(userId: string, assetId: string): string {
    validateAssetId(assetId);
    const userDir = this.userDir(userId);
    return join(userDir, assetId);
  }

  private resolveAssetFilePath(userId: string, assetId: string): string | undefined {
    validateUserId(userId);
    validateAssetId(assetId);
    const userDir = this.userDir(userId);
    if (!existsSync(userDir)) {
      return undefined;
    }
    const files = readdirSync(userDir);
    const match = files.find((file) => file.startsWith(assetId + '.'));
    return match ? join(userDir, match) : undefined;
  }

  private assertCap(mimeType: string, size: number): void {
    if (mimeType === 'video/mp4' || mimeType === 'model/gltf-binary') {
      const cap50 = 50 * 1024 * 1024;
      if (size > cap50) {
        throw new StudioAssetError('oversized', `Binary asset exceeds ${cap50} byte cap.`);
      }
    } else if (BINARY_MIME_TYPES.has(mimeType)) {
      if (size > this.binaryCap) {
        throw new StudioAssetError('oversized', `Binary asset exceeds ${this.binaryCap} byte cap.`);
      }
    } else if (DOCUMENT_MIME_TYPES.has(mimeType)) {
      if (size > this.documentCap) {
        throw new StudioAssetError('oversized', `Document asset exceeds ${this.documentCap} byte cap.`);
      }
    }
  }

  async saveAsset(userId: string, mimeType: string, content: Uint8Array | string): Promise<StudioAsset> {
    const extension = MIME_EXTENSIONS.get(mimeType);
    if (!extension) {
      throw new StudioAssetError('invalid_mime', `Unsupported MIME type: "${mimeType}".`);
    }
    const bytes = toUint8Array(content);
    this.assertCap(mimeType, bytes.byteLength);

    const userDir = this.userDir(userId);
    const assetId = randomUUID();
    const filePath = join(userDir, `${assetId}${extension}`);
    this.storage.ensureDirectory(userDir);

    try {
      writeFileSync(filePath, Buffer.from(bytes), { mode: 0o600 });
      const stat = statSync(filePath);
      return {
        id: assetId,
        userId,
        mimeType,
        size: stat.size,
        filePath,
        createdAt: new Date().toISOString(),
      };
    } catch (error) {
      throw new StudioAssetError('write_failed', `Failed to write asset: ${error instanceof Error ? error.message : 'unknown'}`);
    }
  }

  async getAsset(userId: string, assetId: string): Promise<{ asset: StudioAsset; data: Uint8Array }> {
    try {
      const filePath = this.resolveAssetFilePath(userId, assetId);
      if (!filePath || !existsSync(filePath)) {
        // Check if asset exists under another user (to log denied access)
        const asset = this.findAssetOwner(assetId);
        if (asset) {
          await this.auditLogger?.log({
            actor: userId,
            action: 'studio_asset.read',
            target: assetId,
            outcome: 'denied',
            metadata: { ownerId: asset.userId },
          });
          throw new StudioAccessError('read', 'asset', userId, assetId, asset.userId);
        }
        throw new StudioAssetError('not_found', `Asset "${assetId}" not found.`);
      }
      const stat = statSync(filePath);
      const content = readFileSync(filePath);
      return {
        asset: {
          id: assetId,
          userId,
          mimeType: this.mimeTypeFromExtension(filePath),
          size: stat.size,
          filePath,
          createdAt: new Date().toISOString(),
        },
        data: new Uint8Array(content),
      };
    } catch (error) {
      if (error instanceof StudioAccessError || error instanceof StudioAssetError) {
        throw error;
      }
      throw new StudioAssetError('read_failed', `Failed to read asset: ${error instanceof Error ? error.message : 'unknown'}`);
    }
  }

  async deleteAsset(userId: string, assetId: string): Promise<boolean> {
    try {
      const filePath = this.resolveAssetFilePath(userId, assetId);
      if (!filePath || !existsSync(filePath)) {
        const asset = this.findAssetOwner(assetId);
        if (asset) {
          await this.auditLogger?.log({
            actor: userId,
            action: 'studio_asset.delete',
            target: assetId,
            outcome: 'denied',
            metadata: { ownerId: asset.userId },
          });
          throw new StudioAccessError('delete', 'asset', userId, assetId, asset.userId);
        }
        return false;
      }
      unlinkSync(filePath);
      await this.auditLogger?.log({
        actor: userId,
        action: 'studio_asset.delete',
        target: assetId,
        outcome: 'success',
      });
      return true;
    } catch (error) {
      if (error instanceof StudioAccessError) {
        throw error;
      }
      throw new StudioAssetError('delete_failed', `Failed to delete asset: ${error instanceof Error ? error.message : 'unknown'}`);
    }
  }

  async listAssets(userId: string): Promise<StudioAssetMetadata[]> {
    const userDir = this.userDir(userId);
    if (!existsSync(userDir)) {
      return [];
    }
    const results: StudioAssetMetadata[] = [];
    for (const file of readdirSync(userDir)) {
      const filePath = join(userDir, file);
      try {
        const stat = statSync(filePath);
        if (stat.isFile()) {
          results.push({
            id: basename(file, this.extensionFromFilename(file)),
            userId,
            mimeType: this.mimeTypeFromExtension(file),
            size: stat.size,
            createdAt: stat.mtime.toISOString(),
          });
        }
      } catch {
        continue;
      }
    }
    return results.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private findAssetOwner(assetId: string): { userId: string; filePath: string } | undefined {
    validateAssetId(assetId);
    try {
      const userDirs = readdirSync(this.storage.subdir);
      for (const dirName of userDirs) {
        const dirPath = join(this.storage.subdir, dirName);
        try {
          const files = readdirSync(dirPath);
          for (const file of files) {
            if (file.startsWith(assetId + '.')) {
              return { userId: dirName, filePath: join(dirPath, file) };
            }
          }
        } catch {
          continue;
        }
      }
    } catch {
      // storage subdir may not exist yet
    }
    return undefined;
  }

  private mimeTypeFromExtension(filename: string): string {
    for (const [mime, ext] of MIME_EXTENSIONS) {
      if (filename.endsWith(ext)) {
        return mime;
      }
    }
    return 'application/octet-stream';
  }

  private extensionFromFilename(filename: string): string {
    const lastDot = filename.lastIndexOf('.');
    return lastDot >= 0 ? filename.slice(lastDot) : '';
  }
}

export class InMemoryStudioAssetStore implements StudioAssetStore {
  private readonly assets = new Map<string, { asset: StudioAsset; data: Uint8Array }>();
  private readonly byUser = new Map<string, string[]>();

  private validateUserId(userId: string): void {
    if (!userId || userId.includes('..') || userId.includes('/') || userId.includes('\\')) {
      throw new StudioAssetError('path_traversal', 'Invalid userId: contains path traversal characters.');
    }
  }

  private validateAssetId(assetId: string): void {
    if (!assetId || assetId.includes('..') || assetId.includes('/') || assetId.includes('\\')) {
      throw new StudioAssetError('path_traversal', 'Invalid assetId: contains path traversal characters.');
    }
  }

  async saveAsset(userId: string, mimeType: string, content: Uint8Array | string): Promise<StudioAsset> {
    validateUserId(userId);
    const extension = MIME_EXTENSIONS.get(mimeType);
    if (!extension) {
      throw new StudioAssetError('invalid_mime', `Unsupported MIME type: "${mimeType}".`);
    }
    const bytes = toUint8Array(content);
    if ((mimeType === 'video/mp4' || mimeType === 'model/gltf-binary') && bytes.byteLength > 50 * 1024 * 1024) {
      throw new StudioAssetError('oversized', `Binary asset exceeds ${50 * 1024 * 1024} byte cap.`);
    }
    if (BINARY_MIME_TYPES.has(mimeType) && bytes.byteLength > DEFAULT_BINARY_CAP) {
      throw new StudioAssetError('oversized', `Binary asset exceeds ${DEFAULT_BINARY_CAP} byte cap.`);
    }
    if (DOCUMENT_MIME_TYPES.has(mimeType) && bytes.byteLength > DEFAULT_DOCUMENT_CAP) {
      throw new StudioAssetError('oversized', `Document asset exceeds ${DEFAULT_DOCUMENT_CAP} byte cap.`);
    }

    const assetId = randomUUID();
    const asset: StudioAsset = {
      id: assetId,
      userId,
      mimeType,
      size: bytes.byteLength,
      filePath: `memory://${userId}/${assetId}${extension}`,
      createdAt: new Date().toISOString(),
    };
    this.assets.set(assetId, { asset, data: bytes });
    const userAssets = this.byUser.get(userId) ?? [];
    userAssets.push(assetId);
    this.byUser.set(userId, userAssets);
    return asset;
  }

  async getAsset(userId: string, assetId: string): Promise<{ asset: StudioAsset; data: Uint8Array }> {
    this.validateUserId(userId);
    this.validateAssetId(assetId);
    const entry = this.assets.get(assetId);
    if (!entry) {
      throw new StudioAssetError('not_found', `Asset "${assetId}" not found.`);
    }
    if (entry.asset.userId !== userId) {
      throw new StudioAccessError('read', 'asset', userId, assetId, entry.asset.userId);
    }
    return { asset: entry.asset, data: entry.data };
  }

  async deleteAsset(userId: string, assetId: string): Promise<boolean> {
    this.validateUserId(userId);
    this.validateAssetId(assetId);
    const entry = this.assets.get(assetId);
    if (!entry) {
      return false;
    }
    if (entry.asset.userId !== userId) {
      throw new StudioAccessError('delete', 'asset', userId, assetId, entry.asset.userId);
    }
    this.assets.delete(assetId);
    const userAssets = this.byUser.get(userId) ?? [];
    this.byUser.set(userId, userAssets.filter(id => id !== assetId));
    return true;
  }

  async listAssets(userId: string): Promise<StudioAssetMetadata[]> {
    const assetIds = this.byUser.get(userId) ?? [];
    const result: StudioAssetMetadata[] = [];
    for (const id of assetIds) {
      const entry = this.assets.get(id);
      if (entry) {
        result.push({
          id: entry.asset.id,
          userId: entry.asset.userId,
          mimeType: entry.asset.mimeType,
          size: entry.asset.size,
          createdAt: entry.asset.createdAt,
        });
      }
    }
    return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}