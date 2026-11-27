import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NoxServer } from '../../src/server.js';
import { safeBinaryFetch, BinaryFetchTooLargeError } from '../../src/modules/studio_pipeline/safe_binary_fetch.js';
import { SecurityError } from '../../src/modules/security_guard/errors.js';
import {
  VideoStudioAdapter,
  Studio3DAdapter,
  OpenAiCompatibleVideoAdapter,
  OpenAiCompatible3DAdapter,
} from '../../src/modules/studio_pipeline/adapters/index.js';
import type { DnsLookupResult } from '../../src/modules/tool_gateway/safe_http_fetch.js';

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
  const directory = await mkdtemp(join(tmpdir(), 'nox-studio-http-'));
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

function makeDnsResolver(ips: string[]): (hostname: string, opts?: { all?: boolean }) => Promise<DnsLookupResult[]> {
  return async (): Promise<DnsLookupResult[]> => {
    return ips.map((ip, i) => ({ address: ip, family: i === 0 ? 4 : 6 }));
  };
}

function makeResponse(status: number, headers: Record<string, string>, body: string | Uint8Array): Response {
  return new Response(body, { status, headers });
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

describe('Studio safeBinaryFetch', () => {
  it('downloads valid public bytes cleanly', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    const httpTransport = async (): Promise<Response> => {
      return makeResponse(200, { 'content-type': 'image/png' }, bytes);
    };
    const result = await safeBinaryFetch('https://cdn.example/image.png', {
      dnsResolver: makeDnsResolver(['93.184.216.34']),
      httpTransport,
    });
    expect(result.contentType).toBe('image/png');
    expect(Array.from(result.data)).toEqual(Array.from(bytes));
  });

  it('blocks DNS rebinding to 127.0.0.1', async () => {
    await expect(
      safeBinaryFetch('https://evil.example/file', {
        dnsResolver: makeDnsResolver(['127.0.0.1']),
        httpTransport: async () => {
          throw new Error('transport should not be called');
        },
      }),
    ).rejects.toThrow(SecurityError);
  });

  it('blocks DNS rebinding to 169.254.169.254', async () => {
    await expect(
      safeBinaryFetch('https://evil.example/meta', {
        dnsResolver: makeDnsResolver(['169.254.169.254']),
        httpTransport: async () => {
          throw new Error('transport should not be called');
        },
      }),
    ).rejects.toThrow(SecurityError);
  });

  it('blocks a 302 redirect into a private IP', async () => {
    let calls = 0;
    const httpTransport = async (): Promise<Response> => {
      calls++;
      return makeResponse(302, { location: 'http://169.254.169.254/latest/meta-data/' }, '');
    };
    await expect(
      safeBinaryFetch('https://safe.example/go', {
        dnsResolver: makeDnsResolver(['93.184.216.34']),
        httpTransport,
      }),
    ).rejects.toThrow(SecurityError);
    expect(calls).toBe(1);
  });

  it('rejects oversized payloads beyond maxBytes', async () => {
    const httpTransport = async (): Promise<Response> => {
      return makeResponse(200, { 'content-type': 'image/png' }, new Uint8Array(2048));
    };
    await expect(
      safeBinaryFetch('https://cdn.example/big.png', {
        dnsResolver: makeDnsResolver(['93.184.216.34']),
        httpTransport,
        maxBytes: 1024,
      }),
    ).rejects.toThrow(BinaryFetchTooLargeError);
  });

  it('rejects http (non-https) URLs', async () => {
    await expect(safeBinaryFetch('http://example.com/file')).rejects.toThrow(SecurityError);
  });
});

describe('Video async adapter', () => {
  function videoFetch(script: Array<{ status: number; body: Record<string, unknown> }>) {
    let i = 0;
    return async (url: string, init?: RequestInit): Promise<Response> => {
      const method = init?.method ?? 'GET';
      if (method === 'POST' && url.endsWith('/v1/videos/generations')) {
        return makeResponse(200, { 'content-type': 'application/json' }, JSON.stringify({ id: 'vid_1', status: 'queued' }));
      }
      if (url.endsWith('/v1/videos/vid_1')) {
        const step = script[Math.min(i, script.length - 1)];
        i++;
        return makeResponse(200, { 'content-type': 'application/json' }, JSON.stringify(step.body));
      }
      throw new Error(`Unexpected url: ${url}`);
    };
  }

  it('is unconfigured without env and throws ProviderNotConfiguredError', async () => {
    delete process.env.NOX_VIDEO_BASE_URL;
    delete process.env.NOX_VIDEO_MODEL;
    delete process.env.NOX_VIDEO_API_KEY;
    const adapter = new OpenAiCompatibleVideoAdapter();
    expect(adapter.configured).toBe(false);
    await expect(adapter.generate({ id: 'j', mediaType: 'video', status: 'running', prompt: 'x', parameters: {}, progress: 0, createdAt: new Date().toISOString() })).rejects.toThrow('not configured');
  });

  it('polls running then completed (b64_json) and emits progress', async () => {
    backupEnv('NOX_VIDEO_BASE_URL');
    backupEnv('NOX_VIDEO_MODEL');
    backupEnv('NOX_VIDEO_API_KEY');
    process.env.NOX_VIDEO_BASE_URL = 'https://video.example';
    process.env.NOX_VIDEO_MODEL = 'vid-model';
    process.env.NOX_VIDEO_API_KEY = 'vid-key';
    try {
      const adapter = new OpenAiCompatibleVideoAdapter();
      expect(adapter.configured).toBe(true);
      expect(adapter.licenseInfo?.licenseId).toBe('Commercial-Capped');

      const progress: number[] = [];
      const fetchFn = videoFetch([
        { status: 200, body: { status: 'running' } },
        { status: 200, body: { status: 'completed', b64_json: Buffer.from('MP4DATA').toString('base64') } },
      ]);

      const result = await adapter.generate(
        { id: 'j', mediaType: 'video', status: 'running', prompt: 'a cat', parameters: {}, progress: 0, createdAt: new Date().toISOString() },
        { fetch: fetchFn as unknown as typeof fetch, pollIntervalMs: 5, timeoutMs: 2000, onProgress: (p) => progress.push(p) },
      );
      expect(Buffer.from(result.content as Uint8Array).toString()).toBe('MP4DATA');
      expect(result.mimeType).toBe('video/mp4');
      expect(progress).toContain(10);
      expect(progress).toContain(90);
    } finally {
      restoreEnv();
    }
  });

  it('aborts cleanly via AbortSignal during polling', async () => {
    backupEnv('NOX_VIDEO_BASE_URL');
    backupEnv('NOX_VIDEO_MODEL');
    backupEnv('NOX_VIDEO_API_KEY');
    process.env.NOX_VIDEO_BASE_URL = 'https://video.example';
    process.env.NOX_VIDEO_MODEL = 'vid-model';
    process.env.NOX_VIDEO_API_KEY = 'vid-key';
    try {
      const adapter = new OpenAiCompatibleVideoAdapter();
      const controller = new AbortController();
      const fetchFn = videoFetch([
        { status: 200, body: { status: 'running' } },
        { status: 200, body: { status: 'running' } },
      ]);
      const promise = adapter.generate(
        { id: 'j', mediaType: 'video', status: 'running', prompt: 'a cat', parameters: {}, progress: 0, createdAt: new Date().toISOString() },
        { fetch: fetchFn as unknown as typeof fetch, pollIntervalMs: 20, timeoutMs: 5000, abortSignal: controller.signal },
      );
      setTimeout(() => controller.abort(), 10);
      await expect(promise).rejects.toThrow(/abort/i);
    } finally {
      restoreEnv();
    }
  });
});

describe('3D async adapter', () => {
  it('is unconfigured without env and throws ProviderNotConfiguredError', async () => {
    delete process.env.NOX_3D_BASE_URL;
    delete process.env.NOX_3D_MODEL;
    delete process.env.NOX_3D_API_KEY;
    const adapter = new OpenAiCompatible3DAdapter();
    expect(adapter.configured).toBe(false);
    await expect(adapter.generate({ id: 'j', mediaType: '3d', status: 'running', prompt: 'x', parameters: {}, progress: 0, createdAt: new Date().toISOString() })).rejects.toThrow('not configured');
  });

  it('polls running then completed (b64_json) and emits progress', async () => {
    backupEnv('NOX_3D_BASE_URL');
    backupEnv('NOX_3D_MODEL');
    backupEnv('NOX_3D_API_KEY');
    process.env.NOX_3D_BASE_URL = 'https://3d.example';
    process.env.NOX_3D_MODEL = '3d-model';
    process.env.NOX_3D_API_KEY = '3d-key';
    try {
      const adapter = new OpenAiCompatible3DAdapter();
      expect(adapter.configured).toBe(true);
      expect(adapter.licenseInfo?.licenseId).toBe('MIT');

      let pollIndex = 0;
      const fetchFn = async (url: string, init?: RequestInit): Promise<Response> => {
        const method = init?.method ?? 'GET';
        if (method === 'POST' && url.endsWith('/v1/models/generations')) {
          return makeResponse(200, { 'content-type': 'application/json' }, JSON.stringify({ id: 'mdl_1', status: 'queued' }));
        }
        if (url.endsWith('/v1/models/mdl_1')) {
          pollIndex++;
          if (pollIndex === 1) {
            return makeResponse(200, { 'content-type': 'application/json' }, JSON.stringify({ status: 'running' }));
          }
          return makeResponse(200, { 'content-type': 'application/json' }, JSON.stringify({ status: 'completed', b64_json: Buffer.from('GLBDATA').toString('base64') }));
        }
        throw new Error(`Unexpected url: ${url}`);
      };

      const progress: number[] = [];
      const result = await adapter.generate(
        { id: 'j', mediaType: '3d', status: 'running', prompt: 'a chair', parameters: {}, progress: 0, createdAt: new Date().toISOString() },
        { fetch: fetchFn as unknown as typeof fetch, pollIntervalMs: 5, timeoutMs: 2000, onProgress: (p) => progress.push(p) },
      );
      expect(Buffer.from(result.content as Uint8Array).toString()).toBe('GLBDATA');
      expect(result.mimeType).toBe('model/gltf-binary');
      expect(progress).toContain(10);
      expect(progress).toContain(90);
    } finally {
      restoreEnv();
    }
  });

  it('is exported as Studio3DAdapter alias', () => {
    expect(Studio3DAdapter).toBe(OpenAiCompatible3DAdapter);
    expect(VideoStudioAdapter).toBe(OpenAiCompatibleVideoAdapter);
  });
});

describe('Studio HTTP surface', () => {
  it('returns studio adapters status without secrets', async () => {
    delete process.env.NOX_AUTH_MODE;
    const server = await startBackend();
    const base = `http://127.0.0.1:${server.address.port}`;
    const token = await getToken(server);
    const userHeaders = { ...authHeaders(token), 'X-Nox-User-Id': 'alice' };

    const statusResponse = await fetch(`${base}/api/v1/platform/status?userId=alice`, { headers: userHeaders });
    expect(statusResponse.status).toBe(200);
    const statusBody = await statusResponse.json() as { studioReady: boolean; studioAdapters: Array<{ mediaType: string; configured: boolean; licenseInfo?: unknown }> };
    expect(statusBody.studioReady).toBe(true);
    expect(statusBody.studioAdapters.length).toBe(5);
    for (const adapter of statusBody.studioAdapters) {
      expect(typeof adapter.configured).toBe('boolean');
      expect(adapter.licenseInfo).toBeDefined();
    }
    const serialized = JSON.stringify(statusBody);
    expect(serialized).not.toMatch(/api[_-]?key/i);
    expect(serialized).not.toMatch(/[A-Za-z]:\\\\/);

    const adaptersResponse = await fetch(`${base}/api/v1/studio/adapters?userId=alice`, { headers: userHeaders });
    expect(adaptersResponse.status).toBe(200);
    const adaptersBody = await adaptersResponse.json() as { adapters: Array<{ mediaType: string; configured: boolean }> };
    expect(adaptersBody.adapters.length).toBe(5);
  });

  it('returns 400 for studio job creation without prompt', async () => {
    delete process.env.NOX_AUTH_MODE;
    const server = await startBackend();
    const token = await getToken(server);
    const response = await fetch(`http://127.0.0.1:${server.address.port}/api/v1/studio/jobs?userId=alice`, {
      method: 'POST',
      headers: { ...authHeaders(token), 'X-Nox-User-Id': 'alice' },
      body: JSON.stringify({ mediaType: 'document', parameters: { format: 'markdown' } }),
    });
    expect(response.status).toBe(400);
  });

  it('runs a document studio job to completion and serves the asset', async () => {
    delete process.env.NOX_AUTH_MODE;
    const server = await startBackend();
    const token = await getToken(server);
    const base = `http://127.0.0.1:${server.address.port}`;
    const userHeaders = { ...authHeaders(token), 'X-Nox-User-Id': 'alice' };

    const createResponse = await fetch(`${base}/api/v1/studio/jobs?userId=alice`, {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ prompt: 'A test document', mediaType: 'document', parameters: { format: 'markdown', title: 'Test' } }),
    });
    expect(createResponse.status).toBe(202);
    const createBody = await createResponse.json() as { job: { id: string; status: string } };
    expect(createBody.job.status).toBe('queued');
    const jobId = createBody.job.id;

    let job: { status: string; assetId?: string } | undefined;
    for (let i = 0; i < 40; i++) {
      const statusResponse = await fetch(`${base}/api/v1/studio/jobs/${encodeURIComponent(jobId)}?userId=alice`, { headers: userHeaders });
      const statusBody = await statusResponse.json() as { job: { status: string; assetId?: string } };
      job = statusBody.job;
      if (job.status === 'completed' || job.status === 'failed') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(job?.status).toBe('completed');
    expect(job?.assetId).toBeTruthy();

    const assetResponse = await fetch(`${base}/api/v1/studio/assets/${encodeURIComponent(job!.assetId!)}?userId=alice`);
    expect(assetResponse.status).toBe(200);
    expect(assetResponse.headers.get('x-content-type-options')).toBe('nosniff');
    const assetText = await assetResponse.text();
    expect(assetText).toContain('# Test');

    const deleteResponse = await fetch(`${base}/api/v1/studio/assets/${encodeURIComponent(job!.assetId!)}?userId=alice`, {
      method: 'DELETE',
      headers: userHeaders,
    });
    expect(deleteResponse.status).toBe(200);
  });

  it('serves HTML documents escaped with attachment disposition and sandbox CSP', async () => {
    delete process.env.NOX_AUTH_MODE;
    const server = await startBackend();
    const token = await getToken(server);
    const base = `http://127.0.0.1:${server.address.port}`;
    const userHeaders = { ...authHeaders(token), 'X-Nox-User-Id': 'alice' };

    const createResponse = await fetch(`${base}/api/v1/studio/jobs?userId=alice`, {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({
        prompt: '<script>alert(1)</script> hello',
        mediaType: 'document',
        parameters: { format: 'html', title: 'Safe' },
      }),
    });
    expect(createResponse.status).toBe(202);
    const createBody = await createResponse.json() as { job: { id: string } };
    const jobId = createBody.job.id;

    let job: { status: string; assetId?: string } | undefined;
    for (let i = 0; i < 40; i++) {
      const statusResponse = await fetch(`${base}/api/v1/studio/jobs/${encodeURIComponent(jobId)}?userId=alice`, { headers: userHeaders });
      const statusBody = await statusResponse.json() as { job: { status: string; assetId?: string } };
      job = statusBody.job;
      if (job.status === 'completed' || job.status === 'failed') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(job?.status).toBe('completed');

    const assetResponse = await fetch(`${base}/api/v1/studio/assets/${encodeURIComponent(job!.assetId!)}?userId=alice`);
    expect(assetResponse.status).toBe(200);
    expect(assetResponse.headers.get('content-type')).toContain('text/html');
    expect(assetResponse.headers.get('content-disposition')).toBe('attachment');
    expect(assetResponse.headers.get('content-security-policy')).toBe('sandbox');
    expect(assetResponse.headers.get('x-content-type-options')).toBe('nosniff');
    const content = await assetResponse.text();
    expect(content).not.toContain('<script>alert(1)</script>');
    expect(content).toContain('&lt;script&gt;');
  });

  it('returns identical 404 for cross-user job reads', async () => {
    delete process.env.NOX_AUTH_MODE;
    const server = await startBackend();
    const token = await getToken(server);
    const base = `http://127.0.0.1:${server.address.port}`;
    const aliceHeaders = { ...authHeaders(token), 'X-Nox-User-Id': 'alice' };
    const bobHeaders = { ...authHeaders(token), 'X-Nox-User-Id': 'bob' };

    const createResponse = await fetch(`${base}/api/v1/studio/jobs?userId=alice`, {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({ prompt: 'secret doc', mediaType: 'document', parameters: { format: 'markdown' } }),
    });
    expect(createResponse.status).toBe(202);
    const createBody = await createResponse.json() as { job: { id: string } };
    const jobId = createBody.job.id;
    await new Promise((r) => setTimeout(r, 300));

    const bobJobResponse = await fetch(`${base}/api/v1/studio/jobs/${encodeURIComponent(jobId)}?userId=bob`, { headers: bobHeaders });
    expect(bobJobResponse.status).toBe(404);

    const aliceJobResponse = await fetch(`${base}/api/v1/studio/jobs/${encodeURIComponent(jobId)}?userId=alice`, { headers: aliceHeaders });
    expect(aliceJobResponse.status).toBe(200);
  });

  it('requires auth for studio routes in token mode', async () => {
    backupEnv('NOX_AUTH_MODE');
    process.env.NOX_AUTH_MODE = 'token';
    try {
      const server = await startBackend();
      const response = await fetch(`http://127.0.0.1:${server.address.port}/api/v1/studio/adapters`, {
        headers: { Authorization: 'Bearer wrong-token' },
      });
      expect(response.status).toBe(401);
    } finally {
      restoreEnv();
    }
  });

  it('returns 503 PROVIDER_NOT_CONFIGURED for unconfigured studio providers', async () => {
    delete process.env.NOX_AUTH_MODE;
    delete process.env.NOX_IMAGE_BASE_URL;
    delete process.env.NOX_AUDIO_BASE_URL;
    delete process.env.NOX_VIDEO_BASE_URL;
    const server = await startBackend();
    const token = await getToken(server);
    const base = `http://127.0.0.1:${server.address.port}`;
    const userHeaders = { ...authHeaders(token), 'X-Nox-User-Id': 'alice' };

    const imagesResponse = await fetch(`${base}/v1/images/generations?userId=alice`, {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ prompt: 'a cat' }),
    });
    expect(imagesResponse.status).toBe(503);
    const imagesBody = await imagesResponse.json() as { error: { code: string } };
    expect(imagesBody.error.code).toBe('PROVIDER_NOT_CONFIGURED');

    const audioResponse = await fetch(`${base}/v1/audio/speech?userId=alice`, {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ input: 'hello' }),
    });
    expect(audioResponse.status).toBe(503);

    const videoResponse = await fetch(`${base}/v1/videos/generations?userId=alice`, {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ prompt: 'a cat' }),
    });
    expect(videoResponse.status).toBe(503);
    const videoBody = await videoResponse.json() as { error: { code: string } };
    expect(videoBody.error.code).toBe('PROVIDER_NOT_CONFIGURED');
  });
});