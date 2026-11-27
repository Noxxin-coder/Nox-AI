import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { NoxServer } from '../../src/server.js';
import { createNoxPlatform } from '../../src/modules/platform.js';

const servers: NoxServer[] = [];
const tempDirs: string[] = [];

async function newDataDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'nox-5b-'));
  tempDirs.push(dir);
  return dir;
}

afterAll(async () => {
  for (const s of servers) await s.stop().catch(() => undefined);
  for (const d of tempDirs) await rm(d, { recursive: true, force: true }).catch(() => undefined);
});

const root = process.cwd();

describe('Streaming web UI static checks', () => {
  it('index.html references streaming endpoints, AbortController, getReader, TextDecoder, Stop, Provider dropdown, no XSS sinks', async () => {
    const html = await readFile(join(root, 'src/web/index.html'), 'utf8');
    expect(html).toContain('/api/v1/platform/providers');
    expect(html).toContain('/api/v1/platform/chat/stream');
    expect(html).toContain('AbortController');
    expect(html).toContain('.getReader()');
    expect(html).toContain('TextDecoder');
    expect(html).not.toContain('new EventSource');
    expect(html).toMatch(/id="stop"[^>]*>Stop</);
    expect(html).toMatch(/id="provider-select"[^>]*>/);
    expect(html).toContain('Auto (Failover)');

    // Extract the streaming/provider JS region and assert no XSS sinks / inline handlers.
    const start = html.indexOf('let streamAbortController');
    const end = html.indexOf('// ── NOXXIN STUDIO', start);
    const region = html.slice(start, end > start ? end : undefined);
    expect(region).not.toContain('innerHTML');
    expect(region).not.toContain('outerHTML');
    expect(region).not.toContain('insertAdjacentHTML');
    expect(region).not.toContain('document.write');
    expect(region).not.toMatch(/onclick=/);
    // isSafeHttpUrl used for web citations
    expect(html).toContain('isSafeHttpUrl(c.url)');
    // No purple/violet
    expect(html).not.toMatch(/purple|violet/i);
  });
});

describe('Streaming live HTTP contract', () => {
  it('GET / serves streaming UI, providers endpoint lists 3 with zero secrets, stream emits SSE frames', async () => {
    const dataDir = await newDataDir();
    const platform = await createNoxPlatform({ dataDir, modelConfig: { provider: 'ollama', baseUrl: 'http://127.0.0.1:1', model: 'mock', timeoutMs: 300 } });
    const server = new NoxServer({ dataDirectory: dataDir, port: 0, platform, rateLimitConfig: { generalPerMin: 0, chatPerMin: 100, studioPerMin: 0 } });
    await server.start();
    servers.push(server);
    const base = `http://127.0.0.1:${server.address.port}`;

    const home = await fetch(`${base}/`);
    expect(home.status).toBe(200);
    const html = await home.text();
    expect(html).toContain('id="provider-select"');
    expect(html).toContain('id="stop"');

    const provRes = await fetch(`${base}/api/v1/platform/providers`);
    expect(provRes.status).toBe(200);
    const provBody = await provRes.json() as { providers: Array<{ id: string; configured: boolean; circuitState: string }> };
    const ids = provBody.providers.map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining(['nox-ai-core', 'gemini', 'anthropic']));
    for (const p of provBody.providers) {
      expect(typeof p.configured).toBe('boolean');
      expect(p.circuitState).toBeDefined();
    }
    expect(JSON.stringify(provBody)).not.toContain('sk-');

    const streamRes = await fetch(`${base}/api/v1/platform/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'hello', mode: 'normal', skillId: 'auto', enableWebSearch: false }),
    });
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get('Content-Type')).toContain('text/event-stream');
    const text = await streamRes.text();
    const types = text.split('\n\n').filter((l) => l.startsWith('data:')).map((l) => (JSON.parse(l.slice(5).trim()) as { type: string }).type);
    expect(types[0]).toBe('status');
    expect(types).toContain('active_skill');
    expect(types.includes('content_delta') || types.includes('error')).toBe(true);
  });
});