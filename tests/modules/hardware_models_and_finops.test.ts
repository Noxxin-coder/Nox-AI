import { describe, expect, it, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HardwareProfiler,
  parseNvidiaSmiCsv,
  ModelRecommender,
  MODEL_CATALOG,
  LocalRuntimeManager,
  FinOpsLedger,
  BudgetExceededError,
  estimateCostUsd,
  isLocalProvider,
  type HardwareProfile,
} from '../../src/modules/local_models/index.js';
import { CoreRouter, isLocalAdapter, PrivacyPolicyViolationError, type CompletionProviderAdapter } from '../../src/modules/core_router/index.js';
import { SqliteDriver } from '../../src/modules/memory_system/sqlite_driver.js';
import { createNoxPlatform } from '../../src/modules/platform.js';
import { NoxServer, startNoxServer } from '../../src/server.js';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nox-m4-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
});

function makeProfile(overrides: Partial<HardwareProfile> = {}): HardwareProfile {
  return {
    platform: 'linux',
    arch: 'x64',
    cpuModel: 'Test CPU',
    cpuCores: 8,
    totalRamMb: 16384,
    freeRamMb: 8192,
    freeDiskMb: 100000,
    gpus: [],
    accelerationBackend: 'cpu',
    detectedAt: new Date().toISOString(),
    ...overrides,
  };
}

// ── 1. Hardware Profiler ────────────────────────────────────────────────────
describe('HardwareProfiler', () => {
  it('parses single-GPU nvidia-smi CSV cleanly', () => {
    const gpus = parseNvidiaSmiCsv('NVIDIA GeForce RTX 4090, 24564, 24000');
    expect(gpus).toHaveLength(1);
    expect(gpus[0].name).toContain('RTX 4090');
    expect(gpus[0].vendor).toBe('NVIDIA');
    expect(gpus[0].totalVramMb).toBe(24564);
    expect(gpus[0].freeVramMb).toBe(24000);
  });

  it('parses multi-GPU nvidia-smi CSV cleanly', () => {
    const gpus = parseNvidiaSmiCsv('NVIDIA A100, 40960, 40000\nNVIDIA A100, 40960, 39000');
    expect(gpus).toHaveLength(2);
    expect(gpus[1].freeVramMb).toBe(39000);
  });

  it('returns cuda backend when a GPU is present and cpu when absent', async () => {
    const withGpu = new HardwareProfiler({
      probeGpu: async () => [{ name: 'NVIDIA RTX 3050', vendor: 'NVIDIA', totalVramMb: 6144, freeVramMb: 6000 }],
      probeDisk: async () => 50000,
      probeOs: async () => ({ platform: 'win32', arch: 'x64', cpuModel: 'CPU', cpuCores: 4, totalRamMb: 8192, freeRamMb: 4000 }),
    });
    const profile = await withGpu.getProfile();
    expect(profile.accelerationBackend).toBe('cuda');
    expect(profile.gpus).toHaveLength(1);

    const noGpu = new HardwareProfiler({
      probeGpu: async () => [],
      probeDisk: async () => 50000,
      probeOs: async () => ({ platform: 'win32', arch: 'x64', cpuModel: 'CPU', cpuCores: 4, totalRamMb: 8192, freeRamMb: 4000 }),
    });
    const cpuProfile = await noGpu.getProfile();
    expect(cpuProfile.accelerationBackend).toBe('cpu');
    expect(cpuProfile.gpus).toHaveLength(0);
  });

  it('caches the profile for 10 seconds unless forceRefresh is set', async () => {
    const probeGpu = vi.fn(async () => [] as const);
    const profiler = new HardwareProfiler({ probeGpu, probeDisk: async () => 1000, probeOs: async () => ({ platform: 'x', arch: 'y', cpuModel: 'z', cpuCores: 1, totalRamMb: 100, freeRamMb: 50 }) });
    await profiler.getProfile();
    await profiler.getProfile();
    expect(probeGpu).toHaveBeenCalledTimes(1);
    await profiler.getProfile(true);
    expect(probeGpu).toHaveBeenCalledTimes(2);
  });
});

// ── 2. Model Recommender ────────────────────────────────────────────────────
describe('ModelRecommender', () => {
  const recommender = new ModelRecommender();
  const find = (recs: Awaited<ReturnType<ModelRecommender['recommend']>>, id: string) => recs.find((r) => r.modelId === id)!;

  it('classifies models on a 4 GB VRAM GPU', async () => {
    const profile = makeProfile({ totalRamMb: 16384, gpus: [{ name: '4GB', vendor: 'NVIDIA', totalVramMb: 4096, freeVramMb: 4096 }] });
    const recs = await recommender.recommend(profile, { contextLength: 8192 });
    expect(find(recs, 'llama-3.2-3b').fit).toBe('optimal_gpu');
    expect(find(recs, 'llama-3.3-70b').fit).toBe('incompatible');
    for (const r of recs) {
      expect(['optimal_gpu', 'partial_offload', 'cpu_only', 'incompatible']).toContain(r.fit);
      expect(r.recommendedQuantization).toBeTruthy();
      expect(r.suggestedRuntime).toBeTruthy();
    }
  });

  it('classifies models on a 6 GB RTX 3050', async () => {
    const profile = makeProfile({ totalRamMb: 16384, gpus: [{ name: 'RTX 3050', vendor: 'NVIDIA', totalVramMb: 6144, freeVramMb: 6144 }] });
    const recs = await recommender.recommend(profile);
    expect(find(recs, 'llama-3.2-3b').fit).toBe('optimal_gpu');
  });

  it('classifies models on a 24 GB RTX 4090', async () => {
    const profile = makeProfile({ totalRamMb: 32768, gpus: [{ name: 'RTX 4090', vendor: 'NVIDIA', totalVramMb: 24576, freeVramMb: 24576 }] });
    const recs = await recommender.recommend(profile);
    expect(find(recs, 'qwen2.5-7b').fit).toBe('optimal_gpu');
    expect(find(recs, 'qwen2.5-14b').fit).toBe('optimal_gpu');
  });

  it('classifies models on a CPU-only 16 GB RAM machine', async () => {
    const profile = makeProfile({ totalRamMb: 16384, gpus: [] });
    const recs = await recommender.recommend(profile);
    expect(find(recs, 'qwen2.5-7b').fit).toBe('cpu_only');
    expect(find(recs, 'llama-3.3-70b').fit).toBe('incompatible');
  });

  it('catalog spans the expected size/role tiers', () => {
    expect(MODEL_CATALOG.length).toBeGreaterThanOrEqual(8);
    expect(MODEL_CATALOG.some((m) => m.roles.includes('embedding'))).toBe(true);
  });
});

// ── 3. Local Runtime Manager ────────────────────────────────────────────────
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function streamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } });
}

describe('LocalRuntimeManager', () => {
  it('discovers Ollama installed + loaded models', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/api/tags')) return jsonResponse({ models: [{ name: 'llama3.1:8b', size: 5000000000 }] });
      if (url.endsWith('/api/ps')) return jsonResponse({ models: [{ name: 'llama3.1:8b', size: 5000000000, size_vram: 4000000000 }] });
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;
    const manager = new LocalRuntimeManager({ fetchImpl, idleUnloadMs: 0 });
    const result = await manager.detectRuntimes();
    expect(result.ollama.available).toBe(true);
    expect(result.ollama.models[0].name).toBe('llama3.1:8b');
    expect(result.ollama.loadedModels).toContain('llama3.1:8b');
    expect(result.ollama.models[0].loaded).toBe(true);
    manager.close();
  });

  it('discovers llama.cpp runtime', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/health')) return jsonResponse({ status: 'ok' });
      if (url.endsWith('/v1/models')) return jsonResponse({ data: [{ id: 'local-model' }] });
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;
    const manager = new LocalRuntimeManager({ fetchImpl });
    const result = await manager.detectRuntimes();
    expect(result.llamaCpp.available).toBe(true);
    expect(result.llamaCpp.models[0].name).toBe('local-model');
    manager.close();
  });

  it('unloads an Ollama model with keep_alive: 0', async () => {
    let capturedBody: unknown;
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      capturedBody = init?.body;
      return jsonResponse({});
    }) as unknown as typeof fetch;
    const manager = new LocalRuntimeManager({ fetchImpl });
    const res = await manager.unloadModel('ollama', 'llama3.1:8b');
    expect(res.ok).toBe(true);
    expect(JSON.parse(String(capturedBody))).toMatchObject({ model: 'llama3.1:8b', keep_alive: 0 });
    manager.close();
  });

  it('measures tokens/sec > 0 in a benchmark', async () => {
    const fetchImpl = vi.fn(async () =>
      streamResponse([
        JSON.stringify({ response: 'ok', done: false }) + '\n',
        JSON.stringify({ response: ' fine', done: false }) + '\n',
        JSON.stringify({ response: '', done: true }) + '\n',
      ]),
    ) as unknown as typeof fetch;
    const manager = new LocalRuntimeManager({ fetchImpl });
    const result = await manager.benchmarkModel('ollama', 'llama3.1:8b');
    expect(result.tokensOut).toBeGreaterThan(0);
    expect(result.tokensPerSec).toBeGreaterThan(0);
    manager.close();
  });

  it('auto-unloads after idle timeout and closes cleanly', async () => {
    vi.useFakeTimers();
    const unloadBodies: unknown[] = [];
    const fetchImpl = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      if (init?.body) unloadBodies.push(JSON.parse(String(init.body)));
      return jsonResponse({});
    }) as unknown as typeof fetch;
    const manager = new LocalRuntimeManager({ fetchImpl, idleUnloadMs: 1000 });
    manager.markActivity('ollama', 'idle-model');
    await vi.advanceTimersByTimeAsync(2000);
    expect(unloadBodies.some((b) => (b as { keep_alive?: number }).keep_alive === 0)).toBe(true);
    manager.close();
    expect(manager.isClosed).toBe(true);
  });

  it('rejects non-loopback runtime URLs (SSRF guard)', () => {
    expect(() => new LocalRuntimeManager({ ollamaBaseUrl: 'http://evil.example.com:11434' })).toThrow(/non-loopback/i);
    expect(() => new LocalRuntimeManager({ llamaCppBaseUrl: 'http://10.0.0.5:8080' })).toThrow(/non-loopback/i);
  });

  it('allows remote runtime when explicitly opted in', () => {
    expect(() => new LocalRuntimeManager({ ollamaBaseUrl: 'http://10.0.0.5:11434', allowRemote: true })).not.toThrow();
  });
});

// ── 4. Hard Privacy Gate ────────────────────────────────────────────────────
interface MockAdapterHandle {
  adapter: CompletionProviderAdapter;
  complete: ReturnType<typeof vi.fn>;
  stream: ReturnType<typeof vi.fn>;
}

function makeAdapter(id: string, baseUrl: string | undefined, behavior: 'ok' | 'transient'): MockAdapterHandle {
  const complete = vi.fn(async () => {
    if (behavior === 'transient') throw new Error('network failure');
    return { content: `${id} reply`, providerId: id, model: 'm', capability: 'chat' as const, attempts: [id], fallbackUsed: false };
  });
  const stream = vi.fn(async (_req: unknown, onToken: (t: string) => void) => {
    if (behavior === 'transient') throw new Error('network failure');
    onToken(`${id} reply`);
    return { content: `${id} reply`, providerId: id, model: 'm', capability: 'chat' as const, attempts: [id], fallbackUsed: false };
  });
  const adapter = { id, capabilities: ['chat'], configured: true, complete, stream } as unknown as CompletionProviderAdapter;
  return { adapter, complete, stream };
}

describe('CoreRouter privacy gate', () => {
  it('isLocalAdapter is true only for loopback/local adapters', () => {
    expect(isLocalAdapter({ id: 'nox-ai-core', kind: 'x', capabilities: ['chat'], configured: true, baseUrl: 'http://127.0.0.1:11434' })).toBe(true);
    expect(isLocalAdapter({ id: 'ollama', kind: 'x', capabilities: ['chat'], configured: true })).toBe(true);
    expect(isLocalAdapter({ id: 'gemini', kind: 'x', capabilities: ['chat'], configured: true, baseUrl: 'https://x.googleapis.com' })).toBe(false);
    expect(isLocalAdapter({ id: 'anthropic', kind: 'x', capabilities: ['chat'], configured: true })).toBe(false);
    expect(isLocalAdapter({ id: 'nox-ai-core', kind: 'x', capabilities: ['chat'], configured: true, baseUrl: 'https://api.openai.com' })).toBe(false);
  });

  it('privacyMode local makes 0 cloud calls even when the local adapter fails', async () => {
    const local = makeAdapter('nox-ai-core', 'http://127.0.0.1:11434', 'transient');
    const gemini = makeAdapter('gemini', 'https://generativelanguage.googleapis.com', 'ok');
    const anthropic = makeAdapter('anthropic', 'https://api.anthropic.com', 'ok');
    const router = new CoreRouter({
      adapters: [
        { adapter: local.adapter, registration: { id: 'nox-ai-core', kind: 'x', capabilities: ['chat'], configured: true, baseUrl: 'http://127.0.0.1:11434' } },
        { adapter: gemini.adapter, registration: { id: 'gemini', kind: 'x', capabilities: ['chat'], configured: true, baseUrl: 'https://generativelanguage.googleapis.com' } },
        { adapter: anthropic.adapter, registration: { id: 'anthropic', kind: 'x', capabilities: ['chat'], configured: true, baseUrl: 'https://api.anthropic.com' } },
      ],
    });
    await expect(
      router.complete({ messages: [{ role: 'user', content: 'hi' }], capability: 'chat', mode: 'normal', privacyMode: 'local' }),
    ).rejects.toBeInstanceOf(PrivacyPolicyViolationError);
    expect(gemini.complete).toHaveBeenCalledTimes(0);
    expect(anthropic.complete).toHaveBeenCalledTimes(0);
    expect(local.complete).toHaveBeenCalledTimes(1);
  });

  it('privacyMode local stream() makes 0 cloud calls even when the local adapter fails', async () => {
    const local = makeAdapter('nox-ai-core', 'http://127.0.0.1:11434', 'transient');
    const gemini = makeAdapter('gemini', 'https://generativelanguage.googleapis.com', 'ok');
    const anthropic = makeAdapter('anthropic', 'https://api.anthropic.com', 'ok');
    const router = new CoreRouter({
      adapters: [
        { adapter: local.adapter, registration: { id: 'nox-ai-core', kind: 'x', capabilities: ['chat'], configured: true, baseUrl: 'http://127.0.0.1:11434' } },
        { adapter: gemini.adapter, registration: { id: 'gemini', kind: 'x', capabilities: ['chat'], configured: true, baseUrl: 'https://generativelanguage.googleapis.com' } },
        { adapter: anthropic.adapter, registration: { id: 'anthropic', kind: 'x', capabilities: ['chat'], configured: true, baseUrl: 'https://api.anthropic.com' } },
      ],
    });
    await expect(
      router.stream({ messages: [{ role: 'user', content: 'hi' }], capability: 'chat', mode: 'normal', privacyMode: 'local' }, () => undefined),
    ).rejects.toBeInstanceOf(PrivacyPolicyViolationError);
    expect(gemini.stream).toHaveBeenCalledTimes(0);
    expect(anthropic.stream).toHaveBeenCalledTimes(0);
    expect(local.stream).toHaveBeenCalledTimes(1);
  });

  it('hybrid mode fails over to cloud normally', async () => {
    const local = makeAdapter('nox-ai-core', 'http://127.0.0.1:11434', 'transient');
    const gemini = makeAdapter('gemini', 'https://generativelanguage.googleapis.com', 'ok');
    const router = new CoreRouter({
      adapters: [
        { adapter: local.adapter, registration: { id: 'nox-ai-core', kind: 'x', capabilities: ['chat'], configured: true, baseUrl: 'http://127.0.0.1:11434' } },
        { adapter: gemini.adapter, registration: { id: 'gemini', kind: 'x', capabilities: ['chat'], configured: true, baseUrl: 'https://generativelanguage.googleapis.com' } },
      ],
    });
    const result = await router.complete({ messages: [{ role: 'user', content: 'hi' }], capability: 'chat', mode: 'normal', privacyMode: 'hybrid' });
    expect(result.providerId).toBe('gemini');
    expect(gemini.complete).toHaveBeenCalledTimes(1);
  });
});

// ── 5. FinOps Ledger & Spend Cap ────────────────────────────────────────────
describe('FinOpsLedger', () => {
  it('persists usage and budgets across close/reopen', () => {
    const dir = makeTempDir();
    const dbPath = join(dir, 'noxxin.db');
    const driver1 = new SqliteDriver({ mode: 'file', dbPath });
    driver1.open();
    const ledger1 = new FinOpsLedger({ driver: driver1 });
    ledger1.open();
    ledger1.record({ userId: 'u1', providerId: 'gemini', modelId: 'gemini-x', privacyMode: 'cloud', tokensIn: 1000, tokensOut: 500, estimatedCostUsd: 0.01, latencyMs: 120, tokensPerSec: 4 });
    ledger1.setBudget('u1', { dailyUsdLimit: 5, monthlyUsdLimit: 50 });
    ledger1.close();
    driver1.close();

    const driver2 = new SqliteDriver({ mode: 'file', dbPath });
    driver2.open();
    const ledger2 = new FinOpsLedger({ driver: driver2 });
    ledger2.open();
    const summary = ledger2.summary('u1');
    expect(summary.todayTokensIn).toBe(1000);
    expect(summary.budget.dailyUsdLimit).toBe(5);
    expect(summary.byProvider.length).toBe(1);
    ledger2.close();
    driver2.close();
  });

  it('blocks paid cloud once the daily cap is hit but still allows $0 local', () => {
    const ledger = new FinOpsLedger();
    ledger.open();
    ledger.setBudget('u2', { dailyUsdLimit: 0.001, monthlyUsdLimit: 0 });
    ledger.record({ userId: 'u2', providerId: 'gemini', modelId: 'g', privacyMode: 'cloud', tokensIn: 1_000_000, tokensOut: 0, estimatedCostUsd: estimateCostUsd('gemini', 1_000_000, 0), latencyMs: 10, tokensPerSec: 1 });
    expect(() => ledger.checkBudget('u2', 'gemini', 'cloud')).toThrow(BudgetExceededError);
    expect(() => ledger.checkBudget('u2', 'ollama', 'local')).not.toThrow();
    expect(isLocalProvider('ollama')).toBe(true);
    expect(isLocalProvider('gemini')).toBe(false);
  });
});

// ── 6. Live HTTP round-trip ─────────────────────────────────────────────────
describe('M4 HTTP endpoints', () => {
  it('serves hardware, models and finops routes on an ephemeral port and stops cleanly', async () => {
    const dir = makeTempDir();
    const server = await startNoxServer({ port: 0, dataDirectory: dir, skipBrowserGuard: true });
    const { port } = server.address;
    const base = `http://127.0.0.1:${port}`;
    const headers = { 'x-nox-user-id': 'http-user', 'Content-Type': 'application/json' };
    try {
      const hw = await fetch(`${base}/api/v1/hardware/profile`, { headers });
      expect(hw.status).toBe(200);
      const hwJson = (await hw.json()) as { profile: HardwareProfile };
      expect(hwJson.profile).toBeTruthy();

      const rec = await fetch(`${base}/api/v1/models/recommendations?contextLength=4096`, { headers });
      expect(rec.status).toBe(200);
      const recJson = (await rec.json()) as { recommendations: unknown[] };
      expect(recJson.recommendations.length).toBeGreaterThan(0);

      const local = await fetch(`${base}/api/v1/models/local`, { headers });
      expect(local.status).toBe(200);

      const budget = await fetch(`${base}/api/v1/finops/budget`, { method: 'PUT', headers, body: JSON.stringify({ dailyUsdLimit: 1, monthlyUsdLimit: 10 }) });
      expect(budget.status).toBe(200);

      const summary = await fetch(`${base}/api/v1/finops/summary`, { headers });
      expect(summary.status).toBe(200);
      const summaryJson = (await summary.json()) as { budget: { dailyUsdLimit: number } };
      expect(summaryJson.budget.dailyUsdLimit).toBe(1);

      const missing = await fetch(`${base}/api/v1/hardware/profile`);
      expect(missing.status).toBe(400);

      const badUnload = await fetch(`${base}/api/v1/models/local/unload`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ runtime: 'invalid', model: 'm' }),
      });
      expect(badUnload.status).toBe(400);

      const badBench = await fetch(`${base}/api/v1/models/local/benchmark`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ runtime: 'invalid', model: 'm' }),
      });
      expect(badBench.status).toBe(400);
    } finally {
      await server.stop();
    }
  }, 20_000);

  it('returns 403 PRIVACY_POLICY_BLOCKED when privacyMode local has no local adapter and 402 FINOPS_BUDGET_EXCEEDED when budget capped', async () => {
    const dir = makeTempDir();
    const server = await startNoxServer({
      port: 0,
      dataDirectory: dir,
      skipBrowserGuard: true,
      modelConfig: {
        provider: 'openai',
        baseUrl: 'https://api.openai.com',
        model: 'gpt-4o',
      },
    });
    const { port } = server.address;
    const base = `http://127.0.0.1:${port}`;
    const headers = { 'x-nox-user-id': 'gate-user', 'Content-Type': 'application/json' };
    try {
      const blockedChat = await fetch(`${base}/api/v1/platform/chat`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ message: 'hi', userId: 'gate-user', privacyMode: 'local' }),
      });
      expect(blockedChat.status).toBe(403);
      const blockedJson = (await blockedChat.json()) as { error: { code: string } };
      expect(blockedJson.error.code).toBe('PRIVACY_POLICY_BLOCKED');

      const blockedStream = await fetch(`${base}/api/v1/platform/chat/stream`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ message: 'hi', userId: 'gate-user', privacyMode: 'local' }),
      });
      expect(blockedStream.status).toBe(403);

      // Exceed budget for gate-user on gemini and verify 402 FINOPS_BUDGET_EXCEEDED
      const prevGeminiKey = process.env.NOX_GEMINI_API_KEY;
      process.env.NOX_GEMINI_API_KEY = 'test-key';
      try {
        const dir2 = makeTempDir();
        const platform2 = await createNoxPlatform({ dataDir: dir2 });
        platform2.finopsLedger.setBudget('gate-user', { dailyUsdLimit: 0.001, monthlyUsdLimit: 1 });
        platform2.finopsLedger.record({
          userId: 'gate-user',
          providerId: 'gemini',
          modelId: 'gemini-2.5-flash',
          privacyMode: 'cloud',
          tokensIn: 10000,
          tokensOut: 5000,
          estimatedCostUsd: 0.05,
          latencyMs: 100,
          tokensPerSec: 50,
        });
        const server2 = new NoxServer({
          port: 0,
          dataDirectory: dir2,
          skipBrowserGuard: true,
          platform: platform2,
        });
        await server2.start();
        const base2 = `http://127.0.0.1:${server2.address.port}`;
        try {
          const cappedChat = await fetch(`${base2}/api/v1/platform/chat`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ message: 'hi', userId: 'gate-user', providerId: 'gemini' }),
          });
          expect(cappedChat.status).toBe(402);
          const cappedJson = (await cappedChat.json()) as { error: { code: string } };
          expect(cappedJson.error.code).toBe('FINOPS_BUDGET_EXCEEDED');

          const cappedStream = await fetch(`${base2}/api/v1/platform/chat/stream`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ message: 'hi', userId: 'gate-user', providerId: 'gemini' }),
          });
          expect(cappedStream.status).toBe(402);

          // Local $0 models remain allowed (not 402) even while cloud budget is exhausted.
          const localAllowed = await fetch(`${base2}/api/v1/platform/chat`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ message: 'hi', userId: 'gate-user', privacyMode: 'local' }),
          });
          expect(localAllowed.status).not.toBe(402);
        } finally {
          await server2.stop();
          platform2.close();
        }
      } finally {
        if (prevGeminiKey === undefined) delete process.env.NOX_GEMINI_API_KEY;
        else process.env.NOX_GEMINI_API_KEY = prevGeminiKey;
      }
    } finally {
      await server.stop();
    }
  }, 20_000);
});