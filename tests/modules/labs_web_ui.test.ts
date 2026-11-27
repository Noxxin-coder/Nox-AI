import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { NoxServer } from '../../src/server.js';
import { createNoxPlatform } from '../../src/modules/platform.js';

const servers: NoxServer[] = [];
const tempDirs: string[] = [];

async function newDataDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'nox-labsui-'));
  tempDirs.push(dir);
  return dir;
}

afterAll(async () => {
  for (const s of servers) await s.stop().catch(() => undefined);
  for (const d of tempDirs) await rm(d, { recursive: true, force: true }).catch(() => undefined);
});

const root = process.cwd();

describe('Labs web UI static checks', () => {
  it('index.html has 3-tab switcher, quota pill, labs routes, password input, no innerHTML/localStorage in labs', async () => {
    const html = await readFile(join(root, 'src/web/index.html'), 'utf8');
    // 3-tab switcher
    expect(html).toContain('id="ws-intelligence"');
    expect(html).toContain('id="ws-studio"');
    expect(html).toContain('id="ws-labs"');
    expect(html).toMatch(/id="ws-labs"[^>]*>Labs</);
    // Quota pill
    expect(html).toContain('id="quota-pill"');
    expect(html).toContain('/api/v1/quota');
    // Labs routes
    expect(html).toContain('/api/v1/labs/features');
    expect(html).toContain('/api/v1/labs/audit');
    expect(html).toContain('/benchmarks');
    expect(html).toContain('/promote');
    expect(html).toContain('/rollback');
    // Password operator input
    expect(html).toMatch(/id="labs-operator-token"[^>]*type="password"/);
    // In-memory token variable
    expect(html).toContain('let labsOperatorToken = ""');
    // Zero localStorage token writes
    expect(html).not.toContain('localStorage');
    // Labs/Quota code uses createElement + textContent, no innerHTML in labs block
    const labsBlock = html.slice(html.indexOf('NOXXIN LABS + Quota'));
    expect(labsBlock).not.toContain('innerHTML');
    // isSafeHttpUrl used for sources
    expect(html).toContain('isSafeHttpUrl(feature.source)');
    // No purple/violet
    expect(html).not.toMatch(/purple|violet/i);
  });
});

describe('Labs web UI live HTTP payloads', () => {
  it('GET / serves 3-tab HTML, quota fields, full register->benchmark->promote->rollback->audit round-trip', async () => {
    const dataDir = await newDataDir();
    const platform = await createNoxPlatform({ dataDir, dailyQuotaUnits: 1000 });
    const server = new NoxServer({ dataDirectory: dataDir, port: 0, platform, rateLimitConfig: { generalPerMin: 0, chatPerMin: 0, studioPerMin: 0 } });
    await server.start();
    servers.push(server);
    const base = `http://127.0.0.1:${server.address.port}`;

    // GET / serves the 3-tab HTML
    const home = await fetch(`${base}/`);
    expect(home.status).toBe(200);
    const html = await home.text();
    expect(html).toContain('id="ws-labs"');
    expect(html).toContain('id="quota-pill"');

    // GET /api/v1/quota fields
    const quotaRes = await fetch(`${base}/api/v1/quota?userId=alice`);
    expect(quotaRes.status).toBe(200);
    const quota = await quotaRes.json() as Record<string, unknown>;
    expect(quota.userId).toBe('alice');
    expect(typeof quota.remaining).toBe('number');
    expect(typeof quota.limit).toBe('number');
    expect(quota.resetAt).toBeDefined();

    // Register
    const reg = await fetch(`${base}/api/v1/labs/features`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'UI Feature', source: 'https://example.com', capability: 'chat', requirements: [], commercialLicense: 'MIT', estimatedCost: 0, compatibility: 'any' }),
    });
    expect(reg.status).toBe(201);
    const { feature } = await reg.json() as { feature: { id: string } };

    // Benchmark
    const bench = await fetch(`${base}/api/v1/labs/features/${feature.id}/benchmarks`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ suite: 'ui-suite', score: 9, passed: true }),
    });
    expect(bench.status).toBe(200);

    // Promote
    const promote = await fetch(`${base}/api/v1/labs/features/${feature.id}/promote`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvedBy: 'op', approvalNote: 'ok' }),
    });
    expect(promote.status).toBe(200);

    // Rollback
    const rollback = await fetch(`${base}/api/v1/labs/features/${feature.id}/rollback`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rolledBackBy: 'op', reason: 'done' }),
    });
    expect(rollback.status).toBe(200);

    // Audit
    const audit = await fetch(`${base}/api/v1/labs/audit?limit=50`);
    expect(audit.status).toBe(200);
    const auditBody = await audit.json() as { entries: Array<{ action: string }> };
    const actions = auditBody.entries.map((e) => e.action);
    expect(actions).toContain('labs.feature.register');
    expect(actions).toContain('labs.rollback');
  });
});