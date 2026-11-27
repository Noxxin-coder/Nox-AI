export type MemoryScope =
  | 'short_term'
  | 'long_term_opt_in'
  | 'project'
  | 'working'
  | 'knowledge_rag';

export type PrivacyAction = 'view' | 'edit' | 'delete' | 'export' | 'disable_memory';

export interface MemoryRecord {
  readonly id: string;
  readonly scope: MemoryScope;
  readonly userId: string;
  readonly content: string;
  readonly createdAt: string;
  readonly updatedAt?: string;
}

export interface MemoryOptions {
  readonly maxRecords?: number;
  readonly maxScopeSize?: number;
}

export class MemoryPrivacyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MemoryPrivacyError';
  }
}

export const MEMORY_DISABLED_CODE = 'memory_disabled';

export interface PartitionedMemoryStore {
  readonly scopes: readonly MemoryScope[];
  readonly maxRecords: number;
  readonly maxScopeSize: number;

  upsert(record: MemoryRecord): void;
  listForUser(userId: string): MemoryRecord[];
  listForUserAndScope(userId: string, scope: MemoryScope): MemoryRecord[];
  get(userId: string, scope: MemoryScope, recordId: string): MemoryRecord | undefined;
  edit(userId: string, scope: MemoryScope, recordId: string, content: string): MemoryRecord;
  delete(userId: string, scope: MemoryScope, recordId: string): boolean;
  exportUserData(userId: string): MemoryRecord[];
  disableUserMemory(userId: string): boolean;
}

export { PersistentPartitionedMemoryStore } from './persistent_store.js';