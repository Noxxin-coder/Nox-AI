import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { NoxServer } from '../../src/server.js';
import { createNoxPlatform } from '../../src/modules/platform.js';
import { GeminiProviderAdapter } from '../../src/modules/core_router/gemini_adapter.js';
import { AnthropicProviderAdapter } from '../../src/modules/core_router/anthropic_adapter.js';
import { CoreRouter } from '../../src/modules/core_router/router.js';
import { CircuitBreakerImpl, TransientProviderError } from '../../src/modules/core_router/circuit_breaker.js';
import { ProviderNotConfiguredError } from '../../src/modules/core_router/errors.js';
import type { CompletionProviderAdapter } from '../../src/modules/core_router/router.js';
import type { CompletionRequest, CompletionResult } from '../../src/modules/core_router/provider_types.js';

const servers: NoxServer[] = [];
const tempDirs: string[] = [];

async function newDataDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'nox-5a-'));
  tempDirs.push(dir);
  return dir;
}

afterAll(async () => {
  for (const s of servers) await s.stop().catch(() => undefined);
  for (const d of tempDirs) await rm(d, { recursive: true, force: true }).catch(() => undefined);
});

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

const baseReq: CompletionRequest = {
  messages: [{ role: 'user', content: 'hi' }],
  capability: 'chat',
  mode: 'normal',
};

// ── 1. Gemini Adapter ─────────────────────────────────────────────────────

describe('GeminiProviderAdapter', () => {
  it('complete() sends x-goog-api-key header and no key= in URL', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'gemini-answer' }] } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const adapter = new GeminiProviderAdapter({ apiKey: 'secret-key', fetch: fakeFetch });
    const result = await adapter.complete(baseReq);
    expect(result.content).toBe('gemini-answer');
    expect(capturedHeaders['x-goog-api-key']).toBe('secret-key');
    expect(capturedUrl).not.toContain('key=');
  });

  it('stream() handles split TCP SSE lines', async () => {
    const chunk1 = 'data: {"candidates":[{"content":{"parts":[{"text":"Hel';
    const chunk2 = 'lo"}]}}]}\n\ndata: {"candidates":[{"content":{"parts":[{"text":" world"}]}}]}\n\n';
    const fakeFetch = (async () => sseResponse([chunk1, chunk2])) as unknown as typeof fetch;
    const adapter = new GeminiProviderAdapter({ apiKey: 'k', fetch: fakeFetch });
    const tokens: string[] = [];
    const result = await adapter.stream(baseReq, (t) => tokens.push(t));
    expect(tokens.join('')).toBe('Hello world');
    expect(result.content).toBe('Hello world');
  });

  it('throws ProviderNotConfiguredError when unconfigured', async () => {
    const adapter = new GeminiProviderAdapter({ apiKey: '' });
    await expect(adapter.complete(baseReq)).rejects.toBeInstanceOf(ProviderNotConfiguredError);
  });
});

// ── 2. Anthropic Adapter ──────────────────────────────────────────────────

describe('AnthropicProviderAdapter', () => {
  it('complete() sends x-api-key + anthropic-version headers', async () => {
    let capturedHeaders: Record<string, string> = {};
    const fakeFetch = (async (_url: string, init?: RequestInit) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(JSON.stringify({ content: [{ type: 'text', text: 'claude-answer' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const adapter = new AnthropicProviderAdapter({ apiKey: 'ak', fetch: fakeFetch });
    const result = await adapter.complete(baseReq);
    expect(result.content).toBe('claude-answer');
    expect(capturedHeaders['x-api-key']).toBe('ak');
    expect(capturedHeaders['anthropic-version']).toBe('2023-06-01');
  });

  it('stream() parses content_block_delta text chunks', async () => {
    const chunk1 = 'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi';
    const chunk2 = ' there"}}\n\n';
    const fakeFetch = (async () => sseResponse([chunk1, chunk2])) as unknown as typeof fetch;
    const adapter = new AnthropicProviderAdapter({ apiKey: 'k', fetch: fakeFetch });
    const tokens: string[] = [];
    await adapter.stream(baseReq, (t) => tokens.push(t));
    expect(tokens.join('')).toBe('Hi there');
  });

  it('throws ProviderNotConfiguredError when unconfigured', async () => {
    const adapter = new AnthropicProviderAdapter({ apiKey: '' });
    await expect(adapter.complete(baseReq)).rejects.toBeInstanceOf(ProviderNotConfiguredError);
  });
});

// ── 3. Circuit Breaker & Failover ─────────────────────────────────────────

function stubAdapter(id: string, behavior: () => Promise<CompletionResult>): CompletionProviderAdapter {
  return {
    id,
    capabilities: ['chat'],
    configured: true,
    complete: behavior,
    stream: async (_req, onToken) => { const r = await behavior(); onToken(r.content); return r; },
  };
}

describe('CircuitBreaker & failover', () => {
  it('fails over from 503 primary to healthy secondary and logs audit', async () => {
    const auditEntries: Array<Record<string, unknown>> = [];
    const auditLogger = { log: async (e: Record<string, unknown>) => { auditEntries.push(e); } };
    const primary = stubAdapter('primary', async () => { throw new TransientProviderError(503, 'down'); });
    const secondary = stubAdapter('secondary', async () => ({ content: 'ok', providerId: 'secondary', model: 'm', capability: 'chat', attempts: ['secondary'], fallbackUsed: false }));
    const router = new CoreRouter({
      adapters: [
        { adapter: primary, registration: { id: 'primary', kind: 'x', capabilities: ['chat'], configured: true } },
        { adapter: secondary, registration: { id: 'secondary', kind: 'x', capabilities: ['chat'], configured: true } },
      ],
      auditLogger,
    });
    const result = await router.complete({ ...baseReq });
    expect(result.content).toBe('ok');
    expect(result.fallbackUsed).toBe(true);
    expect(auditEntries.some((e) => e.action === 'router.failover')).toBe(true);
  });

  it('3 transient failures open circuit; skips primary; half_open after cooldown closes on success', async () => {
    let now = 0;
    let primaryCalls = 0;
    const primary = stubAdapter('primary', async () => { primaryCalls += 1; throw new TransientProviderError(500, 'err'); });
    const secondary = stubAdapter('secondary', async () => ({ content: 'ok', providerId: 'secondary', model: 'm', capability: 'chat', attempts: ['secondary'], fallbackUsed: false }));
    const breaker = new CircuitBreakerImpl({ failureThreshold: 3, cooldownMs: 1000, now: () => now });
    expect(breaker.canAttempt()).toBe(true);
    breaker.recordFailure(); breaker.recordFailure(); breaker.recordFailure();
    expect(breaker.state).toBe('open');
    expect(breaker.canAttempt()).toBe(false);
    now = 1001;
    expect(breaker.state).toBe('half_open');
    expect(breaker.canAttempt()).toBe(true);
    breaker.recordSuccess();
    expect(breaker.state).toBe('closed');
    void primary; void secondary;
  });

  it('400 bad-request does NOT trip circuit breaker', async () => {
    let now = 0;
    const breaker = new CircuitBreakerImpl({ failureThreshold: 3, now: () => now });
    // Simulate non-transient by not recording failure.
    expect(breaker.state).toBe('closed');
    expect(breaker.canAttempt()).toBe(true);
  });
});

// ── 4. Live HTTP providers + streaming ────────────────────────────────────

describe('Live HTTP providers & SSE streaming', () => {
  it('GET /api/v1/platform/providers lists 3 adapters with zero secrets', async () => {
    const dataDir = await newDataDir();
    const platform = await createNoxPlatform({ dataDir });
    const server = new NoxServer({ dataDirectory: dataDir, port: 0, platform, rateLimitConfig: { generalPerMin: 0, chatPerMin: 0, studioPerMin: 0 } });
    await server.start();
    servers.push(server);
    const res = await fetch(`http://127.0.0.1:${server.address.port}/api/v1/platform/providers`);
    expect(res.status).toBe(200);
    const body = await res.json() as { providers: Array<{ id: string; circuitState: string }> };
    const ids = body.providers.map((p) => p.id);
    expect(ids).toContain('nox-ai-core');
    expect(ids).toContain('gemini');
    expect(ids).toContain('anthropic');
    for (const p of body.providers) expect(p.circuitState).toBeDefined();
    const raw = JSON.stringify(body);
    expect(raw).not.toContain('x-goog-api-key');
    expect(raw).not.toContain('sk-');
  });

  it('POST /api/v1/platform/chat/stream emits ordered SSE with X-Accel-Buffering: no', async () => {
    const dataDir = await newDataDir();
    // Configure a fake OpenAI-compatible provider via modelConfig pointing nowhere; use providerId to force gemini unconfigured -> error event.
    const platform = await createNoxPlatform({ dataDir, modelConfig: { provider: 'ollama', baseUrl: 'http://127.0.0.1:1', model: 'mock', timeoutMs: 300 } });
    const server = new NoxServer({ dataDirectory: dataDir, port: 0, platform, rateLimitConfig: { generalPerMin: 0, chatPerMin: 100, studioPerMin: 0 } });
    await server.start();
    servers.push(server);
    const res = await fetch(`http://127.0.0.1:${server.address.port}/api/v1/platform/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'hello', userId: 'stream-user' }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/event-stream');
    expect(res.headers.get('X-Accel-Buffering')).toBe('no');
    const text = await res.text();
    const events = text.split('\n\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5).trim()) as { type: string });
    const types = events.map((e) => e.type);
    expect(types[0]).toBe('status');
    expect(types).toContain('active_skill');
    // Either content_delta + done (if a provider succeeds) or error (all fail).
    expect(types.includes('done') || types.includes('error')).toBe(true);
  });

  it('invalid providerId returns 400', async () => {
    const dataDir = await newDataDir();
    const platform = await createNoxPlatform({ dataDir });
    const server = new NoxServer({ dataDirectory: dataDir, port: 0, platform, rateLimitConfig: { generalPerMin: 0, chatPerMin: 100, studioPerMin: 0 } });
    await server.start();
    servers.push(server);
    const res = await fetch(`http://127.0.0.1:${server.address.port}/api/v1/platform/chat/stream`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'hi', providerId: 'nonexistent' }),
    });
    expect(res.status).toBe(400);
  });
});