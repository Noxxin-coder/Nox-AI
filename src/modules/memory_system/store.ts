import { MemoryPrivacyError, type MemoryRecord, type MemoryScope, type PartitionedMemoryStore, type PrivacyAction } from './types.js';

export interface AuditLogger {
  log(entry: { readonly action: PrivacyAction; readonly userId: string; readonly recordId?: string; readonly outcome: 'success' | 'denied' }): void;
}

export interface InMemoryPartitionedMemoryStoreOptions {
  readonly maxRecords?: number;
  readonly maxScopeSize?: number;
  readonly auditLogger?: AuditLogger;
}

export class InMemoryPartitionedMemoryStore implements PartitionedMemoryStore {
  private readonly records: Map<string, MemoryRecord>;
  readonly scopes: readonly MemoryScope[];
  readonly maxRecords: number;
  readonly maxScopeSize: number;
  private readonly auditLogger: AuditLogger | undefined;

  constructor(options: InMemoryPartitionedMemoryStoreOptions = {}) {
    this.records = new Map();
    this.scopes = ['short_term', 'long_term_opt_in', 'project', 'working', 'knowledge_rag'];
    this.maxRecords = options.maxRecords ?? 10_000;
    this.maxScopeSize = options.maxScopeSize ?? 1000;
    this.auditLogger = options.auditLogger;
  }

  private key(userId: string, scope: MemoryScope, recordId: string): string {
    return `${userId}:${scope}:${recordId}`;
  }

  private logAccess(action: PrivacyAction, userId: string, recordId?: string): void {
    if (this.auditLogger) {
      this.auditLogger.log({ action, userId, recordId, outcome: 'denied' });
    }
  }

  private findRecordAcrossUsers(recordId: string, scope: MemoryScope): { userId: string; record: MemoryRecord } | null {
    for (const [k, record] of this.records.entries()) {
      const parts = k.split(':');
      if (parts.length === 3 && parts[1] === scope && parts[2] === recordId) {
        return { userId: parts[0], record };
      }
    }
    return null;
  }

  upsert(record: MemoryRecord): void {
    const key = this.key(record.userId, record.scope, record.id);
    if (this.records.size >= this.maxRecords) {
      const oldest = this.records.keys().next().value;
      if (oldest !== undefined) {
        this.records.delete(oldest);
      }
    }
    this.records.set(key, record);
  }

  listForUser(userId: string): MemoryRecord[] {
    const results: MemoryRecord[] = [];
    for (const record of this.records.values()) {
      if (record.userId === userId) {
        results.push(record);
      }
    }
    return results;
  }

  listForUserAndScope(userId: string, scope: MemoryScope): MemoryRecord[] {
    const results: MemoryRecord[] = [];
    for (const record of this.records.values()) {
      if (record.userId === userId && record.scope === scope) {
        results.push(record);
      }
    }
    return results;
  }

  get(userId: string, scope: MemoryScope, recordId: string): MemoryRecord | undefined {
    const record = this.records.get(this.key(userId, scope, recordId));
    if (record === undefined) {
      return undefined;
    }
    if (record.userId !== userId) {
      this.logAccess('view', userId, recordId);
      throw new MemoryPrivacyError(`Cross-user memory access denied: "${record.userId}" != "${userId}".`);
    }
    return record;
  }

  edit(userId: string, scope: MemoryScope, recordId: string, content: string): MemoryRecord {
    const found = this.findRecordAcrossUsers(recordId, scope);
    if (found !== null) {
      if (found.userId !== userId) {
        this.logAccess('edit', userId, recordId);
        throw new MemoryPrivacyError(`Cross-user memory edit denied: record "${recordId}" belongs to "${found.userId}".`);
      }
      // Same user - proceed
    } else {
      // Record not found at all - generic error
    }
    const key = this.key(userId, scope, recordId);
    const record = this.records.get(key);
    if (record === undefined) {
      throw new Error(`Memory record "${recordId}" not found.`);
    }
    if (record.userId !== userId) {
      this.logAccess('edit', userId, recordId);
      throw new MemoryPrivacyError(`Cross-user memory edit denied: record "${recordId}" belongs to "${record.userId}".`);
    }
    const updated: MemoryRecord = { ...record, content, updatedAt: new Date().toISOString() };
    this.records.set(key, updated);
    return updated;
  }

  delete(userId: string, scope: MemoryScope, recordId: string): boolean {
    const found = this.findRecordAcrossUsers(recordId, scope);
    if (found !== null) {
      if (found.userId !== userId) {
        this.logAccess('delete', userId, recordId);
        throw new MemoryPrivacyError(`Cross-user memory delete denied: record "${recordId}" belongs to "${found.userId}".`);
      }
    }
    const key = this.key(userId, scope, recordId);
    const record = this.records.get(key);
    if (record === undefined) {
      return false;
    }
    if (record.userId !== userId) {
      this.logAccess('delete', userId, recordId);
      throw new MemoryPrivacyError(`Cross-user memory delete denied: record "${recordId}" belongs to "${record.userId}".`);
    }
    return this.records.delete(key);
  }

  exportUserData(userId: string): MemoryRecord[] {
    const results: MemoryRecord[] = [];
    for (const record of this.records.values()) {
      if (record.userId === userId) {
        results.push(record);
      }
    }
    return results;
  }

  disableUserMemory(userId: string): boolean {
    const before = this.listForUser(userId).length;
    if (before === 0) {
      return false;
    }
    for (const record of this.listForUser(userId)) {
      this.records.delete(this.key(record.userId, record.scope, record.id));
    }
    return true;
  }
}