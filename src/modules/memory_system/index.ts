export {
  MemoryPrivacyError,
  MEMORY_DISABLED_CODE,
  type MemoryScope,
  type PrivacyAction,
  type MemoryRecord,
  type MemoryOptions,
  type PartitionedMemoryStore,
  PersistentPartitionedMemoryStore,
} from './types.js';

export { InMemoryPartitionedMemoryStore } from './store.js';

export { type RagDocument, type RagSearchResult, type HybridRagEngineOptions } from './rag/index.js';
export { type EmbeddingProviderAdapter, HybridRagEngine, OpenAiCompatibleEmbeddingAdapter } from './rag/index.js';

// ── SQLite Memory Engine (M3) ────────────────────────────────────────────────
export type {
  MemoryKind,
  MemoryProvenance,
  MemoryStatus,
  MemoryItem,
  AddMemoryOptions,
  AddMemoryResult,
  SearchOptions,
  SearchResult,
  UpdateMemoryOptions,
  KnowledgeNode,
  KnowledgeEdge,
  IndexedFolder,
  IndexedFile,
  DocumentChunk,
  IndexStats,
  ExportSnapshot,
  SqliteMemoryEngineOptions,
} from './sqlite_memory_engine.js';
export { SqliteMemoryEngine } from './sqlite_memory_engine.js';
export { SqliteDriver } from './sqlite_driver.js';
export type { SqlDriverOptions, SqlDriverMode } from './sqlite_driver.js';
export { FolderIndexer, type IndexOptions } from './folder_indexer.js';
