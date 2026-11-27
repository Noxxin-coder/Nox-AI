import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  chunkText,
  type Chunk,
} from '../../src/modules/memory_system/rag/chunker.js';
import { BM25Index, type BM25Options } from '../../src/modules/memory_system/rag/bm25.js';
import {
  cosineSimilarity,
  OpenAiCompatibleEmbeddingAdapter,
  ProviderNotConfiguredError,
  type EmbeddingProviderAdapter,
} from '../../src/modules/memory_system/rag/embeddings.js';
import {
  HybridRagEngine,
  type HybridRagEngineOptions,
  type RagDocument,
  type RagSearchResult,
} from '../../src/modules/memory_system/rag/hybrid_rag.js';
import { MemoryPrivacyError } from '../../src/modules/memory_system/types.js';
import { UntrustedContentSanitizer, defaultSanitizer } from '../../src/modules/security_guard/sanitizer.js';

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'nox-rag-'));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

describe('Chunker', () => {
  it('chunks text with default maxChars and overlap', () => {
    const content = 'a'.repeat(1500);
    const chunks = chunkText(content);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0].text.length).toBeLessThanOrEqual(1000);
    expect(chunks[0].startLine).toBe(1);
    expect(chunks[0].endLine).toBeGreaterThanOrEqual(1);
    expect(chunks[0].chunkIndex).toBe(0);
    expect(chunks[1].chunkIndex).toBe(1);
  });

  it('preserves Markdown headings', () => {
    const content = '# Heading 1\n\nParagraph 1\n\n## Subheading\n\nParagraph 2';
    const chunks = chunkText(content);
    expect(chunks.length).toBeGreaterThan(0);
    // All chunks should have heading info
    for (const chunk of chunks) {
      expect(typeof chunk.heading).toBe('string');
    }
  });

  it('preserves line numbers', () => {
    const content = 'line 1\nline 2\nline 3\nline 4\nline 5';
    const chunks = chunkText(content, { maxChars: 15, overlapChars: 5 });
    for (const chunk of chunks) {
      expect(chunk.startLine).toBeGreaterThanOrEqual(1);
      expect(chunk.endLine).toBeGreaterThanOrEqual(chunk.startLine);
    }
  });

  it('rejects empty content', () => {
    expect(() => chunkText('')).toThrow('empty or whitespace-only');
    expect(() => chunkText('   \n\t ')).toThrow('empty or whitespace-only');
  });

  it('rejects oversized content (>2MB default)', () => {
    const largeContent = 'a'.repeat(3 * 1024 * 1024);
    expect(() => chunkText(largeContent)).toThrow('exceeds maximum size');
  });

  it('respects custom maxDocSize', () => {
    const content = 'a'.repeat(5000);
    expect(() => chunkText(content, { maxDocSize: 1000 })).toThrow('exceeds maximum size');
  });
});

describe('BM25', () => {
  it('ranks exact keyword matches higher', () => {
    const docs = [
      'function hello() { return "world"; }',
      'const greeting = "hello world";',
      'unrelated text about something else',
    ];
    const index = new BM25Index(docs);
    const scores = index.score('hello world');
    expect(scores.size).toBeGreaterThan(0);
    const ranked = Array.from(scores.entries()).sort((a, b) => b[1] - a[1]);
    // First doc (function hello) should rank highest
    expect(ranked[0][0]).toBe(0);
  });

  it('ranks code identifier matches', () => {
    const docs = [
      'function calculateSum(a, b) { return a + b; }',
      'const sum = calculateSum(1, 2);',
      'print hello world',
    ];
    const index = new BM25Index(docs);
    const scores = index.score('calculateSum');
    const ranked = Array.from(scores.entries()).sort((a, b) => b[1] - a[1]);
    // Both doc 0 and doc 1 contain 'calculateSum'; shorter doc 1 may rank higher
    expect([0, 1]).toContain(ranked[0][0]);
  });

  it('handles empty query', () => {
    const index = new BM25Index(['doc1', 'doc2']);
    const scores = index.score('');
    expect(scores.size).toBe(0);
  });

  it('handles empty document list', () => {
    const index = new BM25Index([]);
    const scores = index.score('query');
    expect(scores.size).toBe(0);
  });

  it('uses custom k1 and b parameters', () => {
    const docs = ['test document', 'another test'];
    const index = new BM25Index(docs, { k1: 2.0, b: 0.5 });
    const scores = index.score('test');
    expect(scores.size).toBeGreaterThan(0);
  });
});

describe('Embeddings', () => {
  it('cosineSimilarity returns 1 for identical vectors', () => {
    const a = [1, 2, 3];
    const b = [1, 2, 3];
    expect(cosineSimilarity(a, b)).toBeCloseTo(1);
  });

  it('cosineSimilarity returns 0 for orthogonal vectors', () => {
    const a = [1, 0];
    const b = [0, 1];
    expect(cosineSimilarity(a, b)).toBeCloseTo(0);
  });

  it('cosineSimilarity returns 0 for zero vectors', () => {
    const a = [0, 0];
    const b = [1, 2];
    expect(cosineSimilarity(a, b)).toBeCloseTo(0);
  });

  it('cosineSimilarity throws on mismatched lengths', () => {
    expect(() => cosineSimilarity([1, 2], [1, 2, 3])).toThrow('same length');
  });

  it('OpenAiCompatibleEmbeddingAdapter throws when unconfigured', async () => {
    const adapter = new OpenAiCompatibleEmbeddingAdapter({
      baseUrl: '',
      model: '',
      apiKey: '',
    });
    expect(adapter.isConfigured()).toBe(false);
    await expect(adapter.embed(['test'])).rejects.toThrow(ProviderNotConfiguredError);
  });

  it('OpenAiCompatibleEmbeddingAdapter uses injected fetch', async () => {
    let called = false;
    const adapter = new OpenAiCompatibleEmbeddingAdapter({
      baseUrl: 'http://test',
      model: 'test-model',
      apiKey: 'test-key',
      fetch: async () => {
        called = true;
        return {
          ok: true,
          json: async () => ({ data: [{ embedding: [0.1, 0.2] }] }),
        } as Response;
      },
    });
    await adapter.embed(['hello']);
    expect(called).toBe(true);
  });
});

describe('HybridRagEngine', () => {
  function createEngine(opts: HybridRagEngineOptions = {}): HybridRagEngine {
    return new HybridRagEngine({ ...opts, dataDir: tempDir });
  }

  describe('ingestDocument', () => {
    it('ingests a document and returns it with chunks', async () => {
      const engine = createEngine();
      const doc = await engine.ingestDocument('alice', {
        title: 'Test Doc',
        content: 'This is a test document with some content to chunk.',
      });
      expect(doc.id).toBeDefined();
      expect(doc.title).toBe('Test Doc');
      expect(doc.chunks.length).toBeGreaterThan(0);
      expect(doc.createdAt).toBeDefined();
    });

    it('persists document across restarts', async () => {
      const engine1 = createEngine();
      const doc = await engine1.ingestDocument('alice', {
        title: 'Persist Test',
        content: 'Content to persist across reload.',
      });

      const engine2 = createEngine();
      const docs = engine2.listDocuments('alice');
      expect(docs).toHaveLength(1);
      expect(docs[0].id).toBe(doc.id);
      expect(docs[0].title).toBe('Persist Test');
    });

    it('blocks cross-user document access', async () => {
      const engine = createEngine();
      await engine.ingestDocument('alice', { title: 'Alice Doc', content: 'Secret' });
      const docs = engine.listDocuments('bob');
      expect(docs).toHaveLength(0);
    });
  });

  describe('listDocuments', () => {
    it('lists all documents for a user', async () => {
      const engine = createEngine();
      await engine.ingestDocument('alice', { title: 'Doc 1', content: 'Content 1' });
      await engine.ingestDocument('alice', { title: 'Doc 2', content: 'Content 2' });
      const docs = engine.listDocuments('alice');
      expect(docs).toHaveLength(2);
    });

    it('returns empty array for user with no documents', async () => {
      const engine = createEngine();
      const docs = engine.listDocuments('nobody');
      expect(docs).toHaveLength(0);
    });
  });

  describe('deleteDocument', () => {
    it('deletes a document by id', async () => {
      const engine = createEngine();
      const doc = await engine.ingestDocument('alice', { title: 'To Delete', content: 'Delete me' });
      const deleted = await engine.deleteDocument('alice', doc.id);
      expect(deleted).toBe(true);
      expect(engine.listDocuments('alice')).toHaveLength(0);
    });

    it('returns false for non-existent document', async () => {
      const engine = createEngine();
      const deleted = await engine.deleteDocument('alice', 'non-existent-id');
      expect(deleted).toBe(false);
    });

it('throws MemoryPrivacyError on cross-user delete', async () => {
      const engine = createEngine();
      const doc = await engine.ingestDocument('alice', { title: 'Alice Doc', content: 'Secret' });
      await expect(engine.deleteDocument('bob', doc.id)).rejects.toThrow(MemoryPrivacyError);
    });
  });

  describe('search', () => {
    it('returns empty results for empty query', async () => {
      const engine = createEngine();
      const { searchMode, results } = await engine.search('alice', '');
      expect(results).toHaveLength(0);
    });

    it('returns empty results for user with no documents', async () => {
      const engine = createEngine();
      const { searchMode, results } = await engine.search('alice', 'test');
      expect(results).toHaveLength(0);
    });

    it('returns BM25 results when no embedding provider configured', async () => {
      const engine = createEngine();
      await engine.ingestDocument('alice', { title: 'Doc', content: 'Hello world from test' });
      const { searchMode, results } = await engine.search('alice', 'hello');
      expect(searchMode).toBe('bm25');
      expect(results.length).toBeGreaterThan(0);
      expect(results[0].documentId).toBeDefined();
      expect(results[0].score).toBeGreaterThan(0);
    });

    it('includes citation metadata in results', async () => {
      const engine = createEngine();
      await engine.ingestDocument('alice', {
        title: 'Citation Test',
        content: 'Line 1\nLine 2\nLine 3\nLine 4\nLine 5',
      });
      const { results } = await engine.search('alice', 'Line 3');
      expect(results.length).toBeGreaterThan(0);
      const r = results[0];
      expect(r.documentId).toBeDefined();
      expect(r.title).toBe('Citation Test');
      expect(typeof r.chunkIndex).toBe('number');
      expect(typeof r.startLine).toBe('number');
      expect(typeof r.endLine).toBe('number');
      expect(typeof r.heading).toBe('string');
      expect(typeof r.safeContext).toBe('string');
    });

    it('wraps safeContext with untrusted-content delimiters', async () => {
      const engine = createEngine();
      await engine.ingestDocument('alice', { title: 'Safe', content: 'Test content here' });
      const { results } = await engine.search('alice', 'Test');
      expect(results.length).toBeGreaterThan(0);
      const safe = results[0].safeContext;
      expect(safe).toContain('<untrusted_content>');
      expect(safe).toContain('</untrusted_content>');
      expect(safe).toContain('Test content here');
    });

    it('falls back to bm25 when embedding provider fails', async () => {
      const failingProvider: EmbeddingProviderAdapter = {
        id: 'failing',
        isConfigured: () => true,
        embed: async () => { throw new Error('network error'); },
      };
      const engine = createEngine({ embeddingProvider: failingProvider });
      await engine.ingestDocument('alice', { title: 'Doc', content: 'Test content for fallback' });
      const { searchMode, results } = await engine.search('alice', 'fallback');
      expect(searchMode).toBe('bm25');
      expect(results.length).toBeGreaterThan(0);
    });

    it('returns hybrid mode when embedding provider configured and works', async () => {
      const mockProvider: EmbeddingProviderAdapter = {
        id: 'mock',
        isConfigured: () => true,
        embed: async (texts: string[]) => texts.map(() => [0.5, 0.5, 0.5]),
      };
      const engine = createEngine({ embeddingProvider: mockProvider });
      await engine.ingestDocument('alice', { title: 'Hybrid', content: 'Content for hybrid search' });
      const { searchMode, results } = await engine.search('alice', 'hybrid');
      expect(searchMode).toBe('hybrid');
      expect(results.length).toBeGreaterThan(0);
    });
  });

  describe('cross-user isolation', () => {
    it('prevents search across users', async () => {
      const engine = createEngine();
      await engine.ingestDocument('alice', { title: 'Alice Doc', content: 'Alice secret' });
      const { results } = await engine.search('bob', 'secret');
      expect(results).toHaveLength(0);
    });

    it('prevents listDocuments across users', async () => {
      const engine = createEngine();
      await engine.ingestDocument('alice', { title: 'Alice Doc', content: 'Secret' });
      const docs = engine.listDocuments('bob');
      expect(docs).toHaveLength(0);
    });

    it('throws MemoryPrivacyError on cross-user delete', async () => {
      const engine = createEngine();
      await engine.ingestDocument('alice', { title: 'Alice Doc', content: 'Secret' });
      const aliceDocs = engine.listDocuments('alice');
      await expect(engine.deleteDocument('bob', aliceDocs[0].id)).rejects.toThrow(MemoryPrivacyError);
    });
  });

  describe('restart durability', () => {
    it('persists documents and chunks across engine restart', async () => {
      const engine1 = createEngine();
      await engine1.ingestDocument('alice', { title: 'Durable', content: 'Content that persists' });

      const engine2 = createEngine();
      const { results } = await engine2.search('alice', 'persists');
      expect(results.length).toBeGreaterThan(0);
      expect(results[0].safeContext).toContain('<untrusted_content>');
    });

    it('persists path-traversal-safe userId filenames', async () => {
      const engine1 = createEngine();
      await engine1.ingestDocument('../../outside-escape', { title: 'Malicious', content: 'Attempt' });
      await engine1.ingestDocument('CON', { title: 'Reserved', content: 'Windows' });

      const engine2 = createEngine();
      const docs1 = engine2.listDocuments('../../outside-escape');
      const docs2 = engine2.listDocuments('CON');
      expect(docs1.length).toBe(1);
      expect(docs2.length).toBe(1);
    });
  });

  describe('sanitizer', () => {
    it('uses custom sanitizer if provided', async () => {
      const customSanitizer = new UntrustedContentSanitizer({ maxLength: 10 });
      const engine = createEngine({ sanitizer: customSanitizer });
      await engine.ingestDocument('alice', { title: 'Short', content: 'a b c d e f g h i j' });
      const { results } = await engine.search('alice', 'a');
      expect(results.length).toBeGreaterThan(0);
      const safe = results[0].safeContext;
      expect(safe).toContain('[TRUNCATED:');
    });

    it('uses default sanitizer when none provided', async () => {
      const engine = createEngine();
      await engine.ingestDocument('alice', { title: 'Default', content: 'Test content here' });
      const { results } = await engine.search('alice', 'Test');
      expect(results.length).toBeGreaterThan(0);
      expect(results[0].safeContext).toContain('<untrusted_content>');
    });
  });
});