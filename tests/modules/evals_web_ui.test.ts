import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { NoxServer } from '../../src/server.js';
import { createNoxPlatform } from '../../src/modules/platform.js';

const servers: NoxServer[] = [];
const tempDirs: string[] = [];

async function newDataDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'nox-evals-ui-'));
  tempDirs.push(dir);
  return dir;
}

afterAll(async () => {
  for (const s of servers) await s.stop().catch(() => undefined);
  for (const d of tempDirs) await rm(d, { recursive: true, force: true }).catch(() => undefined);
});

function htmlPath(): string {
  return resolve(__dirname, '..', '..', 'src', 'web', 'index.html');
}

// ── 1. Static structure & security checks ─────────────────────────────────

describe('Automated Skill Evals static UI', () => {
  const html = readFileSync(htmlPath(), 'utf8');

  it('references the eval run + history endpoints', () => {
    expect(html).toContain('/api/v1/labs/evals/run');
    expect(html).toContain('/api/v1/labs/evals');
    expect(html).toContain('Automated Skill Evals');
  });

  it('defaults the Dry Run checkbox to checked', () => {
    expect(html).toMatch(/id="eval-dryrun"[^>]*\schecked/);
  });

  it('Eval UI JS region uses zero innerHTML/token-storage sinks', () => {
    const start = html.indexOf('Automated Skill Evals UI');
    const endMarker = "document.querySelector('#quota-pill')?.addEventListener('click'";
    const end = html.indexOf(endMarker, start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const region = html.slice(start, end);
    for (const forbidden of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'onclick=', 'localStorage', 'sessionStorage']) {
      expect(region.includes(forbidden)).toBe(false);
    }
  });

  it('Eval form markup has no inline onclick handlers', () => {
    const start = html.indexOf('id="eval-form"');
    const end = html.indexOf('id="eval-detail"', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const region = html.slice(start, end);
    expect(region.includes('onclick=')).toBe(false);
  });
});

// ── 2. Live HTTP round-trip contract ──────────────────────────────────────

describe('Skill Evals HTTP contract', () => {
  it('serves the UI, runs a linked dry-run eval, persists it, and unlocks promote', async () => {
    const dataDir = await newDataDir();
    const platform = await createNoxPlatform({ dataDir });
    const server = new NoxServer({
      dataDirectory: dataDir,
      port: 0,
      platform,
      rateLimitConfig: { generalPerMin: 100000, chatPerMin: 0, studioPerMin: 0 },
    });
    await server.start();
    servers.push(server);
    const b = `http://127.0.0.1:${server.address.port}`;

    const home = await fetch(`${b}/`);
    expect(home.status).toBe(200);
    const homeHtml = await home.text();
    expect(homeHtml).toContain('Automated Skill Evals');

    const reg = await fetch(`${b}/api/v1/labs/features`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Eval UI Feature', source: 'internal', capability: 'chat', commercialLicense: 'MIT' }),
    });
    expect(reg.status).toBe(201);
    const { feature } = await reg.json() as { feature: { id: string } };

    // Exact payload the Eval UI builds for a default Dry Run linked to a feature.
    const payload = { dryRun: true, passThreshold: 0.8, recordToFeatureId: feature.id };
    const run = await fetch(`${b}/api/v1/labs/evals/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(run.status).toBe(201);
    const report = await run.json() as { id: string; totalCases: number; passed: boolean; passedCases: number; recordedBenchmark?: unknown };
    expect(report.totalCases).toBe(20);
    expect(report.passed).toBe(true);
    expect(report.recordedBenchmark).toBeDefined();

    const list = await fetch(`${b}/api/v1/labs/evals`);
    expect(list.status).toBe(200);
    const listBody = await list.json() as { runs: Array<{ id: string }> };
    expect(listBody.runs.some((r) => r.id === report.id)).toBe(true);

    const get = await fetch(`${b}/api/v1/labs/evals/${report.id}`);
    expect(get.status).toBe(200);
    const fetched = await get.json() as { id: string; totalCases: number };
    expect(fetched.id).toBe(report.id);
    expect(fetched.totalCases).toBe(20);

    const promote = await fetch(`${b}/api/v1/labs/features/${feature.id}/promote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvedBy: 'operator1', approvalNote: 'eval passed' }),
    });
    expect(promote.status).toBe(200);
  });
});