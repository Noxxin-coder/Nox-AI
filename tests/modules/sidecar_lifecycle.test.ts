import { describe, expect, it, afterAll, beforeAll } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { NoxServer } from '../../src/server.js';

const servers: NoxServer[] = [];
const dirs: string[] = [];
const children: ChildProcess[] = [];

async function startSidecarServer(): Promise<NoxServer> {
  const directory = await mkdtemp(join(tmpdir(), 'nox-sidecar-cors-'));
  dirs.push(directory);
  const server = new NoxServer({
    dataDirectory: directory,
    port: 0,
    host: '127.0.0.1',
    skipBrowserGuard: true,
    serverlessSync: false,
  });
  await server.start();
  servers.push(server);
  return server;
}

afterAll(async () => {
  for (const server of servers) {
    try { await server.stop(); } catch {}
  }
  for (const child of children) {
    try { child.kill(); } catch {}
  }
  for (const dir of dirs) {
    try { await rm(dir, { recursive: true, force: true }); } catch {}
  }
});

describe('sidecar CORS allowlist (WebView2 preflight)', () => {
  it('allows OPTIONS preflight from trusted Tauri origin with 204 + echo origin', async () => {
    const server = await startSidecarServer();
    const { port } = server.address;

    const resp = await fetch(`http://127.0.0.1:${port}/readyz`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://tauri.localhost',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'Authorization, Content-Type',
      },
    });
    expect(resp.status).toBe(204);
    expect(resp.headers.get('Access-Control-Allow-Origin')).toBe('http://tauri.localhost');
    expect(resp.headers.get('Access-Control-Allow-Methods')).toContain('GET');
    expect(resp.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');
  });

  it('allows OPTIONS preflight from https://tauri.localhost', async () => {
    const server = await startSidecarServer();
    const { port } = server.address;

    const resp = await fetch(`http://127.0.0.1:${port}/healthz`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://tauri.localhost',
        'Access-Control-Request-Method': 'GET',
      },
    });
    expect(resp.status).toBe(204);
    expect(resp.headers.get('Access-Control-Allow-Origin')).toBe('https://tauri.localhost');
  });

  it('allows OPTIONS preflight from http://localhost:1420 (Vite dev server)', async () => {
    const server = await startSidecarServer();
    const { port } = server.address;

    const resp = await fetch(`http://127.0.0.1:${port}/healthz`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:1420',
        'Access-Control-Request-Method': 'GET',
      },
    });
    expect(resp.status).toBe(204);
    expect(resp.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:1420');
  });

  it('allows OPTIONS preflight from http://127.0.0.1:1420', async () => {
    const server = await startSidecarServer();
    const { port } = server.address;

    const resp = await fetch(`http://127.0.0.1:${port}/healthz`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://127.0.0.1:1420',
        'Access-Control-Request-Method': 'GET',
      },
    });
    expect(resp.status).toBe(204);
    expect(resp.headers.get('Access-Control-Allow-Origin')).toBe('http://127.0.0.1:1420');
  });

  it('rejects OPTIONS preflight from untrusted origin — no Access-Control-Allow-Origin', async () => {
    const server = await startSidecarServer();
    const { port } = server.address;

    const resp = await fetch(`http://127.0.0.1:${port}/readyz`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://evil.example',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'Authorization',
      },
    });
    // Untrusted origin must NOT receive Access-Control-Allow-Origin
    expect(resp.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('never returns wildcard Access-Control-Allow-Origin', async () => {
    const server = await startSidecarServer();
    const { port } = server.address;

    const resp = await fetch(`http://127.0.0.1:${port}/healthz`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://tauri.localhost',
        'Access-Control-Request-Method': 'GET',
      },
    });
    const acao = resp.headers.get('Access-Control-Allow-Origin');
    expect(acao).not.toBe('*');
    expect(acao).toBe('http://tauri.localhost');
  });
});

describe('sidecar stdin EOF graceful shutdown', () => {
  it('exits cleanly with code 0 after stdin close', async () => {
    const entry = join(process.cwd(), 'dist', 'src', 'sidecar.js');
    // Skip if the TypeScript core has not been built yet.
    try {
      await import(entry);
    } catch {
      return; // test environment lacks built sidecar
    }

    const directory = await mkdtemp(join(tmpdir(), 'nox-sidecar-shutdown-'));
    dirs.push(directory);

    const testToken = 'shutdown-test-token-abc123';
    const testPort = 43199;

    const child = spawn('node', [entry], {
      env: {
        ...process.env,
        NOX_HOST: '127.0.0.1',
        NOX_PORT: testPort.toString(),
        NOX_AUTH_MODE: 'token',
        NOX_API_TOKENS: `${testToken}:desktop`,
        NOX_ADMIN_TOKENS: 'shutdown-admin:desktop_admin',
        NOX_DATA_DIR: directory,
        NOX_SIDECAR_STDIN_SHUTDOWN: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    children.push(child);

    const stdin = child.stdin;
    if (!stdin) {
      throw new Error('sidecar stdin was not piped');
    }

    // Poll /readyz until healthy (~5s).
    let readyzOk = false;
    for (let i = 0; i < 25; i++) {
      try {
        const resp = await fetch(`http://127.0.0.1:${testPort}/readyz`, {
          headers: { Authorization: `Bearer ${testToken}` },
        });
        if (resp.ok) {
          readyzOk = true;
          break;
        }
      } catch {
        // Sidecar not yet listening — retry.
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    expect(readyzOk).toBe(true);

    // Close stdin pipe → triggers stdin-EOF graceful shutdown.
    stdin.end();

    // Wait for clean exit (exit code 0).
    const exitCode = await new Promise<number | null>((resolve) => {
      child.once('exit', (code) => resolve(code ?? null));
      setTimeout(() => resolve(null), 10000);
    });
    expect(exitCode).toBe(0);
  });
});
