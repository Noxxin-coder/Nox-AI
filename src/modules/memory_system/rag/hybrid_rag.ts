import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createFileStorage } from '../../persistence/file_storage.js';
import { MemoryPrivacyError } from '../types.js';
import { UntrustedContentSanitizer, defaultSanitizer } from '../../security_guard/sanitizer.js';
import { chunkText, type Chunk } from './chunker.js';
import { BM25Index, type BM25Options } from './bm25.js';
import { cosineSimilarity, type EmbeddingProviderAdapter } from './embeddings.js';
import { AuditLogger } from '../../security_guard/index.js';

type FileStorage = ReturnType<typeof createFileStorage>;

export interface RagDocument {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly chunks: ReadonlyArray<Chunk>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RagSearchResult {
  readonly documentId: string;
  readonly title: string;
  readonly chunkIndex: number;
  readonly startLine: number;
  readonly endLine: number;
  readonly heading: string;
  readonly score: number;
  readonly safeContext: string;
}

export interface HybridRagEngineOptions {
  readonly dataDir?: string;
  readonly embeddingProvider?: EmbeddingProviderAdapter | null;
  readonly sanitizer?: UntrustedContentSanitizer;
  readonly bm25Options?: BM25Options;
  readonly auditLogger?: AuditLogger;
}

interface StoredDocument {
  id: string;
  title: string;
  content: string;
  chunks: Chunk[];
  createdAt: string;
  updatedAt: string;
}

function generateDocumentId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function userFilePath(storage: FileStorage, userId: string): string {
  const hash = createHash('sha256').update(userId).digest('hex');
  return join(storage.subdir, `${hash}.json`);
}

function atomicWriteJson(storage: FileStorage, path: string, data: unknown): void {
  storage.atomicWrite(path, JSON.stringify(data));
}

function safeReadJson<T>(storage: FileStorage, path: string, fallback: T): T {
  return storage.safeReadJson(path, fallback);
}

function buildRrfScores(
  bm25Scores: Map<number, number>,
  vectorScores: Map<number, number> | undefined,
): Map<number, number> {
  const fused = new Map<number, number>();

  const bm25Ranked = Array.from(bm25Scores.entries()).sort((a, b) => b[1] - a[1]).map(([i]) => i);
  const bm25RankMap = new Map<number, number>();
  for (let i = 0; i < bm25Ranked.length; i++) {
    bm25RankMap.set(bm25Ranked[i], i);
  }

  let vectorRankMap: Map<number, number> | undefined;
  if (vectorScores) {
    const vectorRanked = Array.from(vectorScores.entries()).sort((a, b) => b[1] - a[1]).map(([i]) => i);
    vectorRankMap = new Map<number, number>();
    for (let i = 0; i < vectorRanked.length; i++) {
      vectorRankMap.set(vectorRanked[i], i);
    }
  }

  for (const [idx, bm25Score] of bm25Scores.entries()) {
    const bm25Rank = bm25RankMap.get(idx) ?? bm25Ranked.length;
    const bm25Component = 1 / (60 + bm25Rank + 1);

    if (vectorScores && vectorRankMap) {
      const vectorRank = vectorRankMap.get(idx) ?? (vectorScores.size ?? 0);
      const vectorComponent = 1 / (60 + vectorRank + 1);
      fused.set(idx, bm25Component + vectorComponent);
    } else {
      fused.set(idx, bm25Component);
    }
  }

  if (vectorScores) {
    for (const [idx] of vectorScores.entries()) {
      if (!fused.has(idx)) {
        const vectorRank = vectorRankMap!.get(idx) ?? 0;
        const vectorComponent = 1 / (60 + vectorRank + 1);
        fused.set(idx, vectorComponent);
      }
    }
  }

  return fused;
}

export class HybridRagEngine {
  private readonly storage: FileStorage;
  private readonly embeddingProvider: EmbeddingProviderAdapter | null;
  private readonly sanitizer: UntrustedContentSanitizer;
  private readonly bm25Options: BM25Options;
  private readonly auditLogger: AuditLogger | undefined;
  private readonly documentCache: Map<string, StoredDocument[]> = new Map();
  private readonly bm25Cache: Map<string, BM25Index> = new Map();
  private readonly embeddingsCache: Map<string, number[][]> = new Map();

  constructor(options: HybridRagEngineOptions = {}) {
    if (options.dataDir) {
      this.storage = createFileStorage({ dataDir: options.dataDir, subdir: 'rag' });
    } else {
      this.storage = createFileStorage({ dataDir: '/tmp/nox-rag-nonexistent', subdir: 'rag' });
    }
    this.embeddingProvider = options.embeddingProvider ?? null;
    this.sanitizer = options.sanitizer ?? defaultSanitizer;
    this.bm25Options = options.bm25Options ?? {};
    this.auditLogger = options.auditLogger;
  }

  private getDocuments(userId: string): StoredDocument[] {
    const cached = this.documentCache.get(userId);
    if (cached) return cached;

    const path = userFilePath(this.storage, userId);
    const documents = safeReadJson(this.storage, path, [] as StoredDocument[]);
    this.documentCache.set(userId, documents);
    return documents;
  }

  private saveDocuments(userId: string, documents: StoredDocument[]): void {
    const path = userFilePath(this.storage, userId);
    atomicWriteJson(this.storage, path, documents);
    this.documentCache.set(userId, documents);
    this.invalidateCaches(userId);
  }

  private invalidateCaches(userId: string): void {
    this.bm25Cache.delete(userId);
    this.embeddingsCache.delete(userId);
  }

  private buildBm25Index(documents: StoredDocument[]): BM25Index {
    const texts = documents.flatMap(doc => doc.chunks.map(c => c.text));
    return new BM25Index(texts, this.bm25Options);
  }

  private getBm25Index(userId: string): BM25Index {
    const cached = this.bm25Cache.get(userId);
    if (cached) return cached;

    const documents = this.getDocuments(userId);
    const index = this.buildBm25Index(documents);
    this.bm25Cache.set(userId, index);
    return index;
  }

  private async buildEmbeddings(userId: string): Promise<number[][]> {
    if (!this.embeddingProvider || !this.embeddingProvider.isConfigured()) {
      return [];
    }

    const cached = this.embeddingsCache.get(userId);
    if (cached) return cached;

    const documents = this.getDocuments(userId);
    const texts = documents.flatMap(doc => doc.chunks.map(c => c.text));

    if (texts.length === 0) {
      return [];
    }

    try {
      const embeddings = await this.embeddingProvider.embed(texts);
      this.embeddingsCache.set(userId, embeddings);
      return embeddings;
    } catch {
      return [];
    }
  }

  async ingestDocument(userId: string, input: { title: string; content: string }): Promise<RagDocument> {
    const chunks = chunkText(input.content);
    const now = new Date().toISOString();

    const document: StoredDocument = {
      id: generateDocumentId(),
      title: input.title,
      content: input.content,
      chunks,
      createdAt: now,
      updatedAt: now,
    };

    const documents = this.getDocuments(userId);
    documents.push(document);
    this.saveDocuments(userId, documents);

    await this.auditLogger?.log({
      actor: userId,
      action: 'knowledge.ingest',
      target: document.id,
      outcome: 'success',
      metadata: { title: input.title, chunkCount: chunks.length },
    });

    return {
      id: document.id,
      title: document.title,
      content: document.content,
      chunks,
      createdAt: document.createdAt,
      updatedAt: document.updatedAt,
    };
  }

  listDocuments(userId: string): RagDocument[] {
    const documents = this.getDocuments(userId);
    return documents.map(doc => ({
      id: doc.id,
      title: doc.title,
      content: doc.content,
      chunks: doc.chunks,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    }));
  }

  async deleteDocument(userId: string, documentId: string): Promise<boolean> {
    const documents = this.getDocuments(userId);
    const index = documents.findIndex(d => d.id === documentId);

    if (index !== -1) {
      documents.splice(index, 1);
      this.saveDocuments(userId, documents);
      await this.auditLogger?.log({
        actor: userId,
        action: 'knowledge.delete',
        target: documentId,
        outcome: 'success',
      });
      return true;
    }

    // Document not in requested user's docs — check if it belongs to another user.
    const owner = this.findDocumentOwner(documentId);
    if (owner !== undefined && owner !== userId) {
      await this.auditLogger?.log({
        actor: userId,
        action: 'knowledge.delete',
        target: documentId,
        outcome: 'denied',
      });
      throw new MemoryPrivacyError(
        `Cross-user RAG document delete denied: document "${documentId}" belongs to "${owner}".`,
      );
    }

    return false;
  }

  private findDocumentOwner(documentId: string): string | undefined {
    try {
      const files = require('node:fs').readdirSync(this.storage.subdir);
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        const path = join(this.storage.subdir, file);
        const docs = safeReadJson(this.storage, path, [] as StoredDocument[]);
        const found = docs.find(d => d.id === documentId);
        if (found) {
          // Derive userId from filename: <sha256(userId)>.json
          const hash = file.replace(/\.json$/, '');
          // We can't reverse the hash; just return the hash as an opaque owner id.
          return hash;
        }
      }
    } catch {
      // Ignore read errors; treat as no owner found.
    }
    return undefined;
  }

  async search(
    userId: string,
    query: string,
    options: { readonly topK?: number; readonly searchMode?: 'hybrid' | 'bm25' } = {},
  ): Promise<{ readonly searchMode: 'hybrid' | 'bm25'; readonly results: ReadonlyArray<RagSearchResult> }> {
    const topK = options.topK ?? 10;
    const searchMode = options.searchMode ?? (this.embeddingProvider?.isConfigured() ? 'hybrid' : 'bm25');

    if (query.trim().length === 0) {
      return { searchMode, results: [] };
    }

    const documents = this.getDocuments(userId);
    if (documents.length === 0) {
      return { searchMode, results: [] };
    }

    const bm25Index = this.getBm25Index(userId);
    const bm25Scores = bm25Index.score(query);

    let vectorScores: Map<number, number> | undefined;
    let useHybrid = searchMode === 'hybrid' && this.embeddingProvider?.isConfigured();

    if (useHybrid) {
      try {
        const embeddings = await this.buildEmbeddings(userId);
        if (embeddings.length > 0) {
          const queryEmbedding = await this.embeddingProvider!.embed([query]);
          if (queryEmbedding.length > 0 && queryEmbedding[0]) {
            const qVec = queryEmbedding[0];
            const scores = new Map<number, number>();
            for (let i = 0; i < embeddings.length; i++) {
              const docVec = embeddings[i];
              if (docVec) {
                scores.set(i, cosineSimilarity(qVec, docVec));
              }
            }
            vectorScores = scores;
          }
        }
      } catch {
        useHybrid = false;
      }
    }

    const fusedScores = buildRrfScores(bm25Scores, vectorScores);

    const sortedIndices = Array.from(fusedScores.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, topK)
      .map(([idx]) => idx);

    let flatChunkIndex = 0;
    const results: RagSearchResult[] = [];

    for (const doc of documents) {
      for (const chunk of doc.chunks) {
        const score = fusedScores.get(flatChunkIndex);
        if (score !== undefined && score > 0 && sortedIndices.includes(flatChunkIndex)) {
          const safeContext = this.sanitizer.wrap(chunk.text);
          results.push({
            documentId: doc.id,
            title: doc.title,
            chunkIndex: chunk.chunkIndex,
            startLine: chunk.startLine,
            endLine: chunk.endLine,
            heading: chunk.heading,
            score,
            safeContext,
          });
        }
        flatChunkIndex++;
      }
    }

    results.sort((a, b) => b.score - a.score);
    const finalMode = useHybrid && vectorScores !== undefined ? 'hybrid' : 'bm25';
    await this.auditLogger?.log({
      actor: userId,
      action: 'knowledge.search',
      target: query,
      outcome: 'success',
      metadata: { searchMode: finalMode, resultCount: results.length },
    });
    return { searchMode: finalMode, results };
  }
}