import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SqliteDriver } from '../../src/modules/memory_system/sqlite_driver.js';
import { NoxServer } from '../../src/server.js';
import { createVercelHandler } from '../../src/vercel_handler.js';

describe('Vercel serverless regression fixes', () => {
  it('SqliteDriver.open() automatically creates non-existent parent directories for file mode', () => {
    const tempBase = join(tmpdir(), `nox-sqlite-mkdir-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const dbPath = join(tempBase, 'nested', 'sub', 'noxxin.db');
    const driver = new SqliteDriver({ mode: 'file', dbPath });
    try {
      driver.open();
      expect(existsSync(dbPath)).toBe(true);
    } finally {
      driver.close();
      rm(tempBase, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('NoxServer /readyz and /app routes succeed when dataDirectory parent does not pre-exist', async () => {
    const tempBase = await mkdtemp(join(tmpdir(), 'nox-vercel-cold-'));
    const nestedDataDir = join(tempBase, 'nonexistent', 'nox-data');
    const noxServer = new NoxServer({ dataDirectory: nestedDataDir, port: 0 });
    const httpServer = createServer((req, res) => {
      void noxServer.handleNodeRequest(req, res);
    });
    await new Promise<void>((resolvePromise) => httpServer.listen(0, '127.0.0.1', resolvePromise));
    const address = httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP port');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      const readyRes = await fetch(`${baseUrl}/api/index.js?__nox_path=/readyz`);
      expect(readyRes.status).toBe(200);
      const body = (await readyRes.json()) as { ready: boolean; skillsLoaded: number };
      expect(body.ready).toBe(true);
      expect(body.skillsLoaded).toBe(10);

      for (const path of ['/app', '/app/', '/app/index.html']) {
        const appRes = await fetch(`${baseUrl}${path}`);
        expect(appRes.status).toBe(200);
        expect(appRes.headers.get('content-type')).toContain('text/html');
      }
    } finally {
      try {
        (await noxServer.ensurePlatform()).close();
      } catch {
        // Ignore if platform was not initialized
      }
      await noxServer.stop();
      await new Promise<void>((resolvePromise, rejectPromise) => {
        httpServer.close((err) => (err ? rejectPromise(err) : resolvePromise()));
      });
      await rm(tempBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('api/index.js entrypoint exports an async request handler and createVercelHandler routes /app and /readyz', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const apiHandler = require(resolve(process.cwd(), 'api', 'index.js')) as unknown;
    expect(typeof apiHandler).toBe('function');

    const tempBase = await mkdtemp(join(tmpdir(), 'nox-vercel-fn-'));
    const nestedDataDir = join(tempBase, 'cold-start', 'nox-data');
    const handler = createVercelHandler({ dataDir: nestedDataDir });
    const httpServer = createServer((req, res) => {
      void handler(req, res);
    });
    await new Promise<void>((resolvePromise) => httpServer.listen(0, '127.0.0.1', resolvePromise));
    const address = httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP port');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      const readyRes = await fetch(`${baseUrl}/api/index.js?__nox_path=/readyz`);
      expect(readyRes.status).toBe(200);
      const appRes = await fetch(`${baseUrl}/app/index.html`);
      expect(appRes.status).toBe(200);
    } finally {
      await new Promise<void>((resolvePromise, rejectPromise) => {
        httpServer.close((err) => (err ? rejectPromise(err) : resolvePromise()));
      });
      await rm(tempBase, { recursive: true, force: true }).catch(() => {});
    }
  });
});
