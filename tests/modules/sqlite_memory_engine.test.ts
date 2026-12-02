import { mkdtemp, rm, writeFile, mkdir, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { NoxServer } from '../../src/server.js';
import { SqliteMemoryEngine } from '../../src/modules/memory_system/sqlite_memory_engine.js';
import { FolderIndexer } from '../../src/modules/memory_system/folder_indexer.js';
import { createServer, type Server } from 'node:http';

const backendServers: NoxServer[] = [];
const temporaryDirectories: string[] = [];

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Mock provider did not bind a TCP port.'));
        return;
      }
      resolve(address.port);
    });
  });
}

async function newDataDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'nox-sqlite-memory-'));
  temporaryDirectories.push(directory);
  return directory;
}

async function startBackend(options: { dataDirectory?: string; port?: number } = {}): Promise<NoxServer> {
  const server = new NoxServer({
    dataDirectory: options.dataDirectory ?? await newDataDirectory(),
    port: options.port ?? 0,
    modelConfig: {
      provider: 'ollama',
      baseUrl: `http://127.0.0.1:1`,
      model: 'mock-model',
      timeoutMs: 2000,
    },
  });
  await server.start();
  backendServers.push(server);
  return server;
}

async function httpRequest(server: NoxServer, path: string, opts: { method?: string; userId?: string; body?: unknown } = {}): Promise<Response> {
  const { port } = server.address;
  const url = `http://127.0.0.1:${port}${path}${opts.userId ? (path.includes('?') ? '&' : '?') + 'userId=' + opts.userId : ''}`;
  const headers: Record<string, string> = {};
  if (opts.body) headers['Content-Type'] = 'application/json';
  return fetch(url, { method: opts.method ?? 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

beforeAll(async () => {
  const providerServer = createServer((request, response) => {
    if (request.url === '/v1/models') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ data: [{ id: 'mock-model' }] }));
      return;
    }
    if (request.url === '/v1/chat/completions') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write('data: {"choices":[{"delta":{"content":"mock "}}]}\n\n');
      response.end('data: [DONE]\n\n');
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await listen(providerServer);
});

afterAll(async () => {
  await Promise.all(backendServers.map((s) => s.stop().catch(() => undefined)));
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }).catch(() => undefined)));
});

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }).catch(() => undefined)));
});

describe('sqlite_memory_engine', () => {
  describe('open / close lifecycle', () => {
    it('closes idempotently without throwing', () => {
      const engine = new SqliteMemoryEngine();
      engine.open();
      engine.close();
      engine.close(); // second close must be a no-op
      expect(engine.initialized).toBe(false);
    });

    it('persists data across close/reopen with file mode', async () => {
      const dir = await newDataDirectory();
      const engine1 = new SqliteMemoryEngine({ dataDir: dir });
      engine1.open();
      const result1 = engine1.addMemory({
        userId: 'u1',
        content: 'persistent memory',
        kind: 'semantic',
        provenance: 'user_explicit',
      });
      expect(result1.deduplicated).toBe(false);
      engine1.close();

      const engine2 = new SqliteMemoryEngine({ dataDir: dir });
      engine2.open();
      const found = engine2.getMemory('u1', result1.memory.id);
      expect(found).toBeDefined();
      expect(found?.content).toBe('persistent memory');
      engine2.close();
    });

    it('SqliteDriver close is idempotent', async () => {
      const engine = new SqliteMemoryEngine({ dataDir: await newDataDirectory() });
      engine.open();
      engine.driver.close();
      engine.driver.close(); // must not throw
      expect(engine.initialized).toBe(true);
      engine.close();
    });
  });

  describe('CRUD', () => {
    let engine: SqliteMemoryEngine;

    beforeEach(() => {
      engine = new SqliteMemoryEngine();
      engine.open();
    });

    afterEach(() => {
      engine.close();
    });

    it('adds and retrieves a memory', () => {
      const result = engine.addMemory({
        userId: 'u1',
        content: 'hello world',
        kind: 'semantic',
        provenance: 'user_explicit',
        confidence: 0.95,
      });
      expect(result.deduplicated).toBe(false);
      expect(result.memory.content).toBe('hello world');
      expect(result.memory.kind).toBe('semantic');
      expect(result.memory.provenance).toBe('user_explicit');
      expect(result.memory.confidence).toBe(0.95);
      expect(result.memory.status).toBe('active');

      const got = engine.getMemory('u1', result.memory.id);
      expect(got).toBeDefined();
      expect(got?.content).toBe('hello world');
    });

    it('exact deduplication returns existing record', () => {
      const first = engine.addMemory({
        userId: 'u1',
        content: 'duplicate content here',
        kind: 'semantic',
        provenance: 'user_explicit',
      });
      const second = engine.addMemory({
        userId: 'u1',
        content: 'duplicate content here',
        kind: 'semantic',
        provenance: 'user_explicit',
      });
      expect(second.deduplicated).toBe(true);
      expect(second.memory.id).toBe(first.memory.id);
    });

    it('updates a memory', () => {
      const result = engine.addMemory({
        userId: 'u1',
        content: 'original content',
        kind: 'semantic',
        provenance: 'extracted',
      });
      const updated = engine.updateMemory('u1', result.memory.id, {
        content: 'updated content',
        confidence: 0.5,
      });
      expect(updated).toBeDefined();
      expect(updated?.content).toBe('updated content');
      expect(updated?.confidence).toBe(0.5);
    });

    it('updating nonexistent memory returns undefined', () => {
      const updated = engine.updateMemory('u1', 'nonexistent-id', { content: 'x' });
      expect(updated).toBeUndefined();
    });

    it('soft-deletes a memory (status=deleted)', () => {
      const result = engine.addMemory({
        userId: 'u1',
        content: 'to be deleted',
        kind: 'semantic',
        provenance: 'extracted',
      });
      const deleted = engine.deleteMemory('u1', result.memory.id);
      expect(deleted).toBe(true);
      const got = engine.getMemory('u1', result.memory.id);
      expect(got).toBeUndefined();
    });

    it('deleting nonexistent memory returns false', () => {
      expect(engine.deleteMemory('u1', 'nonexistent-id')).toBe(false);
    });

    it('lists memories for a user only', () => {
      engine.addMemory({ userId: 'u1', content: 'user one', kind: 'semantic', provenance: 'extracted' });
      engine.addMemory({ userId: 'u2', content: 'user two', kind: 'semantic', provenance: 'extracted' });
      const u1 = engine.listMemories('u1');
      const u2 = engine.listMemories('u2');
      expect(u1.length).toBe(1);
      expect(u1[0].content).toBe('user one');
      expect(u2.length).toBe(1);
      expect(u2[0].content).toBe('user two');
    });

    it('filters by kind and status', () => {
      engine.addMemory({ userId: 'u1', content: 'pref one', kind: 'preference', provenance: 'user_explicit' });
      engine.addMemory({ userId: 'u1', content: 'sem one', kind: 'semantic', provenance: 'extracted' });
      const prefs = engine.listMemories('u1', { kind: 'preference' });
      expect(prefs.length).toBe(1);
      expect(prefs[0].kind).toBe('preference');
    });
  });

  describe('contradictions', () => {
    let engine: SqliteMemoryEngine;

    beforeEach(() => {
      engine = new SqliteMemoryEngine();
      engine.open();
    });

    afterEach(() => {
      engine.close();
    });

    it('flags contradictions for same subject prefix', () => {
      const commonPrefix = 'The quick brown fox jumps over the lazy dog. The quick brown fox jumps over the lazy dog. ';
      const first = engine.addMemory({
        userId: 'u1',
        content: commonPrefix + 'secret alpha',
        kind: 'semantic',
        provenance: 'user_explicit',
      });
      expect(first.contradictions.length).toBe(0);

      const second = engine.addMemory({
        userId: 'u1',
        content: commonPrefix + 'secret beta',
        kind: 'semantic',
        provenance: 'user_explicit',
      });
      // Same first 60 chars lowercased → contradiction
      expect(second.contradictions.length).toBeGreaterThan(0);
      expect(second.contradictions[0].id).toBe(first.memory.id);
    });
  });

  describe('expiration', () => {
    let engine: SqliteMemoryEngine;

    beforeEach(() => {
      engine = new SqliteMemoryEngine();
      engine.open();
    });

    afterEach(() => {
      engine.close();
    });

    it('excludes expired memories from search results', () => {
      const past = new Date(Date.now() - 10000).toISOString();
      engine.addMemory({
        userId: 'u1',
        content: 'expired memory',
        kind: 'semantic',
        provenance: 'extracted',
        expiresAt: past,
      });
      engine.addMemory({
        userId: 'u1',
        content: 'active memory',
        kind: 'semantic',
        provenance: 'extracted',
      });

      engine.purgeExpired('u1');
      const results = engine.search({ userId: 'u1', query: 'memory' });
      const contents = results.map((r) => r.content);
      expect(contents).toContain('active memory');
      expect(contents).not.toContain('expired memory');
    });

    it('purgeExpired marks expired memories as deleted', () => {
      const past = new Date(Date.now() - 10000).toISOString();
      engine.addMemory({
        userId: 'u1',
        content: 'to be purged',
        kind: 'semantic',
        provenance: 'extracted',
        expiresAt: past,
      });
      const count = engine.purgeExpired('u1');
      expect(count).toBe(1);
      expect(engine.getMemory('u1', 'any-id')).toBeUndefined();
    });
  });

  describe('uncertainty notice', () => {
    let engine: SqliteMemoryEngine;

    beforeEach(() => {
      engine = new SqliteMemoryEngine();
      engine.open();
    });

    afterEach(() => {
      engine.close();
    });

    it('returns uncertaintyNotice for inferred provenance', () => {
      const result = engine.addMemory({
        userId: 'u1',
        content: 'inferred fact',
        kind: 'semantic',
        provenance: 'inferred',
        confidence: 0.9,
      });
      const found = engine.getMemory('u1', result.memory.id);
      const searchResults = engine.search({ userId: 'u1', query: 'inferred' });
      const match = searchResults.find((r) => r.id === result.memory.id);
      expect(match?.uncertaintyNotice).toContain('inferred');
    });

    it('returns uncertaintyNotice for low confidence (< 0.6)', () => {
      engine.addMemory({
        userId: 'u1',
        content: 'low confidence fact',
        kind: 'semantic',
        provenance: 'extracted',
        confidence: 0.3,
      });
      const searchResults = engine.search({ userId: 'u1', query: 'low confidence' });
      const match = searchResults.find((r) => r.content === 'low confidence fact');
      expect(match?.uncertaintyNotice).toBeTruthy();
    });

    it('returns null uncertaintyNotice for high confidence user_explicit', () => {
      engine.addMemory({
        userId: 'u1',
        content: 'certain fact',
        kind: 'semantic',
        provenance: 'user_explicit',
        confidence: 1.0,
      });
      const searchResults = engine.search({ userId: 'u1', query: 'certain' });
      const match = searchResults.find((r) => r.content === 'certain fact');
      expect(match?.uncertaintyNotice).toBeNull();
    });
  });

  describe('hybrid search', () => {
    let engine: SqliteMemoryEngine;

    beforeEach(() => {
      engine = new SqliteMemoryEngine();
      engine.open();
    });

    afterEach(() => {
      engine.close();
    });

    it('BM25 search finds matching content', () => {
      engine.addMemory({ userId: 'u1', content: 'quantum computing algorithms', kind: 'semantic', provenance: 'extracted' });
      engine.addMemory({ userId: 'u1', content: 'baking chocolate chip cookies', kind: 'semantic', provenance: 'extracted' });
      const results = engine.search({ userId: 'u1', query: 'quantum' });
      expect(results.length).toBeGreaterThan(0);
      expect(results[0].content).toContain('quantum');
    });

    it('sanitizes hostile FTS5 queries without crashing', () => {
      engine.addMemory({ userId: 'u1', content: 'safe content', kind: 'semantic', provenance: 'extracted' });
      // Should not throw
      const results = engine.search({ userId: 'u1', query: '"unclosed OR (***' });
      expect(Array.isArray(results)).toBe(true);
    });

    it('returns empty results for no match', () => {
      engine.addMemory({ userId: 'u1', content: 'unrelated', kind: 'semantic', provenance: 'extracted' });
      const results = engine.search({ userId: 'u1', query: 'zzznomatchzzz' });
      expect(results.find((r) => r.content === 'unrelated')).toBeUndefined();
    });

    it('respects limit and offset', () => {
      for (let i = 0; i < 5; i++) {
        engine.addMemory({ userId: 'u1', content: `item ${i}`, kind: 'semantic', provenance: 'extracted' });
      }
      const first = engine.search({ userId: 'u1', query: 'item', limit: 2 });
      expect(first.length).toBe(2);
      const second = engine.search({ userId: 'u1', query: 'item', limit: 2, offset: 2 });
      expect(second.length).toBe(2);
    });
  });

  describe('backup / export / import', () => {
    let engine: SqliteMemoryEngine;

    beforeEach(() => {
      engine = new SqliteMemoryEngine();
      engine.open();
    });

    afterEach(() => {
      engine.close();
    });

    it('exports and reimports a snapshot', () => {
      engine.addMemory({
        userId: 'u1',
        content: 'exportable memory',
        kind: 'semantic',
        provenance: 'user_explicit',
      });
      const snapshot = engine.exportSnapshot('u1');
      expect(snapshot.schemaVersion).toBe(2);
      expect(snapshot.userId).toBe('u1');
      expect(snapshot.memoryItems.length).toBe(1);

      const engine2 = new SqliteMemoryEngine();
      engine2.open();
      const imported = engine2.importSnapshot('u1', snapshot);
      expect(imported.imported).toBeGreaterThan(0);
      const found = engine2.getMemory('u1', snapshot.memoryItems[0].id);
      expect(found).toBeDefined();
      engine2.close();
    });

    it('importSnapshot rejects wrong user or schema', () => {
      engine.addMemory({ userId: 'u1', content: 'x', kind: 'semantic', provenance: 'extracted' });
      const snapshot = engine.exportSnapshot('u1');
      const engine2 = new SqliteMemoryEngine();
      engine2.open();
      expect(() => engine2.importSnapshot('u2', snapshot)).toThrow(/user mismatch/);
      expect(() => engine2.importSnapshot('u1', { ...snapshot, schemaVersion: 99 })).toThrow(/Invalid snapshot/);
      engine2.close();
    });
  });

  describe('legacy JSON migration', () => {
    it('migrates legacy JSON memory files', async () => {
      const dir = await newDataDirectory();
      const memoryDir = join(dir, 'memory');
      await mkdir(memoryDir, { recursive: true });
      await writeFile(join(memoryDir, 'legacy1.json'), JSON.stringify([
        { id: 'l1', userId: 'u1', content: 'legacy record one', createdAt: new Date().toISOString() },
      ]));
      await writeFile(join(memoryDir, 'disabled.json'), JSON.stringify([]));

      const engine = new SqliteMemoryEngine({ dataDir: dir });
      engine.open();
      const result = engine.migrateLegacyV1(dir);
      expect(result.migrated).toBe(1);
      expect(result.skipped).toBe(1);
      const found = engine.listMemories('u1').find((m) => m.content === 'legacy record one');
      expect(found).toBeDefined();
      expect(found?.sourceRef).toBe('legacy:legacy1.json');
      engine.close();
    });
  });

  describe('folder indexer symlink & denylist security', () => {
    it('rejects forbidden system root', async () => {
      const engine = new SqliteMemoryEngine();
      engine.open();
      const indexer = new FolderIndexer(engine);
      const result = indexer.authorizeFolder('u1', 'C:\\Windows', null);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('FORBIDDEN_FOLDER_PATH');
      engine.close();
    });

    it('denylists system roots via authorizeFolder', async () => {
      const engine = new SqliteMemoryEngine();
      engine.open();
      const indexer = new FolderIndexer(engine);

      const rootResult = indexer.authorizeFolder('u1', '/etc', null);
      expect(rootResult.ok).toBe(false);
      if (!rootResult.ok) expect(rootResult.code).toBe('FORBIDDEN_FOLDER_PATH');

      const winResult = indexer.authorizeFolder('u1', 'C:\\Windows', null);
      expect(winResult.ok).toBe(false);
      if (!winResult.ok) expect(winResult.code).toBe('FORBIDDEN_FOLDER_PATH');

      engine.close();
    });
  });
});

describe('sqlite_memory_engine HTTP /api/v1/memory/v2/*', () => {
  let server: NoxServer;

  beforeAll(async () => {
    server = await startBackend({ dataDirectory: await newDataDirectory() });
  });

  afterAll(async () => {
    await server.stop();
  });

  it('creates a memory item via POST', async () => {
    const response = await httpRequest(server, '/api/v1/memory/v2/items', {
      method: 'POST',
      userId: 'u1',
      body: { content: 'HTTP created memory', kind: 'semantic', provenance: 'user_explicit' },
    });
    expect(response.status).toBe(201);
    const body = await json<{ memory: { id: string; content: string } }>(response);
    expect(body.memory.content).toBe('HTTP created memory');
  });

  it('lists memory items via GET', async () => {
    await httpRequest(server, '/api/v1/memory/v2/items', {
      method: 'POST',
      userId: 'u1',
      body: { content: 'listable memory', kind: 'semantic', provenance: 'extracted' },
    });
    const response = await httpRequest(server, '/api/v1/memory/v2/items?q=listable', { userId: 'u1' });
    expect(response.status).toBe(200);
    const body = await json<{ items: Array<{ content: string }> }>(response);
    expect(body.items.length).toBeGreaterThan(0);
    expect(body.items.some((i) => i.content === 'listable memory')).toBe(true);
  });

  it('updates a memory item via PATCH', async () => {
    const create = await httpRequest(server, '/api/v1/memory/v2/items', {
      method: 'POST',
      userId: 'u1',
      body: { content: 'before update', kind: 'semantic', provenance: 'extracted' },
    });
    const { memory } = await json<{ memory: { id: string } }>(create);

    const response = await httpRequest(server, `/api/v1/memory/v2/items/${memory.id}`, {
      method: 'PATCH',
      userId: 'u1',
      body: { content: 'after update', confidence: 0.7 },
    });
    expect(response.status).toBe(200);
    const body = await json<{ memory: { content: string; confidence: number } }>(response);
    expect(body.memory.content).toBe('after update');
    expect(body.memory.confidence).toBe(0.7);
  });

  it('deletes a memory item via DELETE', async () => {
    const create = await httpRequest(server, '/api/v1/memory/v2/items', {
      method: 'POST',
      userId: 'u1',
      body: { content: 'to be deleted via HTTP', kind: 'semantic', provenance: 'extracted' },
    });
    const { memory } = await json<{ memory: { id: string } }>(create);

    const response = await httpRequest(server, `/api/v1/memory/v2/items/${memory.id}`, {
      method: 'DELETE',
      userId: 'u1',
    });
    expect(response.status).toBe(200);

    // Deleted memory should not be findable (404 anti-enumeration)
    const getResponse = await httpRequest(server, `/api/v1/memory/v2/items/${memory.id}`, {
      method: 'GET',
      userId: 'u1',
    });
    // GET /items/:id isn't a v2 route — verify via search instead
    const search = await httpRequest(server, '/api/v1/memory/v2/items?q=to be deleted via HTTP', { userId: 'u1' });
    const searchBody = await json<{ items: Array<{ content: string }> }>(search);
    expect(searchBody.items.find((i) => i.content === 'to be deleted via HTTP')).toBeUndefined();
  });

  it('cross-user 404 anti-enumeration: user B cannot see user A memory', async () => {
    const create = await httpRequest(server, '/api/v1/memory/v2/items', {
      method: 'POST',
      userId: 'user-a',
      body: { content: 'secret memory of user A', kind: 'semantic', provenance: 'user_explicit' },
    });
    const { memory } = await json<{ memory: { id: string } }>(create);

    // User B tries to update user A's memory → should get 404
    const response = await httpRequest(server, `/api/v1/memory/v2/items/${memory.id}`, {
      method: 'PATCH',
      userId: 'user-b',
      body: { content: 'hacked' },
    });
    expect(response.status).toBe(404);

    // User B tries to delete user A's memory → should get 404
    const delResponse = await httpRequest(server, `/api/v1/memory/v2/items/${memory.id}`, {
      method: 'DELETE',
      userId: 'user-b',
    });
    expect(delResponse.status).toBe(404);
  });

  it('rejects invalid request body', async () => {
    const response = await httpRequest(server, '/api/v1/memory/v2/items', {
      method: 'POST',
      userId: 'u1',
      body: { not_content: 'nope' },
    });
    expect(response.status).toBe(400);
  });
});
