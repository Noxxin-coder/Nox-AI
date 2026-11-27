import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { NoxServer } from '../../src/server.js';
import { createNoxPlatform } from '../../src/modules/platform.js';
import { CoreRouter } from '../../src/modules/core_router/router.js';
import type { CompletionProviderAdapter } from '../../src/modules/core_router/router.js';
import type { CompletionRequest, CompletionResult } from '../../src/modules/core_router/provider_types.js';
import { FileSystemSkillLoader, SkillRegistry } from '../../src/modules/skill_registry/index.js';
import {
  SkillEvalRunner,
  InMemoryEvalRunStore,
  PersistentEvalRunStore,
  InMemoryEvolutionRegistry,
  type SkillEvalRunReport,
} from '../../src/modules/labs_evolution/index.js';
import { createAuditLogger } from '../../src/modules/security_guard/index.js';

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

async function newDataDir(prefix = 'nox-eval-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function skillsDir(): string {
  return resolve(__dirname, '..', '..', 'skills');
}

async function loadRegistry(): Promise<SkillRegistry> {
  const loader = new FileSystemSkillLoader();
  const registry = new SkillRegistry({ loader });
  await registry.loadAllSkillPacks(skillsDir());
  return registry;
}

function stubAdapter(
  id: string,
  behavior: (request: CompletionRequest) => Promise<CompletionResult>,
): CompletionProviderAdapter {
  return {
    id,
    capabilities: ['chat'],
    configured: true,
    complete: behavior,
    stream: async (req, onToken) => {
      const r = await behavior(req);
      if (r.content) onToken(r.content);
      return r;
    },
  };
}

function okResult(id: string, content: string): CompletionResult {
  return { content, providerId: id, model: 'mock', capability: 'chat', attempts: [id], fallbackUsed: false };
}

function makeReport(id: string, overrides: Partial<SkillEvalRunReport> = {}): SkillEvalRunReport {
  return {
    id,
    startedAt: '2026-01-01T00:00:00.000Z',
    completedAt: '2026-01-01T00:00:01.000Z',
    dryRun: true,
    providerId: 'dry-run',
    passThreshold: 0.8,
    totalCases: 2,
    passedCases: 2,
    failedCases: 0,
    passRate: 1,
    passed: true,
    perSkill: [],
    caseResults: [],
    ...overrides,
  };
}

afterEach(() => {
  restoreEnv();
});

afterAll(async () => {
  for (const s of servers) await s.stop().catch(() => undefined);
  for (const d of tempDirs) await rm(d, { recursive: true, force: true }).catch(() => undefined);
  restoreEnv();
});

// ── 1. Dry-run full 10-skill validation ───────────────────────────────────

describe('SkillEvalRunner dry-run (all 10 skills)', () => {
  it('validates every skill manifest & eval case with 0 LLM calls', async () => {
    const registry = await loadRegistry();
    let llmCalls = 0;
    const router = new CoreRouter({
      adapters: [
        {
          adapter: stubAdapter('spy', async () => {
            llmCalls += 1;
            return okResult('spy', 'should not be called');
          }),
          registration: { id: 'spy', kind: 'mock', capabilities: ['chat'], configured: true },
        },
      ],
    });
    const store = new InMemoryEvalRunStore();
    const runner = new SkillEvalRunner({
      skillRegistry: registry,
      router,
      labs: new InMemoryEvolutionRegistry(),
      auditLogger: createAuditLogger(),
      evalStore: store,
    });

    const report = await runner.run({ dryRun: true });

    expect(llmCalls).toBe(0);
    expect(report.dryRun).toBe(true);
    expect(report.providerId).toBe('dry-run');
    expect(report.perSkill.length).toBe(10);
    expect(report.totalCases).toBeGreaterThanOrEqual(20);
    expect(report.caseResults.length).toBe(report.totalCases);
    expect(report.passed).toBe(true);
    expect(report.passRate).toBe(1);
    for (const result of report.caseResults) {
      expect(result.latencyMs).toBe(0);
      expect(result.responsePreview).toBe('');
      expect(result.passed).toBe(true);
    }
    expect(store.count()).toBe(1);
  });
});

// ── 2. Live injected-provider scoring & failure isolation ─────────────────

describe('SkillEvalRunner live scoring', () => {
  it('passes when the adapter matches expected keywords (passRate === 1)', async () => {
    const registry = await loadRegistry();
    const router = new CoreRouter({
      adapters: [
        {
          adapter: stubAdapter('mock', async () => okResult('mock', 'The implementation should be correct, complete, with proper function review and code type safety.')),
          registration: { id: 'mock', kind: 'mock', capabilities: ['chat'], configured: true },
        },
      ],
    });
    const runner = new SkillEvalRunner({
      skillRegistry: registry,
      router,
      labs: new InMemoryEvolutionRegistry(),
      auditLogger: createAuditLogger(),
      evalStore: new InMemoryEvalRunStore(),
    });

    const report = await runner.run({ skillIds: ['coding-software'], providerId: 'mock' });
    expect(report.totalCases).toBe(2);
    expect(report.passedCases).toBe(2);
    expect(report.failedCases).toBe(0);
    expect(report.passRate).toBe(1);
    expect(report.passed).toBe(true);
    expect(report.providerId).toBe('mock');
  });

  it('fails with an empty adapter and reports accurate failedCases', async () => {
    const registry = await loadRegistry();
    const router = new CoreRouter({
      adapters: [
        {
          adapter: stubAdapter('mock', async () => okResult('mock', '   ')),
          registration: { id: 'mock', kind: 'mock', capabilities: ['chat'], configured: true },
        },
      ],
    });
    const runner = new SkillEvalRunner({
      skillRegistry: registry,
      router,
      labs: new InMemoryEvolutionRegistry(),
      auditLogger: createAuditLogger(),
      evalStore: new InMemoryEvalRunStore(),
    });

    const report = await runner.run({ skillIds: ['coding-software'] });
    expect(report.passed).toBe(false);
    expect(report.passedCases).toBe(0);
    expect(report.failedCases).toBe(report.totalCases);
    expect(report.passRate).toBe(0);
    for (const result of report.caseResults) {
      expect(result.passed).toBe(false);
      expect(result.reason).toBe('empty_response');
    }
  });

  it('isolates a throwing case without crashing the run', async () => {
    const registry = await loadRegistry();
    const router = new CoreRouter({
      adapters: [
        {
          adapter: stubAdapter('mock', async () => {
            throw new Error('boom');
          }),
          registration: { id: 'mock', kind: 'mock', capabilities: ['chat'], configured: true },
        },
      ],
    });
    const runner = new SkillEvalRunner({
      skillRegistry: registry,
      router,
      labs: new InMemoryEvolutionRegistry(),
      auditLogger: createAuditLogger(),
      evalStore: new InMemoryEvalRunStore(),
    });

    const report = await runner.run({ skillIds: ['health-wellness-info'] });
    expect(report.caseResults.length).toBe(report.totalCases);
    expect(report.passed).toBe(false);
    for (const result of report.caseResults) {
      expect(result.passed).toBe(false);
      expect(result.reason).toBe('error');
      expect(result.error).toBeDefined();
    }
  });

  it('isolates a per-case timeout without dangling timers', async () => {
    const registry = await loadRegistry();
    const router = new CoreRouter({
      adapters: [
        {
          adapter: stubAdapter('mock', (req) => new Promise<CompletionResult>((_resolve, reject) => {
            req.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          })),
          registration: { id: 'mock', kind: 'mock', capabilities: ['chat'], configured: true },
        },
      ],
    });
    const runner = new SkillEvalRunner({
      skillRegistry: registry,
      router,
      labs: new InMemoryEvolutionRegistry(),
      auditLogger: createAuditLogger(),
      evalStore: new InMemoryEvalRunStore(),
      caseTimeoutMs: 40,
    });

    const started = Date.now();
    const report = await runner.run({ skillIds: ['coding-software'] });
    const elapsed = Date.now() - started;
    expect(report.caseResults.length).toBe(report.totalCases);
    expect(report.passed).toBe(false);
    for (const result of report.caseResults) {
      expect(result.reason).toBe('timeout');
      expect(result.passed).toBe(false);
    }
    // Bounded: two 40ms timeouts at concurrency 2 should finish well under 1s.
    expect(elapsed).toBeLessThan(1000);
  });

  it('rejects an unconfigured provider with a typed error (no history corruption)', async () => {
    const registry = await loadRegistry();
    const router = new CoreRouter({
      adapters: [
        { adapter: stubAdapter('mock', async () => okResult('mock', 'x')), registration: { id: 'mock', kind: 'mock', capabilities: ['chat'], configured: false } },
      ],
    });
    const store = new InMemoryEvalRunStore();
    const runner = new SkillEvalRunner({
      skillRegistry: registry,
      router,
      labs: new InMemoryEvolutionRegistry(),
      auditLogger: createAuditLogger(),
      evalStore: store,
    });
    await expect(runner.run({ providerId: 'mock' })).rejects.toThrow(/not configured/i);
    expect(store.count()).toBe(0);
  });
});

// ── 3. Persistence & ring buffer ──────────────────────────────────────────

describe('PersistentEvalRunStore', () => {
  it('reloads exact reports from a fresh instance on the same dataDir', async () => {
    const dir = await newDataDir();
    const store1 = new PersistentEvalRunStore({ dataDir: dir });
    const reports = [makeReport('a'), makeReport('b', { passed: false, passRate: 0.5 }), makeReport('c')];
    for (const r of reports) store1.save(r);

    const store2 = new PersistentEvalRunStore({ dataDir: dir });
    expect(store2.count()).toBe(3);
    for (const r of reports) {
      expect(store2.get(r.id)).toEqual(r);
    }
    // Newest first.
    expect(store2.list().map((r) => r.id)).toEqual(['c', 'b', 'a']);
    expect(store2.list(2).map((r) => r.id)).toEqual(['c', 'b']);
  });

  it('caps at the 50 newest runs (ring buffer)', async () => {
    const dir = await newDataDir();
    const store = new PersistentEvalRunStore({ dataDir: dir });
    for (let i = 0; i < 55; i++) {
      store.save(makeReport(`run-${i}`));
    }
    expect(store.count()).toBe(50);
    const reloaded = new PersistentEvalRunStore({ dataDir: dir });
    expect(reloaded.count()).toBe(50);
    expect(reloaded.get('run-0')).toBeUndefined();
    expect(reloaded.get('run-4')).toBeUndefined();
    expect(reloaded.get('run-5')).toBeDefined();
    expect(reloaded.get('run-54')).toBeDefined();
    expect(reloaded.list()[0]!.id).toBe('run-54');
  });
});

// ── 4. End-to-end Labs benchmark bridge & Operator RBAC ───────────────────

interface StartOpts {
  readonly authMode?: string;
  readonly apiTokens?: string;
  readonly adminTokens?: string;
}

async function startServer(opts: StartOpts = {}): Promise<{ server: NoxServer; dataDir: string }> {
  if (opts.authMode !== undefined) { backupEnv('NOX_AUTH_MODE'); process.env.NOX_AUTH_MODE = opts.authMode; }
  if (opts.apiTokens !== undefined) { backupEnv('NOX_API_TOKENS'); process.env.NOX_API_TOKENS = opts.apiTokens; }
  if (opts.adminTokens !== undefined) { backupEnv('NOX_ADMIN_TOKENS'); process.env.NOX_ADMIN_TOKENS = opts.adminTokens; }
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
  return { server, dataDir };
}

function base(server: NoxServer): string {
  return `http://127.0.0.1:${server.address.port}`;
}

const ADMIN = { Authorization: 'Bearer admin-tok' };
const USER = { Authorization: 'Bearer user-tok' };

describe('POST /api/v1/labs/evals/run RBAC (token mode)', () => {
  it('missing token -> 401', async () => {
    const { server } = await startServer({ authMode: 'token', apiTokens: 'user-tok:alice', adminTokens: 'admin-tok:operator' });
    const res = await fetch(`${base(server)}/api/v1/labs/evals/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dryRun: true }),
    });
    expect(res.status).toBe(401);
  });

  it('regular user token -> 403 + audit denial', async () => {
    const { server } = await startServer({ authMode: 'token', apiTokens: 'user-tok:alice', adminTokens: 'admin-tok:operator' });
    const res = await fetch(`${base(server)}/api/v1/labs/evals/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...USER },
      body: JSON.stringify({ dryRun: true }),
    });
    expect(res.status).toBe(403);
    // The operator-denied audit entry is written asynchronously (fire-and-forget);
    // poll briefly instead of asserting immediately to avoid a race.
    let denied = false;
    for (let attempt = 0; attempt < 20 && !denied; attempt++) {
      const audit = await fetch(`${base(server)}/api/v1/labs/audit?limit=200`, { headers: ADMIN });
      const body = await audit.json() as { entries: Array<{ action: string; outcome: string }> };
      denied = body.entries.some((e) => e.action === 'labs.operator.denied' && e.outcome === 'denied');
      if (!denied) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    expect(denied).toBe(true);
  });

  it('admin token -> 201 with full report', async () => {
    const { server } = await startServer({ authMode: 'token', apiTokens: 'user-tok:alice', adminTokens: 'admin-tok:operator' });
    const res = await fetch(`${base(server)}/api/v1/labs/evals/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...ADMIN },
      body: JSON.stringify({ dryRun: true }),
    });
    expect(res.status).toBe(201);
    const report = await res.json() as SkillEvalRunReport;
    expect(report.dryRun).toBe(true);
    expect(report.perSkill.length).toBe(10);
    expect(report.totalCases).toBeGreaterThanOrEqual(20);
    expect(report.passed).toBe(true);
  });

  it('unknown recordToFeatureId -> 404 BEFORE provider check (no LLM call)', async () => {
    // Live (dryRun false) with an unconfigured provider: feature pre-flight must win -> 404, not 503.
    const { server } = await startServer({ authMode: 'token', apiTokens: 'user-tok:alice', adminTokens: 'admin-tok:operator' });
    const res = await fetch(`${base(server)}/api/v1/labs/evals/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...ADMIN },
      body: JSON.stringify({ dryRun: false, recordToFeatureId: 'does-not-exist' }),
    });
    expect(res.status).toBe(404);
  });

  it('invalid passThreshold -> 400', async () => {
    const { server } = await startServer({ authMode: 'token', apiTokens: 'user-tok:alice', adminTokens: 'admin-tok:operator' });
    const res = await fetch(`${base(server)}/api/v1/labs/evals/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...ADMIN },
      body: JSON.stringify({ dryRun: true, passThreshold: 5 }),
    });
    expect(res.status).toBe(400);
  });

  it('unknown skillId -> 400', async () => {
    const { server } = await startServer({ authMode: 'token', apiTokens: 'user-tok:alice', adminTokens: 'admin-tok:operator' });
    const res = await fetch(`${base(server)}/api/v1/labs/evals/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...ADMIN },
      body: JSON.stringify({ dryRun: true, skillIds: ['no-such-skill'] }),
    });
    expect(res.status).toBe(400);
  });
});

describe('Labs benchmark bridge + promotion gate', () => {
  it('records a benchmark from a passing eval and unlocks promote (200)', async () => {
    const { server } = await startServer({ authMode: 'local' });
    const b = base(server);

    const reg = await fetch(`${b}/api/v1/labs/features`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Eval Bridge Feature', source: 'internal', capability: 'chat', commercialLicense: 'MIT' }),
    });
    expect(reg.status).toBe(201);
    const { feature } = await reg.json() as { feature: { id: string } };

    const run = await fetch(`${b}/api/v1/labs/evals/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dryRun: true, recordToFeatureId: feature.id }),
    });
    expect(run.status).toBe(201);
    const report = await run.json() as SkillEvalRunReport;
    expect(report.passed).toBe(true);
    expect(report.recordedBenchmark).toBeDefined();
    expect(report.recordedBenchmark!.featureId).toBe(feature.id);
    expect(report.recordedBenchmark!.score).toBeGreaterThan(0);

    const promote = await fetch(`${b}/api/v1/labs/features/${feature.id}/promote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvedBy: 'operator1', approvalNote: 'eval passed' }),
    });
    expect(promote.status).toBe(200);
  });
});

describe('Eval run persistence across restart', () => {
  it('GET /api/v1/labs/evals and /:id return persisted reports after restart', async () => {
    const dataDir = await newDataDir();
    const platform1 = await createNoxPlatform({ dataDir });
    const s1 = new NoxServer({ dataDirectory: dataDir, port: 0, platform: platform1, rateLimitConfig: { generalPerMin: 100000, chatPerMin: 0, studioPerMin: 0 } });
    await s1.start();
    servers.push(s1);
    const run1 = await fetch(`http://127.0.0.1:${s1.address.port}/api/v1/labs/evals/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dryRun: true }),
    });
    expect(run1.status).toBe(201);
    const report1 = await run1.json() as SkillEvalRunReport;
    await s1.stop().catch(() => undefined);

    const platform2 = await createNoxPlatform({ dataDir });
    const s2 = new NoxServer({ dataDirectory: dataDir, port: 0, platform: platform2, rateLimitConfig: { generalPerMin: 100000, chatPerMin: 0, studioPerMin: 0 } });
    await s2.start();
    servers.push(s2);
    const b2 = `http://127.0.0.1:${s2.address.port}`;

    const list = await fetch(`${b2}/api/v1/labs/evals`);
    expect(list.status).toBe(200);
    const listBody = await list.json() as { runs: SkillEvalRunReport[]; limit: number };
    expect(listBody.limit).toBe(50);
    expect(listBody.runs.some((r) => r.id === report1.id)).toBe(true);

    const get = await fetch(`${b2}/api/v1/labs/evals/${report1.id}`);
    expect(get.status).toBe(200);
    const fetched = await get.json() as SkillEvalRunReport;
    expect(fetched.id).toBe(report1.id);
    expect(fetched.totalCases).toBe(report1.totalCases);

    const missing = await fetch(`${b2}/api/v1/labs/evals/nonexistent`);
    expect(missing.status).toBe(404);
  });

  it('GET /api/v1/labs/evals?limit clamps to 1..50', async () => {
    const { server } = await startServer({ authMode: 'local' });
    const res = await fetch(`${base(server)}/api/v1/labs/evals?limit=9999`);
    expect(res.status).toBe(200);
    const body = await res.json() as { limit: number };
    expect(body.limit).toBe(50);
  });
});
