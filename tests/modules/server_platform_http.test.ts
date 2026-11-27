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
  const directory = await mkdtemp(join(tmpdir(), 'nox-platform-'));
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

describe('platform HTTP surface (Phase 2B-1)', () => {
  it('reports auth mode in status', async () => {
    delete process.env.NOX_AUTH_MODE;
    const server = await startBackend();
    const token = await getToken(server);
    const response = await fetch(`http://127.0.0.1:${server.address.port}/api/v1/platform/status`, {
      headers: authHeaders(token),
    });
    expect(response.status).toBe(200);
    const body = await response.json() as { authMode: string };
    expect(['local', 'token']).toContain(body.authMode);
  });

  it('reports local auth mode when NOX_AUTH_MODE is not token', async () => {
    delete process.env.NOX_AUTH_MODE;
    const server = await startBackend();
    const token = await getToken(server);
    const response = await fetch(`http://127.0.0.1:${server.address.port}/api/v1/platform/status`, {
      headers: authHeaders(token),
    });
    expect(response.status).toBe(200);
    const body = await response.json() as { authMode: string };
    expect(body.authMode).toBe('local');
  });

  it('reports token auth mode when NOX_AUTH_MODE is token', async () => {
    backupEnv('NOX_AUTH_MODE');
    process.env.NOX_AUTH_MODE = 'token';
    try {
      const server = await startBackend();
      const token = await getToken(server);
      const response = await fetch(`http://127.0.0.1:${server.address.port}/api/v1/platform/status`, {
        headers: authHeaders(token),
      });
      expect(response.status).toBe(200);
      const body = await response.json() as { authMode: string };
      expect(body.authMode).toBe('token');
    } finally {
      restoreEnv();
    }
  });

  it('rejects memory list without userId in local mode', async () => {
    delete process.env.NOX_AUTH_MODE;
    const server = await startBackend();
    const token = await getToken(server);
    const response = await fetch(`http://127.0.0.1:${server.address.port}/api/v1/memory`, {
      headers: authHeaders(token),
    });
    expect(response.status).toBe(400);
  });

  it('lists memory records for an authenticated user in local mode', async () => {
    delete process.env.NOX_AUTH_MODE;
    const server = await startBackend();
    const base = `http://127.0.0.1:${server.address.port}`;
    const token = await getToken(server);
    const headers = authHeaders(token);

    const platform = (server as unknown as { platform: { memory: { upsert: (record: Record<string, unknown>) => void } } }).platform;
    platform.memory.upsert({ id: 'rec-1', userId: 'alice', scope: 'working', content: 'test memory', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });

    const response = await fetch(`${base}/api/v1/memory?userId=alice`, { headers });
    expect(response.status).toBe(200);
    const body = await response.json() as { records: Array<{ id: string }> };
    expect(body.records).toHaveLength(1);
    expect(body.records[0].id).toBe('rec-1');
  });

  it('returns 404 for cross-user memory delete to avoid ID enumeration', async () => {
    delete process.env.NOX_AUTH_MODE;
    const server = await startBackend();
    const base = `http://127.0.0.1:${server.address.port}`;
    const token = await getToken(server);
    // Resolve identity as 'bob' so cross-user delete of alice's record returns 404
    const headers = { ...authHeaders(token), 'X-Nox-User-Id': 'bob' };

    const platform = (server as unknown as { platform: { memory: { upsert: (record: Record<string, unknown>) => void } } }).platform;
    platform.memory.upsert({ id: 'rec-2', userId: 'alice', scope: 'working', content: 'alice secret', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });

    const response = await fetch(`${base}/api/v1/memory/rec-2`, {
      method: 'DELETE',
      headers,
    });
    expect(response.status).toBe(404);
  });

  it('enforces token identity mode and rejects unknown tokens', async () => {
    backupEnv('NOX_AUTH_MODE');
    backupEnv('NOX_API_TOKENS');
    process.env.NOX_AUTH_MODE = 'token';
    process.env.NOX_API_TOKENS = 'secret-1:carol';
    try {
      const server = await startBackend();
      const base = `http://127.0.0.1:${server.address.port}`;

      // Status: authMode reported (Bearer not checked for status endpoint)
      const status = await fetch(`${base}/api/v1/platform/status`, {
        headers: authHeaders(await getToken(server)),
      });
      const statusBody = await status.json() as { authMode: string };
      expect(statusBody.authMode).toBe('token');

      // Valid token works for memory list (using actual API token, not UI session token)
      const list = await fetch(`${base}/api/v1/memory?userId=carol`, {
        headers: { Authorization: 'Bearer secret-1', 'Content-Type': 'application/json' },
      });
      const listBody = await list.json() as { records: Array<{ id: string }> };
      expect(listBody.records).toBeInstanceOf(Array);

      // Unknown token rejected
      const invalid = await fetch(`${base}/api/v1/memory`, {
        method: 'POST',
        headers: { Authorization: 'Bearer wrong-token', 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: 'Should fail' }),
      });
      expect(invalid.status).toBe(401);
    } finally {
      restoreEnv();
    }
  });

  it('citation URL validation is applied to the web UI shell', async () => {
    delete process.env.NOX_AUTH_MODE;
    const server = await startBackend();
    const html = await (await fetch(`http://127.0.0.1:${server.address.port}/`)).text();
    expect(html).toContain('isSafeHttpUrl');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    // Citation anchors must not allow javascript: or data: URLs
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('href="data:');
  });

  it('other Phase 2A routes remain functional', async () => {
    delete process.env.NOX_AUTH_MODE;
    const server = await startBackend();
    const token = await getToken(server);
    const headers = authHeaders(token);

    const health = await fetch(`http://127.0.0.1:${server.address.port}/api/health`);
    expect(health.status).toBe(200);

    const models = await fetch(`http://127.0.0.1:${server.address.port}/api/models`, { headers });
    expect(models.status).toBe(200);

    const verify = await fetch(`http://127.0.0.1:${server.address.port}/api/verify`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Hello' }] }),
    });
    expect(verify.status).toBe(200);

    const settings = await fetch(`http://127.0.0.1:${server.address.port}/api/settings`, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        model: 'mock-model',
        remoteAllowed: false,
      }),
    });
    expect(settings.status).toBe(200);

    const convCreate = await fetch(`http://127.0.0.1:${server.address.port}/api/conversations`, {
      method: 'POST',
      headers: headers,
    });
    expect(convCreate.status).toBe(201);

    const convList = await fetch(`http://127.0.0.1:${server.address.port}/api/conversations`, { headers });
    expect(convList.status).toBe(200);

    const shutdown = await fetch(`http://127.0.0.1:${server.address.port}/api/shutdown`, {
      method: 'POST',
      headers: headers,
    });
    expect(shutdown.status).toBe(202);
  });
});