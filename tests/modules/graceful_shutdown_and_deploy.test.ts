import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { NoxServer } from '../../src/server.js';
import { createNoxPlatform } from '../../src/modules/platform.js';
import { StudioWorkerRunner } from '../../src/modules/studio_pipeline/runner.js';
import { InMemoryStudioAssetStore } from '../../src/modules/studio_pipeline/asset_store.js';
import {
  validateStartupConfig,
  assertStartupConfig,
  StartupSecurityError,
} from '../../src/modules/security_guard/startup_check.js';
import type { StudioAdapter } from '../../src/modules/studio_pipeline/types.js';

const servers: NoxServer[] = [];
const tempDirs: string[] = [];
const envBackup: Record<string, string | undefined> = {};

function backupEnv(key: string): void { envBackup[key] = process.env[key]; }
function restoreEnv(): void {
  for (const [key, value] of Object.entries(envBackup)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

async function newDataDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'nox-4c-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => { restoreEnv(); });
afterAll(async () => {
  for (const s of servers) await s.stop().catch(() => undefined);
  for (const d of tempDirs) await rm(d, { recursive: true, force: true }).catch(() => undefined);
  restoreEnv();
});

// ── 1. Studio Runner Shutdown Drain & Timeout Abort ───────────────────────

function makeSlowAdapter(delayMs: number): StudioAdapter {
  return {
    id: 'slow', kind: 'mock', capabilities: ['image'],
    generate: async (_job: unknown, opts: { abortSignal: AbortSignal }) => {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, delayMs);
        opts.abortSignal.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(new Error('aborted'));
        });
      });
      return { content: 'done', mimeType: 'text/plain' };
    },
  } as unknown as StudioAdapter;
}

function makeFastAdapter(): StudioAdapter {
  return {
    id: 'fast', kind: 'mock', capabilities: ['image'],
    generate: async () => ({ content: 'quick', mimeType: 'text/plain' }),
  } as unknown as StudioAdapter;
}

function makeRunner(adapter: StudioAdapter): StudioWorkerRunner {
  return new StudioWorkerRunner({
    adapters: { image: adapter, video: adapter, audio: adapter, '3d': adapter, document: adapter },
    assetStore: new InMemoryStudioAssetStore(),
  });
}

describe('StudioWorkerRunner.shutdown', () => {
  it('drains a fast job before timeout', async () => {
    const runner = makeRunner(makeSlowAdapter(200));
    await runner.submit('u', 'p', 'image');
    // Job is still running (200ms); shutdown should drain it.
    const report = await runner.shutdown(5000);
    expect(report.drainedJobs).toBe(1);
    expect(report.abortedJobs).toBe(0);
    expect(report.timedOut).toBe(false);
  });

  it('aborts a slow job after short timeout', async () => {
    const runner = makeRunner(makeSlowAdapter(10000));
    await runner.submit('u', 'p', 'image');
    await new Promise<void>((r) => setTimeout(r, 50)); // let it start
    const report = await runner.shutdown(50);
    expect(report.abortedJobs).toBe(1);
    expect(report.timedOut).toBe(true);
  });

  it('resolves immediately with zero active jobs', async () => {
    const runner = makeRunner(makeFastAdapter());
    const report = await runner.shutdown(5000);
    expect(report).toEqual({ drainedJobs: 0, abortedJobs: 0, timedOut: false });
  });
});

// ── 2. Server Graceful Shutdown Lifecycle ─────────────────────────────────

describe('Server graceful shutdown', () => {
  it('readyz 200 before, 503 during/after, idempotent, 503 on studio POST', async () => {
    const dataDir = await newDataDir();
    const platform = await createNoxPlatform({ dataDir });
    const server = new NoxServer({ dataDirectory: dataDir, port: 0, platform, rateLimitConfig: { generalPerMin: 0, chatPerMin: 0, studioPerMin: 100 } });
    await server.start();
    servers.push(server);
    const base = `http://127.0.0.1:${server.address.port}`;

    // Before shutdown: readyz 200
    const ready1 = await fetch(`${base}/readyz`);
    expect(ready1.status).toBe(200);

    // Initiate shutdown with a long timeout so server stays up during checks.
    const shutdownPromise = server.gracefulShutdown(5000);

    // During shutdown: readyz 503 (server still listening, draining)
    const ready2 = await fetch(`${base}/readyz`);
    expect(ready2.status).toBe(503);
    const readyBody = await ready2.json() as Record<string, unknown>;
    expect(readyBody.ready).toBe(false);
    expect(readyBody.shuttingDown).toBe(true);

    // Studio POST during shutdown -> 503
    const studioRes = await fetch(`${base}/api/v1/studio/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Nox-User-Id': 'test' },
      body: JSON.stringify({ prompt: 'x', mediaType: 'image' }),
    });
    expect(studioRes.status).toBe(503);

    // Idempotent: second call returns same result without throwing
    const shutdownPromise2 = server.gracefulShutdown(5000);
    const [report1, report2] = await Promise.all([shutdownPromise, shutdownPromise2]);
    expect(report1).toEqual(report2);
    expect(report1.timedOut).toBe(false);
  });
});

// ── 3. Startup Production Guard ───────────────────────────────────────────

describe('validateStartupConfig / assertStartupConfig', () => {
  it('production + local mode -> warning (non-strict)', () => {
    backupEnv('NODE_ENV'); process.env.NODE_ENV = 'production';
    backupEnv('NOX_AUTH_MODE'); process.env.NOX_AUTH_MODE = 'local';
    backupEnv('NOX_STRICT_PROD'); delete process.env.NOX_STRICT_PROD;
    backupEnv('NOX_API_TOKENS'); delete process.env.NOX_API_TOKENS;
    backupEnv('NOX_ADMIN_TOKENS'); delete process.env.NOX_ADMIN_TOKENS;
    backupEnv('NOX_CORS_ORIGINS'); delete process.env.NOX_CORS_ORIGINS;
    const result = validateStartupConfig(process.env, {});
    expect(result.ok).toBe(true);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('strict prod + local mode -> throws StartupSecurityError', () => {
    backupEnv('NODE_ENV'); process.env.NODE_ENV = 'production';
    backupEnv('NOX_AUTH_MODE'); process.env.NOX_AUTH_MODE = 'local';
    backupEnv('NOX_STRICT_PROD'); process.env.NOX_STRICT_PROD = 'true';
    backupEnv('NOX_API_TOKENS'); delete process.env.NOX_API_TOKENS;
    expect(() => assertStartupConfig(process.env, {})).toThrow(StartupSecurityError);
  });

  it('strict prod + token mode + valid tokens + writable dataDir -> ok', async () => {
    const dir = await newDataDir();
    backupEnv('NODE_ENV'); process.env.NODE_ENV = 'production';
    backupEnv('NOX_AUTH_MODE'); process.env.NOX_AUTH_MODE = 'token';
    backupEnv('NOX_STRICT_PROD'); process.env.NOX_STRICT_PROD = 'true';
    backupEnv('NOX_API_TOKENS'); process.env.NOX_API_TOKENS = 'secret-token:alice';
    backupEnv('NOX_ADMIN_TOKENS'); process.env.NOX_ADMIN_TOKENS = 'admin-token:op';
    backupEnv('NOX_CORS_ORIGINS'); process.env.NOX_CORS_ORIGINS = 'https://app.example.com';
    const result = assertStartupConfig(process.env, { dataDir: dir });
    expect(result.ok).toBe(true);
    // Verify no secret values leaked.
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('secret-token');
    expect(serialized).not.toContain('admin-token');
  });

  it('no secrets leaked in warnings/errors', () => {
    backupEnv('NODE_ENV'); process.env.NODE_ENV = 'production';
    backupEnv('NOX_AUTH_MODE'); process.env.NOX_AUTH_MODE = 'local';
    backupEnv('NOX_STRICT_PROD'); process.env.NOX_STRICT_PROD = 'true';
    backupEnv('NOX_API_TOKENS'); process.env.NOX_API_TOKENS = 'super-secret-value';
    const result = validateStartupConfig(process.env, {});
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('super-secret-value');
  });
});

// ── 4. Deployment File Security Lint ──────────────────────────────────────

describe('Deployment file static assertions', () => {
  const root = process.cwd();

  it('Dockerfile: multi-stage, USER node, HEALTHCHECK /healthz, copies skills+dist, no secrets', async () => {
    const dockerfile = await readFile(join(root, 'Dockerfile'), 'utf8');
    expect(dockerfile).toMatch(/FROM\s+\S+\s+AS\s+/);
    expect(dockerfile).toContain('USER node');
    expect(dockerfile).toContain('HEALTHCHECK');
    expect(dockerfile).toContain('/healthz');
    expect(dockerfile).toMatch(/COPY.*skills/);
    expect(dockerfile).toMatch(/COPY.*dist/);
    expect(dockerfile).not.toMatch(/NOX_API_TOKENS\s*=\s*\S/);
    expect(dockerfile).not.toMatch(/NOX_ADMIN_TOKENS\s*=\s*\S/);
  });

  it('Dockerfile: foreground PID-1 CMD (server.js, not detached cli start)', async () => {
    const dockerfile = await readFile(join(root, 'Dockerfile'), 'utf8');
    expect(dockerfile).toMatch(/CMD\s+\[\s*"node",\s*"dist\/src\/server\.js"\s*\]/);
    expect(dockerfile).not.toMatch(/cli\.js"?\s*,\s*"start"/);
  });

  it('Dockerfile: NOX_HOST=0.0.0.0 bind env and /app/data owned before USER node', async () => {
    const dockerfile = await readFile(join(root, 'Dockerfile'), 'utf8');
    expect(dockerfile).toMatch(/ENV\s+NOX_HOST=0\.0\.0\.0/);
    // chown /app/data must appear before USER node.
    const chownIdx = dockerfile.search(/chown\s+-R\s+node:node\s+\/app\/data/);
    const userIdx = dockerfile.indexOf('USER node');
    expect(chownIdx).toBeGreaterThan(-1);
    expect(userIdx).toBeGreaterThan(-1);
    expect(chownIdx).toBeLessThan(userIdx);
  });

  it('docker-compose.yml: NOX_HOST=0.0.0.0 container bind', async () => {
    const compose = await readFile(join(root, 'docker-compose.yml'), 'utf8');
    expect(compose).toMatch(/NOX_HOST:\s*0\.0\.0\.0/);
  });

  it('.dockerignore: excludes .env, .nox-data, node_modules, .git, tests', async () => {
    const ignore = await readFile(join(root, '.dockerignore'), 'utf8');
    expect(ignore).toMatch(/\.env\b/);
    expect(ignore).toContain('.nox-data');
    expect(ignore).toContain('node_modules');
    expect(ignore).toContain('.git');
    expect(ignore).toContain('tests');
  });

  it('docker-compose.yml: nox-ai, volume, stop_grace_period, profiles searxng, no hardcoded tokens', async () => {
    const compose = await readFile(join(root, 'docker-compose.yml'), 'utf8');
    expect(compose).toContain('nox-ai');
    expect(compose).toContain('nox_data');
    expect(compose).toContain('stop_grace_period');
    expect(compose).toContain('profiles');
    expect(compose).toContain('searxng');
    expect(compose).not.toMatch(/NOX_API_TOKENS:\s*['"]?[a-zA-Z0-9]/);
    expect(compose).not.toMatch(/NOX_ADMIN_TOKENS:\s*['"]?[a-zA-Z0-9]/);
  });
});