import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NoxServer } from '../../src/server.js';

let providerServer: Server;
let providerPort: number;
const backendServers: NoxServer[] = [];
const temporaryDirectories: string[] = [];

const envBackup: Record<string, string | undefined> = {};

function backupEnv(key: string): void {
  envBackup[key] = process.env[key];
}

function restoreEnv(): void {
  for (const [key, value] of Object.entries(envBackup)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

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
  const directory = await mkdtemp(join(tmpdir(), 'nox-knowledge-'));
  temporaryDirectories.push(directory);
  return directory;
}

async function startBackend(): Promise<NoxServer> {
  const server = new NoxServer({
    dataDirectory: await newDataDirectory(),
    port: 0,
    modelConfig: {
      provider: 'ollama',
      baseUrl: `http://127.0.0.1:${providerPort}`,
      model: 'mock-model',
      timeoutMs: 2000,
    },
  });
  await server.start();
  backendServers.push(server);
  return server;
}

async function getToken(server: NoxServer): Promise<string> {
  const { port } = server.address;
  const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
  const token = html.match(/const token = "([a-f0-9]+)"/)?.[1];
  if (!token) {
    throw new Error('Backend did not provide its local UI session token.');
  }
  return token;
}

function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
}

beforeAll(async () => {
  providerServer = createServer((request, response) => {
    if (request.url === '/v1/models') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ data: [{ id: 'mock-model' }] }));
      return;
    }
    if (request.url === '/v1/chat/completions') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write('data: {"choices":[{"delta":{"content":"mock "}}]}\n\n');
      response.write('data: {"choices":[{"delta":{"content":"reply"}}]}\n\n');
      response.end('data: [DONE]\n\n');
      return;
    }
    response.writeHead(404);
    response.end();
  });
  providerPort = await listen(providerServer);
});

afterAll(async () => {
  restoreEnv();
  await Promise.all(backendServers.splice(0).map((server) => server.stop()));
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
  if (providerServer?.listening) {
    await new Promise<void>((resolve) => providerServer.close(() => resolve()));
  }
});

describe('Knowledge HTTP surface (Phase 2B-3)', () => {
  it('rejects knowledge ingest without userId in local mode', async () => {
    delete process.env.NOX_AUTH_MODE;
    const server = await startBackend();
    const token = await getToken(server);
    const response = await fetch(`http://127.0.0.1:${server.address.port}/api/v1/knowledge/documents`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ title: 'Test', content: 'Content' }),
    });
    expect(response.status).toBe(400);
  });

  it('ingests and lists knowledge documents for an authenticated user', async () => {
    delete process.env.NOX_AUTH_MODE;
    const server = await startBackend();
    const token = await getToken(server);
    const base = `http://127.0.0.1:${server.address.port}`;
    const headers = { ...authHeaders(token), 'X-Nox-User-Id': 'alice' };

    const ingestResponse = await fetch(`${base}/api/v1/knowledge/documents?userId=alice`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: 'Nox Docs', content: 'Nox AI is a private local assistant.' }),
    });
    expect(ingestResponse.status).toBe(201);
    const ingestBody = await ingestResponse.json() as { document: { id: string; title: string } };
    expect(ingestBody.document.title).toBe('Nox Docs');

    const listResponse = await fetch(`${base}/api/v1/knowledge/documents?userId=alice`, { headers });
    expect(listResponse.status).toBe(200);
    const listBody = await listResponse.json() as { documents: Array<{ title: string }> };
    expect(Array.isArray(listBody.documents)).toBe(true);
  });

  it('returns validation error for knowledge ingest with missing content', async () => {
    delete process.env.NOX_AUTH_MODE;
    const server = await startBackend();
    const token = await getToken(server);
    const response = await fetch(`http://127.0.0.1:${server.address.port}/api/v1/knowledge/documents`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ title: 'Empty' }),
    });
    expect(response.status).toBe(400);
  });

  it('searches knowledge documents and returns safe results', async () => {
    delete process.env.NOX_AUTH_MODE;
    const server = await startBackend();
    const token = await getToken(server);
    const base = `http://127.0.0.1:${server.address.port}`;
    const userHeaders = { ...authHeaders(token), 'X-Nox-User-Id': 'alice' };

    const ingestResponse = await fetch(`${base}/api/v1/knowledge/documents?userId=alice`, {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ title: 'Searchable Doc', content: 'The quick brown fox jumps over the lazy dog' }),
    });
    expect(ingestResponse.status).toBe(201);

    const searchResponse = await fetch(`${base}/api/v1/knowledge/search?userId=alice`, {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ query: 'quick brown', topK: 5 }),
    });
    expect(searchResponse.status).toBe(200);
    const searchBody = await searchResponse.json() as { results: Array<{ safeContext: string }> };
    expect(Array.isArray(searchBody.results)).toBe(true);
  });

  it('returns validation error for knowledge search without query', async () => {
    delete process.env.NOX_AUTH_MODE;
    const server = await startBackend();
    const token = await getToken(server);
    const response = await fetch(`http://127.0.0.1:${server.address.port}/api/v1/knowledge/search`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(400);
  });

  it('returns 404 for unknown knowledge delete', async () => {
    delete process.env.NOX_AUTH_MODE;
    const server = await startBackend();
    const token = await getToken(server);
    const userHeaders = { ...authHeaders(token), 'X-Nox-User-Id': 'alice' };
    const response = await fetch(`http://127.0.0.1:${server.address.port}/api/v1/knowledge/documents/some-id?userId=alice`, {
      method: 'DELETE',
      headers: userHeaders,
    });
    expect(response.status).toBe(404);
  });

  it('returns 404 for cross-user knowledge delete without enumeration', async () => {
    delete process.env.NOX_AUTH_MODE;
    const server = await startBackend();
    const token = await getToken(server);
    const base = `http://127.0.0.1:${server.address.port}`;
    const userHeaders = { ...authHeaders(token), 'X-Nox-User-Id': 'bob' };

    const ingestResponse = await fetch(`${base}/api/v1/knowledge/documents?userId=alice`, {
      method: 'POST',
      headers: { ...authHeaders(token), 'X-Nox-User-Id': 'alice' },
      body: JSON.stringify({ title: 'Alice Doc', content: 'Alice content' }),
    });
    expect(ingestResponse.status).toBe(201);
    const ingestBody = await ingestResponse.json() as { document: { id: string } };
    const documentId = ingestBody.document.id;

    const deleteResponse = await fetch(`${base}/api/v1/knowledge/documents/${encodeURIComponent(documentId)}`, {
      method: 'DELETE',
      headers: userHeaders,
    });
    expect(deleteResponse.status).toBe(404);
  });

  it('requires auth for knowledge routes in token mode', async () => {
    backupEnv('NOX_AUTH_MODE');
    process.env.NOX_AUTH_MODE = 'token';
    try {
      const server = await startBackend();
      const response = await fetch(`http://127.0.0.1:${server.address.port}/api/v1/knowledge/documents`, {
        method: 'POST',
        headers: { Authorization: 'Bearer wrong-token', 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Test', content: 'Content' }),
      });
      expect(response.status).toBe(401);
    } finally {
      restoreEnv();
    }
  });

  it('token auth resolves to token-mapped user and ignores spoofed userId', async () => {
    backupEnv('NOX_AUTH_MODE');
    backupEnv('NOX_API_TOKENS');
    process.env.NOX_AUTH_MODE = 'token';
    process.env.NOX_API_TOKENS = 'secret-1:carol,secret-2:bob';
    try {
      const server = await startBackend();
      const base = `http://127.0.0.1:${server.address.port}`;

      // Ingest with carol token but spoofed X-Nox-User-Id / ?userId=bob.
      // Identity must resolve strictly to carol.
      const ingestResponse = await fetch(`${base}/api/v1/knowledge/documents?userId=bob`, {
        method: 'POST',
        headers: { Authorization: 'Bearer secret-1', 'Content-Type': 'application/json', 'X-Nox-User-Id': 'bob' },
        body: JSON.stringify({ title: 'Carol Doc', content: 'Carol content' }),
      });
      expect(ingestResponse.status).toBe(201);
      const ingestBody = await ingestResponse.json() as { document: { id: string } };

      // Carol's token resolves to carol even with spoofed bob headers -> sees her 1 doc
      const carolResponse = await fetch(`${base}/api/v1/knowledge/documents?userId=bob`, {
        headers: { Authorization: 'Bearer secret-1', 'X-Nox-User-Id': 'bob' },
      });
      expect(carolResponse.status).toBe(200);
      const carolBody = await carolResponse.json() as { documents: unknown[] };
      expect(carolBody.documents).toHaveLength(1);

      // Bob's token resolves to bob even with spoofed carol headers -> sees 0 docs
      const bobResponse = await fetch(`${base}/api/v1/knowledge/documents?userId=carol`, {
        headers: { Authorization: 'Bearer secret-2', 'X-Nox-User-Id': 'carol' },
      });
      expect(bobResponse.status).toBe(200);
      const bobBody = await bobResponse.json() as { documents: unknown[] };
      expect(bobBody.documents).toHaveLength(0);

      // Bob cannot delete carol's document: resolves to bob -> anti-enumeration 404
      const deleteResponse = await fetch(`${base}/api/v1/knowledge/documents/${encodeURIComponent(ingestBody.document.id)}`, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer secret-2', 'X-Nox-User-Id': 'carol' },
      });
      expect(deleteResponse.status).toBe(404);
    } finally {
      restoreEnv();
    }
  });

  it('returns 413 for oversized knowledge document ingest (>2MB)', async () => {
    delete process.env.NOX_AUTH_MODE;
    const server = await startBackend();
    const token = await getToken(server);
    const userHeaders = { ...authHeaders(token), 'X-Nox-User-Id': 'alice' };
    const overSizeContent = 'a'.repeat(2 * 1024 * 1024 + 1);
    const response = await fetch(`http://127.0.0.1:${server.address.port}/api/v1/knowledge/documents?userId=alice`, {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ title: 'Oversized', content: overSizeContent }),
    });
    expect(response.status).toBe(413);
  });

  it('persists knowledge documents across server restart', async () => {
    delete process.env.NOX_AUTH_MODE;
    const sharedDir = await mkdtemp(join(tmpdir(), 'nox-restart-'));
    temporaryDirectories.push(sharedDir);
    const token = Math.random().toString(36);

    const server1 = new NoxServer({
      dataDirectory: sharedDir,
      port: 0,
      modelConfig: {
        provider: 'ollama',
        baseUrl: `http://127.0.0.1:${providerPort}`,
        model: 'mock-model',
        timeoutMs: 2000,
      },
    });
    await server1.start();
    backendServers.push(server1);
    const base1 = `http://127.0.0.1:${server1.address.port}`;

    // Use token auth mode for simplicity with userId via header
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Nox-User-Id': 'alice' };

    const ingestResponse = await fetch(`${base1}/api/v1/knowledge/documents?userId=alice`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: 'Restart Test', content: 'Persisted knowledge doc content' }),
    });
    expect(ingestResponse.status).toBe(201);
    await server1.stop();

    // Fresh platform/server on same dataDir
    const server2 = new NoxServer({
      dataDirectory: sharedDir,
      port: 0,
      modelConfig: {
        provider: 'ollama',
        baseUrl: `http://127.0.0.1:${providerPort}`,
        model: 'mock-model',
        timeoutMs: 2000,
      },
    });
    await server2.start();
    backendServers.push(server2);
    const base2 = `http://127.0.0.1:${server2.address.port}`;

    const listResponse = await fetch(`${base2}/api/v1/knowledge/documents?userId=alice`, { headers });
    expect(listResponse.status).toBe(200);
    const listBody = await listResponse.json() as { documents: Array<{ title: string; id: string }> };
    expect(listBody.documents).toHaveLength(1);
    expect(listBody.documents[0].title).toBe('Restart Test');
    const documentId = listBody.documents[0].id;

    const searchResponse = await fetch(`${base2}/api/v1/knowledge/search?userId=alice`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ query: 'Persisted knowledge doc', topK: 5 }),
    });
    expect(searchResponse.status).toBe(200);
    const searchBody = await searchResponse.json() as { results: unknown[] };
    expect(searchBody.results.length).toBeGreaterThan(0);

    await server2.stop();
  });
});
