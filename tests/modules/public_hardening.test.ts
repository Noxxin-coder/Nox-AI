import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { NoxServer } from '../../src/server.js';
import { createNoxPlatform } from '../../src/modules/platform.js';
import {
  SlidingWindowRateLimiter,
  extractClientIp,
  resolveRateLimitConfig,
} from '../../src/modules/security_guard/rate_limiter.js';
import {
  InMemoryQuotaManager,
  PersistentQuotaManager,
  resolveDailyQuotaUnits,
  QUOTA_WEIGHTS,
} from '../../src/modules/security_guard/quota_manager.js';
import {
  resolveCorsConfig,
  isOriginAllowed,
  applySecurityHeaders,
} from '../../src/modules/security_guard/http_headers.js';

const servers: NoxServer[] = [];
const tempDirs: string[] = [];

async function newDataDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'nox-hardening-'));
  tempDirs.push(dir);
  return dir;
}

async function startServer(overrides: Partial<ConstructorParameters<typeof NoxServer>[0]> = {}): Promise<NoxServer> {
  const server = new NoxServer({ dataDirectory: await newDataDir(), port: 0, ...overrides });
  await server.start();
  servers.push(server);
  return server;
}

afterAll(async () => {
  for (const s of servers) await s.stop().catch(() => undefined);
  for (const d of tempDirs) await rm(d, { recursive: true, force: true }).catch(() => undefined);
});

// ── Rate Limiter ──────────────────────────────────────────────────────────

describe('SlidingWindowRateLimiter', () => {
  it('allows requests up to the limit then blocks', () => {
    const limiter = new SlidingWindowRateLimiter({ limit: 3, windowMs: 60_000 });
    expect(limiter.check('1.2.3.4').allowed).toBe(true);
    expect(limiter.check('1.2.3.4').allowed).toBe(true);
    expect(limiter.check('1.2.3.4').allowed).toBe(true);
    const blocked = limiter.check('1.2.3.4');
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('isolates different client keys', () => {
    const limiter = new SlidingWindowRateLimiter({ limit: 1, windowMs: 60_000 });
    expect(limiter.check('a').allowed).toBe(true);
    expect(limiter.check('a').allowed).toBe(false);
    expect(limiter.check('b').allowed).toBe(true);
  });

  it('toHeaders produces valid header map', () => {
    const limiter = new SlidingWindowRateLimiter({ limit: 5, windowMs: 60_000 });
    limiter.check('ip');
    const headers = limiter.toHeaders({ allowed: true, limit: 5, remaining: 4, resetAt: Date.now() + 60_000, retryAfterSeconds: 0 });
    expect(headers['X-RateLimit-Limit']).toBe('5');
    expect(headers['X-RateLimit-Remaining']).toBe('4');
    expect(headers['X-RateLimit-Reset']).toBeDefined();
    expect(headers['Retry-After']).toBeUndefined();
  });
});

describe('extractClientIp', () => {
  it('returns socket address when trustProxy is false', () => {
    expect(extractClientIp('10.0.0.1', '1.2.3.4', false)).toBe('10.0.0.1');
  });

  it('uses X-Forwarded-For first entry when trustProxy is true', () => {
    expect(extractClientIp('10.0.0.1', '1.2.3.4, 5.6.7.8', true)).toBe('1.2.3.4');
  });

  it('falls back to socket when XFF missing and trustProxy true', () => {
    expect(extractClientIp('10.0.0.1', undefined, true)).toBe('10.0.0.1');
  });
});

describe('resolveRateLimitConfig', () => {
  it('returns defaults when env is empty', () => {
    const cfg = resolveRateLimitConfig({});
    expect(cfg.chatPerMin).toBe(60);
    expect(cfg.studioPerMin).toBe(20);
    expect(cfg.generalPerMin).toBe(120);
    expect(cfg.trustProxy).toBe(false);
  });

  it('reads env overrides', () => {
    const cfg = resolveRateLimitConfig({ NOX_RATE_LIMIT_CHAT_PER_MIN: '10', NOX_TRUST_PROXY: 'true' });
    expect(cfg.chatPerMin).toBe(10);
    expect(cfg.trustProxy).toBe(true);
  });
});

// ── Quota Manager ─────────────────────────────────────────────────────────

describe('InMemoryQuotaManager', () => {
  it('consumes and denies when over limit', async () => {
    const mgr = new InMemoryQuotaManager({ dailyQuotaUnits: 5 });
    const r1 = await mgr.consume('u1', 'chat');
    expect(r1.allowed).toBe(true);
    expect(r1.status.used).toBe(1);
    const r2 = await mgr.consume('u1', 'image'); // weight 5
    expect(r2.allowed).toBe(false);
    expect(r2.status.remaining).toBe(4);
  });

  it('refund restores quota', async () => {
    const mgr = new InMemoryQuotaManager({ dailyQuotaUnits: 10 });
    await mgr.consume('u2', 'audio'); // weight 3
    await mgr.refund('u2', 3, 'test');
    const status = await mgr.getStatus('u2');
    expect(status.used).toBe(0);
  });

  it('unlimited mode (0) always allows', async () => {
    const mgr = new InMemoryQuotaManager({ dailyQuotaUnits: 0 });
    const r = await mgr.consume('u3', 'video'); // weight 20
    expect(r.allowed).toBe(true);
    expect(r.status.unlimited).toBe(true);
  });

  it('UTC day rollover resets usage', async () => {
    let now = new Date('2026-01-01T10:00:00Z');
    const mgr = new InMemoryQuotaManager({ dailyQuotaUnits: 10, now: () => now });
    await mgr.consume('u4', 'chat');
    expect((await mgr.getStatus('u4')).used).toBe(1);
    now = new Date('2026-01-02T00:00:01Z');
    expect((await mgr.getStatus('u4')).used).toBe(0);
  });
});

describe('PersistentQuotaManager', () => {
  it('persists across manager instances with same dataDir', async () => {
    const dir = await newDataDir();
    const mgr1 = new PersistentQuotaManager({ dataDir: dir, dailyQuotaUnits: 100 });
    await mgr1.consume('persist-user', 'image'); // 5 units
    const mgr2 = new PersistentQuotaManager({ dataDir: dir, dailyQuotaUnits: 100 });
    const status = await mgr2.getStatus('persist-user');
    expect(status.used).toBe(5);
  });
});

describe('resolveDailyQuotaUnits', () => {
  it('returns 1000 by default', () => {
    expect(resolveDailyQuotaUnits({})).toBe(1000);
  });
  it('returns 0 when set to 0', () => {
    expect(resolveDailyQuotaUnits({ NOX_DAILY_QUOTA_UNITS: '0' })).toBe(0);
  });
});

describe('QUOTA_WEIGHTS', () => {
  it('has correct weights', () => {
    expect(QUOTA_WEIGHTS.chat).toBe(1);
    expect(QUOTA_WEIGHTS.image).toBe(5);
    expect(QUOTA_WEIGHTS.video).toBe(20);
    expect(QUOTA_WEIGHTS['3d']).toBe(15);
  });
});

// ── CORS / Security Headers ───────────────────────────────────────────────

describe('resolveCorsConfig', () => {
  it('is restricted by default', () => {
    const cfg = resolveCorsConfig({});
    expect(cfg.restricted).toBe(true);
    expect(cfg.allowedOrigins.size).toBe(0);
  });

  it('parses allowed origins from CSV', () => {
    const cfg = resolveCorsConfig({ NOX_CORS_ORIGINS: 'https://a.com, https://b.com' });
    expect(cfg.allowedOrigins.has('https://a.com')).toBe(true);
    expect(cfg.allowedOrigins.has('https://b.com')).toBe(true);
  });
});

describe('isOriginAllowed', () => {
  it('returns true for allowed origin', () => {
    const cfg = resolveCorsConfig({ NOX_CORS_ORIGINS: 'https://a.com' });
    expect(isOriginAllowed('https://a.com', cfg)).toBe(true);
  });

  it('returns false for disallowed origin', () => {
    const cfg = resolveCorsConfig({ NOX_CORS_ORIGINS: 'https://a.com' });
    expect(isOriginAllowed('https://evil.com', cfg)).toBe(false);
  });

  it('returns false when no origin', () => {
    const cfg = resolveCorsConfig({ NOX_CORS_ORIGINS: 'https://a.com' });
    expect(isOriginAllowed(undefined, cfg)).toBe(false);
  });
});

// ── HTTP Endpoints ────────────────────────────────────────────────────────

describe('GET /healthz', () => {
  it('returns 200 with status ok', async () => {
    const server = await startServer({ rateLimitConfig: { generalPerMin: 0 } });
    const { port } = server.address;
    const res = await fetch(`http://127.0.0.1:${port}/healthz`);
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    expect(body.status).toBe('ok');
    expect(body.timestamp).toBeDefined();
  });
});

describe('GET /readyz', () => {
  it('returns 200 with ready true', async () => {
    const server = await startServer({ rateLimitConfig: { generalPerMin: 0 } });
    const { port } = server.address;
    const res = await fetch(`http://127.0.0.1:${port}/readyz`);
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    expect(body.ready).toBe(true);
    expect(typeof body.skillsLoaded).toBe('number');
    expect(typeof body.modulesReady).toBe('number');
  });
});

describe('Security headers on all responses', () => {
  it('includes default security headers', async () => {
    const server = await startServer({ rateLimitConfig: { generalPerMin: 0 } });
    const { port } = server.address;
    const res = await fetch(`http://127.0.0.1:${port}/healthz`);
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(res.headers.get('Permissions-Policy')).toContain('camera=()');
  });
});

describe('CORS preflight', () => {
  it('returns 204 for allowed origin', async () => {
    const server = await startServer({
      rateLimitConfig: { generalPerMin: 0 },
      corsOrigins: 'https://app.example.com',
    });
    const { port } = server.address;
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/platform/status`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://app.example.com' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example.com');
  });

  it('returns 403 for disallowed origin', async () => {
    const server = await startServer({
      rateLimitConfig: { generalPerMin: 0 },
      corsOrigins: 'https://app.example.com',
    });
    const { port } = server.address;
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/platform/status`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.com' },
    });
    expect(res.status).toBe(403);
  });
});

describe('GET /api/v1/quota', () => {
  it('returns quota status for authenticated user', async () => {
    const server = await startServer({ rateLimitConfig: { generalPerMin: 0 } });
    const { port } = server.address;
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/quota?userId=testuser`);
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    expect(body.userId).toBe('testuser');
    expect(typeof body.used).toBe('number');
    expect(typeof body.remaining).toBe('number');
    expect(typeof body.limit).toBe('number');
    expect(body.resetAt).toBeDefined();
    expect(body.weights).toBeDefined();
  });
});

describe('Rate limiting (429)', () => {
  it('returns 429 when studio limit exceeded', async () => {
    const server = await startServer({
      rateLimitConfig: { studioPerMin: 2, generalPerMin: 0, chatPerMin: 0 },
      modelConfig: { provider: 'ollama', baseUrl: 'http://127.0.0.1:1', model: 'mock', timeoutMs: 500 },
    });
    const { port } = server.address;
    const headers = { 'X-Nox-User-Id': 'rate-test' };
    const body = JSON.stringify({ prompt: 'x', mediaType: 'image' });
    await fetch(`http://127.0.0.1:${port}/api/v1/studio/jobs`, { method: 'POST', headers, body });
    await fetch(`http://127.0.0.1:${port}/api/v1/studio/jobs`, { method: 'POST', headers, body });
    const r3 = await fetch(`http://127.0.0.1:${port}/api/v1/studio/jobs`, { method: 'POST', headers, body });
    expect(r3.status).toBe(429);
    expect(r3.headers.get('Retry-After')).toBeDefined();
    const err = await r3.json() as Record<string, unknown>;
    expect((err.error as Record<string, unknown>).code).toBe('RATE_LIMIT_EXCEEDED');
  });
});

describe('Quota enforcement (429 QUOTA_EXCEEDED)', () => {
  it('returns 429 with QUOTA_EXCEEDED when daily limit hit', async () => {
    const dataDir = await newDataDir();
    // dailyQuotaUnits: 1 means first image job (weight 5) is denied immediately
    const platform = await createNoxPlatform({ dataDir, dailyQuotaUnits: 1, modelConfig: { provider: 'ollama', baseUrl: 'http://127.0.0.1:1', model: 'mock', timeoutMs: 500 } });
    const server = new NoxServer({ dataDirectory: dataDir, port: 0, platform, rateLimitConfig: { generalPerMin: 0, chatPerMin: 0, studioPerMin: 100 } });
    await server.start();
    servers.push(server);
    const { port } = server.address;
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/studio/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Nox-User-Id': 'quota-test' },
      body: JSON.stringify({ prompt: 'test', mediaType: 'image' }),
    });
    expect(res.status).toBe(429);
    const body = await res.json() as Record<string, unknown>;
    expect((body.error as Record<string, unknown>).code).toBe('QUOTA_EXCEEDED');
  });
});

describe('applySecurityHeaders', () => {
  it('sets CSP with unsafe-inline for scripts and styles', () => {
    const headers: Record<string, string> = {};
    const fakeResponse = {
      hasHeader: (name: string) => name in headers,
      setHeader: (name: string, value: string) => { headers[name] = value; },
    } as unknown as import('node:http').ServerResponse;
    applySecurityHeaders(fakeResponse);
    const csp = headers['Content-Security-Policy'] as string;
    expect(csp).toContain("'unsafe-inline'");
    expect(csp).toContain("object-src 'none'");
  });
});