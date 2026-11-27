import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { NoxServer } from '../../src/server.js';

const ROOT = join(__dirname, '..', '..');
const HTML_PATH = join(ROOT, 'src', 'web', 'index.html');
const DIST_HTML_PATH = join(ROOT, 'dist', 'src', 'web', 'index.html');

let server: Server | undefined;
let serverPort: number;
let tempDir: string;

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'nox-studio-ui-'));
});

afterAll(async () => {
  if (server?.listening) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

describe('Studio Web UI static checks', () => {
  it('src/web/index.html exists and contains workspace switcher', () => {
    expect(existsSync(HTML_PATH)).toBe(true);
    const html = readFileSync(HTML_PATH, 'utf-8');
    expect(html).toContain('ws-intelligence');
    expect(html).toContain('ws-studio');
    expect(html).toContain('Intelligence');
    expect(html).toContain('Studio');
  });

  it('contains all 5 modality tabs', () => {
    const html = readFileSync(HTML_PATH, 'utf-8');
    expect(html).toContain('data-modality="document"');
    expect(html).toContain('data-modality="image"');
    expect(html).toContain('data-modality="audio"');
    expect(html).toContain('data-modality="video"');
    expect(html).toContain('data-modality="3d"');
  });

  it('contains Studio API endpoints', () => {
    const html = readFileSync(HTML_PATH, 'utf-8');
    expect(html).toContain('/api/v1/studio/adapters');
    expect(html).toContain('/api/v1/studio/jobs');
    expect(html).toContain('/api/v1/studio/assets/');
  });

  it('uses URL.createObjectURL and URL.revokeObjectURL', () => {
    const html = readFileSync(HTML_PATH, 'utf-8');
    expect(html).toContain('URL.createObjectURL');
    expect(html).toContain('URL.revokeObjectURL');
  });

  it('has visibilitychange polling control', () => {
    const html = readFileSync(HTML_PATH, 'utf-8');
    expect(html).toContain('visibilitychange');
    expect(html).toContain('setInterval');
    expect(html).toContain('clearInterval');
  });

  it('has zero innerHTML/outerHTML/insertAdjacentHTML/srcdoc in studio script', () => {
    const html = readFileSync(HTML_PATH, 'utf-8');
    const studioStart = html.indexOf('// ── NOXXIN STUDIO');
    const studioEnd = html.indexOf('</script>', studioStart);
    const studioScript = html.slice(studioStart, studioEnd);
    expect(studioScript).not.toContain('innerHTML');
    expect(studioScript).not.toContain('outerHTML');
    expect(studioScript).not.toContain('insertAdjacentHTML');
    expect(studioScript).not.toContain('srcdoc');
    expect(studioScript).not.toContain('javascript:');
  });

  it('has focus-visible outline for accessibility', () => {
    const html = readFileSync(HTML_PATH, 'utf-8');
    expect(html).toContain(':focus-visible');
  });
});

describe('Studio Web UI live HTTP', () => {
  it('GET / serves HTML with NOXXIN STUDIO workspace', async () => {
    const { NoxServer } = await import('../../src/server.js');
    const srv = new NoxServer({ dataDirectory: tempDir, port: 0 });
    await srv.start();
    serverPort = srv.address.port;
    const response = await fetch(`http://127.0.0.1:${serverPort}/`);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('NOXXIN STUDIO');
    expect(html).toContain('ws-studio');
    await srv.stop();
  });

  it('POST /api/v1/studio/jobs completes offline Document render', async () => {
    const { NoxServer } = await import('../../src/server.js');
    const srv = new NoxServer({ dataDirectory: tempDir, port: 0 });
    await srv.start();
    const port = srv.address.port;
    const token = 'test-token';
    const userId = 'test-user';

    const createResponse = await fetch(`http://127.0.0.1:${port}/api/v1/studio/jobs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Nox-User-Id': userId,
      },
      body: JSON.stringify({
        prompt: 'Test document',
        mediaType: 'document',
        parameters: { format: 'markdown', title: 'Test' },
      }),
    });
    expect(createResponse.status).toBe(202);
    const createData = await createResponse.json() as { job: { id: string; status: string; assetId?: string } };
    expect(createData.job.id).toBeTruthy();
    expect(createData.job.status).toBe('queued');

    let job = createData.job;
    for (let i = 0; i < 40; i++) {
      const statusResponse = await fetch(`http://127.0.0.1:${port}/api/v1/studio/jobs/${encodeURIComponent(job.id)}`, {
        headers: { Authorization: `Bearer ${token}`, 'X-Nox-User-Id': userId },
      });
      const statusData = await statusResponse.json() as { job: { id: string; status: string; assetId?: string } };
      job = statusData.job;
      if (job.status === 'completed' || job.status === 'failed') break;
      await new Promise(r => setTimeout(r, 50));
    }
    expect(job.status).toBe('completed');
    expect(job.assetId).toBeTruthy();

    const assetResponse = await fetch(`http://127.0.0.1:${port}/api/v1/studio/assets/${encodeURIComponent(job.assetId!)}`, {
      headers: { Authorization: `Bearer ${token}`, 'X-Nox-User-Id': userId },
    });
    expect(assetResponse.status).toBe(200);
    expect(assetResponse.headers.get('content-type')).toContain('text/markdown');
    const text = await assetResponse.text();
    expect(text).toContain('# Test');

    await srv.stop();
  });
});