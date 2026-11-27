import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type Server } from 'node:http';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createVercelHandler } from '../../src/vercel_handler.js';

const tempDirs: string[] = [];
let httpServer: Server | undefined;
let baseUrl = '';

function root(...segments: string[]): string {
  return resolve(__dirname, '..', '..', ...segments);
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

beforeAll(async () => {
  // Generate dist + public outputs deterministically for parity checks.
  execFileSync(process.execPath, [root('scripts', 'copy-web.cjs')], { stdio: 'inherit' });
  const dataDir = await mkdtemp(join(tmpdir(), 'nox-vercel-'));
  tempDirs.push(dataDir);
  const handler = createVercelHandler({ dataDir });
  httpServer = createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((resolve) => httpServer!.listen(0, '127.0.0.1', () => resolve()));
  const address = httpServer.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  if (httpServer) await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

// ── 1. Live handler (no listening port inside the handler) ────────────────

describe('createVercelHandler', () => {
  it('GET /healthz -> 200', async () => {
    const res = await fetch(`${baseUrl}/healthz`);
    expect(res.status).toBe(200);
    const body = await res.json() as { status: string };
    expect(body.status).toBe('ok');
  });

  it('GET /readyz -> 200 with skillsLoaded 10', async () => {
    const res = await fetch(`${baseUrl}/readyz`);
    expect(res.status).toBe(200);
    const body = await res.json() as { ready: boolean; skillsLoaded: number };
    expect(body.ready).toBe(true);
    expect(body.skillsLoaded).toBe(10);
  });

  it('GET /api/v1/platform/providers -> 200 with providers', async () => {
    const res = await fetch(`${baseUrl}/api/v1/platform/providers`);
    expect(res.status).toBe(200);
    const body = await res.json() as { providers: unknown[] };
    expect(Array.isArray(body.providers)).toBe(true);
  });

  it('POST /api/v1/studio/jobs (offline document) -> 202', async () => {
    const res = await fetch(`${baseUrl}/api/v1/studio/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Nox-User-Id': 'vercel-user' },
      body: JSON.stringify({ prompt: 'Render a tiny document', mediaType: 'document' }),
    });
    expect(res.status).toBe(202);
  });

  it('restores the original path from __nox_path after a Vercel rewrite -> 200', async () => {
    // Vercel rewrites replace req.url with the destination (/api/index.js). The
    // handler must read the true path from __nox_path so /healthz stays a probe
    // and is not mistaken for a token-protected /api/* route.
    const res = await fetch(`${baseUrl}/api/index.js?__nox_path=/healthz`);
    expect(res.status).toBe(200);
    const body = await res.json() as { status: string };
    expect(body.status).toBe('ok');
  });
});

// ── 2. Landing page static assertions ─────────────────────────────────────

describe('src/web/landing.html', () => {
  const html = readFileSync(root('src', 'web', 'landing.html'), 'utf8');

  it('has zero innerHTML / onclick sinks and links to /app', () => {
    for (const sink of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write']) {
      expect(html.includes(sink)).toBe(false);
    }
    expect(/onclick=/i.test(html)).toBe(false);
    expect(html).toContain('href="/app"');
  });

  it('uses the steel-blue palette with zero purple/violet', () => {
    expect(html.toLowerCase()).toContain('#3a7ca5');
    expect(/purple|violet|rebeccapurple|#8b5cf6|#a855f7|#7c3aed/i.test(html)).toBe(false);
  });
});

// ── 3. vercel.json assertions ─────────────────────────────────────────────

describe('vercel.json', () => {
  const config = JSON.parse(readFileSync(root('vercel.json'), 'utf8')) as {
    buildCommand: string;
    outputDirectory: string;
    functions: Record<string, { includeFiles: string; maxDuration: number }>;
    rewrites: Array<{ source: string; destination: string }>;
    headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
  };

  it('builds from public with the serverless function bundle', () => {
    expect(config.outputDirectory).toBe('public');
    expect(config.buildCommand).toContain('npm run build');
    const fn = config.functions['api/index.js'];
    expect(fn).toBeDefined();
    expect(fn.includeFiles).toContain('dist/**');
    expect(fn.includeFiles).toContain('skills/**');
  });

  it('rewrites api/v1/health/ready/app and sets security headers', () => {
    const sources = config.rewrites.map((r) => r.source);
    expect(sources).toContain('/api/(.*)');
    expect(sources).toContain('/v1/(.*)');
    expect(sources).toContain('/healthz');
    expect(sources).toContain('/readyz');
    expect(sources).toContain('/app');
    const keys = (config.headers[0]?.headers ?? []).map((h) => h.key);
    expect(keys).toContain('X-Content-Type-Options');
    expect(keys).toContain('X-Frame-Options');
    expect(keys).toContain('Referrer-Policy');
    expect(keys).toContain('Permissions-Policy');
  });
});

// ── 4. Build output parity ────────────────────────────────────────────────

describe('build output parity', () => {
  it('public/index.html matches src/web/landing.html', () => {
    expect(existsSync(root('public', 'index.html'))).toBe(true);
    expect(sha256(root('public', 'index.html'))).toBe(sha256(root('src', 'web', 'landing.html')));
  });

  it('public/app/index.html matches src/web/index.html', () => {
    expect(existsSync(root('public', 'app', 'index.html'))).toBe(true);
    expect(sha256(root('public', 'app', 'index.html'))).toBe(sha256(root('src', 'web', 'index.html')));
  });

  it('dist/src/web/index.html matches src/web/index.html', () => {
    expect(sha256(root('dist', 'src', 'web', 'index.html'))).toBe(sha256(root('src', 'web', 'index.html')));
  });
});

// ── 5. Regression: serverless entry + static root routing ─────────────────

describe('serverless entry regression', () => {
  const serverSource = readFileSync(root('src', 'server.ts'), 'utf8');

  it('src/server.ts default-exports a request handler (fixes FUNCTION_INVOCATION_FAILED)', () => {
    expect(/export\s+default\s+async\s+function\s+handler/.test(serverSource)).toBe(true);
  });

  it('vercel.json serves / statically and never rewrites / into the function', () => {
    const config = JSON.parse(readFileSync(root('vercel.json'), 'utf8')) as {
      rewrites: Array<{ source: string; destination: string }>;
    };
    const rootRewrite = config.rewrites.find((r) => r.source === '/');
    expect(rootRewrite).toBeDefined();
    expect(rootRewrite?.destination).toBe('/index.html');
    expect(rootRewrite?.destination).not.toContain('api/index.js');
    for (const rewrite of config.rewrites) {
      expect(rewrite.destination).not.toMatch(/__nox_path=\/($|&)/);
    }
  });

  it('forwards the original path for api/v1/health/ready rewrites', () => {
    const config = JSON.parse(readFileSync(root('vercel.json'), 'utf8')) as {
      rewrites: Array<{ source: string; destination: string }>;
    };
    const bySource = new Map(config.rewrites.map((r) => [r.source, r.destination]));
    expect(bySource.get('/healthz')).toContain('__nox_path=/healthz');
    expect(bySource.get('/readyz')).toContain('__nox_path=/readyz');
    expect(bySource.get('/api/(.*)')).toContain('__nox_path=/api/$1');
    expect(bySource.get('/v1/(.*)')).toContain('__nox_path=/v1/$1');
  });
});

// ── 6. Regression: __nox_path normalization + serverless studio settlement ─

describe('__nox_path normalization (live handler)', () => {
  it('preserves other query params after restoring __nox_path', async () => {
    const res = await fetch(`${baseUrl}/api/index.js?__nox_path=/api/v1/labs/audit&limit=10`);
    expect(res.status).toBe(200);
  });

  it('rejects protocol-relative __nox_path with 400', async () => {
    const res = await fetch(`${baseUrl}/api/index.js?__nox_path=//evil.com/x`);
    expect(res.status).toBe(400);
  });

  it('rejects absolute-URL __nox_path with 400', async () => {
    const res = await fetch(`${baseUrl}/api/index.js?__nox_path=http://evil.com`);
    expect(res.status).toBe(400);
  });
});

describe('serverless studio settlement (VERCEL=1)', () => {
  const previousVercel = process.env.VERCEL;
  let syncServer: Server | undefined;
  let syncBase = '';
  const dirs: string[] = [];

  beforeAll(async () => {
    process.env.VERCEL = '1';
    const dataDir = await mkdtemp(join(tmpdir(), 'nox-vercel-sync-'));
    dirs.push(dataDir);
    const handler = createVercelHandler({ dataDir });
    syncServer = createServer((req, res) => {
      void handler(req, res);
    });
    await new Promise<void>((resolve) => syncServer!.listen(0, '127.0.0.1', () => resolve()));
    const address = syncServer.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    syncBase = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    if (syncServer) await new Promise<void>((resolve) => syncServer!.close(() => resolve()));
    for (const dir of dirs) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    if (previousVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previousVercel;
  });

  it('POST document job settles as completed with an outputAssetId (no freeze)', async () => {
    const res = await fetch(`${syncBase}/api/v1/studio/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Nox-User-Id': 'sync-user' },
      body: JSON.stringify({ prompt: 'Settle a tiny document', mediaType: 'document' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { job: { status: string; assetId?: string } };
    expect(body.job.status).toBe('completed');
    expect(typeof body.job.assetId).toBe('string');
    expect(body.job.assetId!.length).toBeGreaterThan(0);
  });
});