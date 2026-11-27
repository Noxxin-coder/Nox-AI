import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  MemoryPrivacyError,
  type MemoryRecord,
  type MemoryScope,
  type PartitionedMemoryStore,
} from './types.js';
import { createFileStorage, listJsonFiles } from '../persistence/file_storage.js';

function isValidScope(scope: unknown): scope is MemoryScope {
  const valid: readonly MemoryScope[] = [
    'short_term',
    'long_term_opt_in',
    'project',
    'working',
    'knowledge_rag',
  ];
  return typeof scope === 'string' && valid.includes(scope as MemoryScope);
}

function isValidRecord(value: unknown): value is MemoryRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === 'string' &&
    isValidScope(record.scope) &&
    typeof record.userId === 'string' &&
    typeof record.content === 'string' &&
    typeof record.createdAt === 'string'
  );
}

export interface PersistentPartitionedMemoryStoreOptions {
  readonly dataDir: string;
  readonly maxRecords?: number;
  readonly maxScopeSize?: number;
}

export class PersistentPartitionedMemoryStore implements PartitionedMemoryStore {
  readonly scopes: readonly MemoryScope[] = [
    'short_term',
    'long_term_opt_in',
    'project',
    'working',
    'knowledge_rag',
  ];
  readonly maxRecords: number;
  readonly maxScopeSize: number;

  private readonly storage: ReturnType<typeof createFileStorage>;
  private readonly recordsByUser = new Map<string, MemoryRecord[]>();
  private readonly disabledUsers = new Set<string>();
  private readonly maxRecordsValue: number;
  private readonly maxScopeSizeValue: number;

  constructor(options: PersistentPartitionedMemoryStoreOptions) {
    this.storage = createFileStorage({ dataDir: options.dataDir, subdir: 'memory' });
    this.maxRecordsValue = options.maxRecords ?? 10_000;
    this.maxScopeSizeValue = options.maxScopeSize ?? 1_000;
    this.maxRecords = this.maxRecordsValue;
    this.maxScopeSize = this.maxScopeSizeValue;
    this.hydrate();
  }

  private userFilePath(userId: string): string {
    const hash = createHash('sha256').update(userId).digest('hex');
    return join(this.storage.subdir, `${hash}.json`);
  }

  private disabledFilePath(): string {
    return join(this.storage.subdir, 'disabled.json');
  }

  private hydrate(): void {
    this.recordsByUser.clear();
    this.disabledUsers.clear();

    try {
      const disabled = this.storage.safeReadJson(this.disabledFilePath(), [] as string[]);
      if (Array.isArray(disabled)) {
        for (const userId of disabled) {
          if (typeof userId === 'string') {
            this.disabledUsers.add(userId);
          }
        }
      }
    } catch {
      // Ignore corrupt disabled file; continue with empty set.
    }

    try {
      const files = listJsonFiles(this.storage.subdir);
      for (const filePath of files) {
        try {
          const data = this.storage.safeReadJson<MemoryRecord[]>(filePath, []);
          if (!Array.isArray(data)) continue;
          const records = data.filter(isValidRecord);
          for (const record of records) {
            this.recordsByUser.set(record.userId, [
              ...(this.recordsByUser.get(record.userId) ?? []),
              record,
            ]);
          }
        } catch {
          // Ignore corrupt per-user file; skip it.
        }
      }
    } catch {
      // If the directory listing fails, start empty.
    }
  }

  private flush(): void {
    const allUsers = new Set<string>([...this.recordsByUser.keys(), ...this.disabledUsers]);
    for (const userId of allUsers) {
      const records = this.recordsByUser.get(userId) ?? [];
      const path = this.userFilePath(userId);
      this.storage.atomicWrite(path, JSON.stringify(records));
    }
    this.storage.atomicWrite(
      this.disabledFilePath(),
      JSON.stringify([...this.disabledUsers]),
    );
  }

  upsert(record: MemoryRecord): void {
    if (!isValidRecord(record)) {
      throw new Error('Invalid memory record: missing required fields or invalid scope.');
    }
    if (this.disabledUsers.has(record.userId)) {
      throw new MemoryPrivacyError('Memory is disabled for this user.');
    }
    const existing = this.recordsByUser.get(record.userId) ?? [];
    const filtered = existing.filter(r => r.id !== record.id);
    filtered.push(record);
    this.enforceLimits(filtered);
    this.recordsByUser.set(record.userId, filtered);
    this.flush();
  }

  private enforceLimits(records: MemoryRecord[]): void {
    if (records.length > this.maxRecordsValue) {
      records.length = this.maxRecordsValue;
    }
    for (const scope of this.scopes) {
      const scopeRecords = records.filter(r => r.scope === scope);
      if (scopeRecords.length > this.maxScopeSizeValue) {
        records.length = records.length - (scopeRecords.length - this.maxScopeSizeValue);
      }
    }
  }

  listForUser(userId: string): MemoryRecord[] {
    if (this.disabledUsers.has(userId)) {
      return [];
    }
    return [...(this.recordsByUser.get(userId) ?? [])];
  }

  listForUserAndScope(userId: string, scope: MemoryScope): MemoryRecord[] {
    if (this.disabledUsers.has(userId)) {
      return [];
    }
    return [...(this.recordsByUser.get(userId) ?? [])].filter(r => r.scope === scope);
  }

  get(userId: string, scope: MemoryScope, recordId: string): MemoryRecord | undefined {
    if (this.disabledUsers.has(userId)) {
      return undefined;
    }
    const record = this.findRecord(recordId);
    if (!record || record.userId !== userId) {
      return undefined;
    }
    if (record.scope !== scope) {
      return undefined;
    }
    return record;
  }

  edit(userId: string, scope: MemoryScope, recordId: string, content: string): MemoryRecord {
    const record = this.findRecord(recordId);
    if (!record) {
      throw new Error(`Memory record "${recordId}" not found.`);
    }
    if (record.userId !== userId) {
      throw new MemoryPrivacyError(`Cross-user memory edit denied: record "${recordId}" belongs to "${record.userId}".`);
    }
    if (record.scope !== scope) {
      throw new Error(`Memory record "${recordId}" not found.`);
    }
    const updated: MemoryRecord = { ...record, content, updatedAt: new Date().toISOString() };
    const existing = this.recordsByUser.get(record.userId) ?? [];
    const index = existing.findIndex(r => r.id === recordId);
    if (index === -1) {
      throw new Error(`Memory record "${recordId}" not found.`);
    }
    existing[index] = updated;
    this.recordsByUser.set(record.userId, existing);
    this.flush();
    return updated;
  }

  delete(userId: string, scope: MemoryScope, recordId: string): boolean {
    const record = this.findRecord(recordId);
    if (!record) {
      return false;
    }
    if (record.userId !== userId) {
      throw new MemoryPrivacyError(`Cross-user memory delete denied: record "${recordId}" belongs to "${record.userId}".`);
    }
    if (record.scope !== scope) {
      return false;
    }
    const existing = this.recordsByUser.get(record.userId) ?? [];
    const index = existing.findIndex(r => r.id === recordId);
    if (index === -1) {
      return false;
    }
    existing.splice(index, 1);
    this.recordsByUser.set(record.userId, existing);
    this.flush();
    return true;
  }

  exportUserData(userId: string): MemoryRecord[] {
    return this.listForUser(userId);
  }

  disableUserMemory(userId: string): boolean {
    if (this.disabledUsers.has(userId)) {
      return false;
    }
    this.disabledUsers.add(userId);
    this.flush();
    return true;
  }

  private findRecord(recordId: string): MemoryRecord | undefined {
    for (const records of this.recordsByUser.values()) {
      const found = records.find(r => r.id === recordId);
      if (found) return found;
    }
    return undefined;
  }
}