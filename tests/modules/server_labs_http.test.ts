import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { NoxServer } from '../../src/server.js';
import { createNoxPlatform } from '../../src/modules/platform.js';

const servers: NoxServer[] = [];
const tempDirs: string[] = [];
const envBackup: Record<string, string | undefined> = {};

function backupEnv(key: string): void {
  envBackup[key] = process.env[key];
}
function restoreEnv(): void {
  for (const [key, value] of Object.entries(envBackup)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

async function newDataDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'nox-labs-'));
  tempDirs.push(dir);
  return dir;
}

interface StartOpts {
  readonly authMode?: string;
  readonly apiTokens?: string;
  readonly adminTokens?: string;
  readonly rateLimitConfig?: { generalPerMin?: number; chatPerMin?: number; studioPerMin?: number };
}

async function startServer(opts: StartOpts = {}): Promise<NoxServer> {
  if (opts.authMode !== undefined) { backupEnv('NOX_AUTH_MODE'); process.env.NOX_AUTH_MODE = opts.authMode; }
  if (opts.apiTokens !== undefined) { backupEnv('NOX_API_TOKENS'); process.env.NOX_API_TOKENS = opts.apiTokens; }
  if (opts.adminTokens !== undefined) { backupEnv('NOX_ADMIN_TOKENS'); process.env.NOX_ADMIN_TOKENS = opts.adminTokens; }
  const dataDir = await newDataDir();
  const platform = await createNoxPlatform({ dataDir });
  const server = new NoxServer({
    dataDirectory: dataDir,
    port: 0,
    platform,
    rateLimitConfig: { generalPerMin: 0, chatPerMin: 0, studioPerMin: 0, ...opts.rateLimitConfig },
  });
  await server.start();
  servers.push(server);
  return server;
}

afterEach(() => { restoreEnv(); });
afterAll(async () => {
  for (const s of servers) await s.stop().catch(() => undefined);
  for (const d of tempDirs) await rm(d, { recursive: true, force: true }).catch(() => undefined);
  restoreEnv();
});

function base(server: NoxServer): string {
  return `http://127.0.0.1:${server.address.port}`;
}

// ── 1. Operator RBAC (token mode) ─────────────────────────────────────────

describe('Operator RBAC (NOX_AUTH_MODE=token)', () => {
  it('missing token on POST /labs/features -> 401', async () => {
    const s = await startServer({ authMode: 'token', apiTokens: 'user-tok:alice', adminTokens: 'admin-tok:operator' });
    const res = await fetch(`${base(s)}/api/v1/labs/features`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'x', source: 'y', capability: 'z' }),
    });
    expect(res.status).toBe(401);
  });

  it('missing token on GET /labs/audit -> 401', async () => {
    const s = await startServer({ authMode: 'token', apiTokens: 'user-tok:alice', adminTokens: 'admin-tok:operator' });
    const res = await fetch(`${base(s)}/api/v1/labs/audit`);
    expect(res.status).toBe(401);
  });

  it('regular user token can GET /labs/features (200) but POST -> 403', async () => {
    const s = await startServer({ authMode: 'token', apiTokens: 'user-tok:alice', adminTokens: 'admin-tok:operator' });
    const getRes = await fetch(`${base(s)}/api/v1/labs/features`, {
      headers: { Authorization: 'Bearer user-tok' },
    });
    expect(getRes.status).toBe(200);
    const postRes = await fetch(`${base(s)}/api/v1/labs/features`, {
      method: 'POST',
      headers: { Authorization: 'Bearer user-tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'x', source: 'y', capability: 'z' }),
    });
    expect(postRes.status).toBe(403);
  });

  it('regular user token on GET /labs/audit -> 403', async () => {
    const s = await startServer({ authMode: 'token', apiTokens: 'user-tok:alice', adminTokens: 'admin-tok:operator' });
    const res = await fetch(`${base(s)}/api/v1/labs/audit`, {
      headers: { Authorization: 'Bearer user-tok' },
    });
    expect(res.status).toBe(403);
  });

  it('empty NOX_ADMIN_TOKENS in token mode fails closed (403)', async () => {
    const s = await startServer({ authMode: 'token', apiTokens: 'user-tok:alice', adminTokens: '' });
    const res = await fetch(`${base(s)}/api/v1/labs/features`, {
      method: 'POST',
      headers: { Authorization: 'Bearer user-tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'x', source: 'y', capability: 'z' }),
    });
    expect(res.status).toBe(403);
  });

  it('valid admin token succeeds', async () => {
    const s = await startServer({ authMode: 'token', apiTokens: 'user-tok:alice', adminTokens: 'admin-tok:operator' });
    const res = await fetch(`${base(s)}/api/v1/labs/features`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Test Feature', source: 'internal', capability: 'chat', requirements: ['req1'], commercialLicense: 'MIT', estimatedCost: 10, compatibility: 'any' }),
    });
    expect(res.status).toBe(201);
  });

  it('GET /api/v1/quota in token mode rejects missing token (401) and ignores spoofed ?userId=', async () => {
    const s = await startServer({ authMode: 'token', apiTokens: 'user-tok:alice', adminTokens: 'admin-tok:operator' });
    const res1 = await fetch(`${base(s)}/api/v1/quota?userId=spoofed`);
    expect(res1.status).toBe(401);
    const res2 = await fetch(`${base(s)}/api/v1/quota?userId=spoofed`, {
      headers: { Authorization: 'Bearer user-tok' },
    });
    expect(res2.status).toBe(200);
    const body = await res2.json() as Record<string, unknown>;
    expect(body.userId).toBe('alice');
  });
});

// ── 2. Full Controlled Evolution Lifecycle ────────────────────────────────

describe('Labs evolution lifecycle (local mode)', () => {
  it('register -> list -> get -> promote gate -> benchmark -> promote -> rollback -> double rollback 409', async () => {
    const s = await startServer({ authMode: 'local' });
    const b = base(s);

    // Register
    const reg = await fetch(`${b}/api/v1/labs/features`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Feature Alpha', source: 'research', capability: 'image', requirements: ['gpu'], commercialLicense: 'MIT', estimatedCost: 50, compatibility: 'linux' }),
    });
    expect(reg.status).toBe(201);
    const regBody = await reg.json() as { feature: { id: string } };
    const featureId = regBody.feature.id;

    // List
    const list = await fetch(`${b}/api/v1/labs/features`);
    expect(list.status).toBe(200);
    const listBody = await list.json() as { features: unknown[] };
    expect(listBody.features.length).toBeGreaterThanOrEqual(1);

    // Get by id
    const get = await fetch(`${b}/api/v1/labs/features/${featureId}`);
    expect(get.status).toBe(200);

    // Promote before benchmark -> 409
    const promoteEarly = await fetch(`${b}/api/v1/labs/features/${featureId}/promote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvedBy: 'op1', approvalNote: 'looks good' }),
    });
    expect(promoteEarly.status).toBe(409);

    // Non-commercial feature -> promote rejected 409
    const regNC = await fetch(`${b}/api/v1/labs/features`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Feature NC', source: 'research', capability: 'chat', commercialLicense: 'research-only' }),
    });
    expect(regNC.status).toBe(201);
    const ncBody = await regNC.json() as { feature: { id: string } };
    const ncId = ncBody.feature.id;
    await fetch(`${b}/api/v1/labs/features/${ncId}/benchmarks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ suite: 'test-suite', score: 9, passed: true }),
    });
    const promoteNC = await fetch(`${b}/api/v1/labs/features/${ncId}/promote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvedBy: 'op1', approvalNote: 'try' }),
    });
    expect(promoteNC.status).toBe(409);
    const ncErr = await promoteNC.json() as Record<string, unknown>;
    expect((ncErr.error as Record<string, unknown>).code).toBe('LICENSE_NOT_COMMERCIAL_SAFE');

    // Record passing benchmark on commercial-safe feature
    const bench = await fetch(`${b}/api/v1/labs/features/${featureId}/benchmarks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ suite: 'suite-1', score: 8.5, passed: true, notes: 'good' }),
    });
    expect(bench.status).toBe(200);

    // Promote with approval
    const promote = await fetch(`${b}/api/v1/labs/features/${featureId}/promote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvedBy: 'operator1', approvalNote: 'approved for production' }),
    });
    expect(promote.status).toBe(200);

    // Rollback
    const rollback = await fetch(`${b}/api/v1/labs/features/${featureId}/rollback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rolledBackBy: 'operator1', reason: 'regression detected' }),
    });
    expect(rollback.status).toBe(200);

    // Second rollback -> 409
    const rollback2 = await fetch(`${b}/api/v1/labs/features/${featureId}/rollback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rolledBackBy: 'operator1', reason: 'again' }),
    });
    expect(rollback2.status).toBe(409);
  });

  it('promote missing approvedBy -> 400', async () => {
    const s = await startServer({ authMode: 'local' });
    const b = base(s);
    const reg = await fetch(`${b}/api/v1/labs/features`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'F2', source: 's', capability: 'c' }),
    });
    const { feature } = await reg.json() as { feature: { id: string } };
    await fetch(`${b}/api/v1/labs/features/${feature.id}/benchmarks`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ suite: 's', score: 9, passed: true }),
    });
    const res = await fetch(`${b}/api/v1/labs/features/${feature.id}/promote`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvalNote: 'note' }),
    });
    expect(res.status).toBe(400);
  });

  it('unknown feature id -> 404 on GET', async () => {
    const s = await startServer({ authMode: 'local' });
    const res = await fetch(`${base(s)}/api/v1/labs/features/nonexistent`);
    expect(res.status).toBe(404);
  });

  it('GET /labs/audit?limit=99999 clamps to 200', async () => {
    const s = await startServer({ authMode: 'local' });
    const res = await fetch(`${base(s)}/api/v1/labs/audit?limit=99999`);
    expect(res.status).toBe(200);
    const body = await res.json() as { limit: number };
    expect(body.limit).toBe(200);
  });

  it('GET /labs/audit invalid limit -> 400', async () => {
    const s = await startServer({ authMode: 'local' });
    const res = await fetch(`${base(s)}/api/v1/labs/audit?limit=abc`);
    expect(res.status).toBe(400);
  });

  it('platform status exposes labsReady and operatorAuthConfigured', async () => {
    const s = await startServer({ authMode: 'local' });
    const res = await fetch(`${base(s)}/api/v1/platform/status`);
    const body = await res.json() as Record<string, unknown>;
    expect(body.labsReady).toBe(true);
    expect(typeof body.operatorAuthConfigured).toBe('boolean');
  });
});

// ── 3. Restart Durability & Audit Trail ───────────────────────────────────

describe('Restart durability', () => {
  it('features, benchmarks, promotion/rollback state, and audit persist across restart', async () => {
    const dataDir = await newDataDir();
    // First server: register, benchmark, promote, rollback
    const platform1 = await createNoxPlatform({ dataDir });
    const s1 = new NoxServer({ dataDirectory: dataDir, port: 0, platform: platform1, rateLimitConfig: { generalPerMin: 0, chatPerMin: 0, studioPerMin: 0 } });
    await s1.start();
    servers.push(s1);
    const b1 = `http://127.0.0.1:${s1.address.port}`;
    const reg = await fetch(`${b1}/api/v1/labs/features`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Durable Feature', source: 'test', capability: 'audio', commercialLicense: 'Apache-2.0' }),
    });
    const { feature } = await reg.json() as { feature: { id: string } };
    await fetch(`${b1}/api/v1/labs/features/${feature.id}/benchmarks`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ suite: 'durability', score: 9.5, passed: true }),
    });
    await fetch(`${b1}/api/v1/labs/features/${feature.id}/promote`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvedBy: 'op', approvalNote: 'ok' }),
    });
    await fetch(`${b1}/api/v1/labs/features/${feature.id}/rollback`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rolledBackBy: 'op', reason: 'test rollback' }),
    });
    await s1.stop().catch(() => undefined);

    // Second server: same dataDir
    const platform2 = await createNoxPlatform({ dataDir });
    const s2 = new NoxServer({ dataDirectory: dataDir, port: 0, platform: platform2, rateLimitConfig: { generalPerMin: 0, chatPerMin: 0, studioPerMin: 0 } });
    await s2.start();
    servers.push(s2);
    const b2 = `http://127.0.0.1:${s2.address.port}`;

    const get = await fetch(`${b2}/api/v1/labs/features/${feature.id}`);
    expect(get.status).toBe(200);
    const getBody = await get.json() as { feature: { status: string; benchmarkScore?: number } };
    expect(getBody.feature.status).toBe('rolled_back');
    expect(getBody.feature.benchmarkScore).toBe(9.5);

    const audit = await fetch(`${b2}/api/v1/labs/audit?limit=200`);
    expect(audit.status).toBe(200);
    const auditBody = await audit.json() as { entries: Array<{ action: string }> };
    const actions = auditBody.entries.map((e) => e.action);
    expect(actions).toContain('labs.feature.register');
    expect(actions).toContain('labs.benchmark.record');
    expect(actions).toContain('labs.promote');
    expect(actions).toContain('labs.rollback');
  });
});