import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BinaryManager,
  FinOpsLedger,
  HardwareProfiler,
  ModelHubManager,
  SovereignEmbeddingsManager,
  SovereignEngineManager,
  estimateCostUsd,
  isLocalProvider,
} from '../../src/modules/local_models/index.js';
import { SqliteMemoryEngine } from '../../src/modules/memory_system/sqlite_memory_engine.js';
import { ProviderNotConfiguredError } from '../../src/modules/core_router/errors.js';

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

describe('SovereignEmbeddingsManager', () => {
  it('enforces strict loopback guard and rejects external embedding URLs', () => {
    expect(() => new SovereignEmbeddingsManager({ baseUrl: 'https://api.openai.com/v1' })).toThrow(/non-loopback/i);
    expect(() => new SovereignEmbeddingsManager({ baseUrl: 'http://192.168.1.50:8080' })).toThrow(/non-loopback/i);

    const ok127 = new SovereignEmbeddingsManager({ baseUrl: 'http://127.0.0.1:4444/' });
    expect(ok127.isConfigured()).toBe(true);
    expect(ok127.getBaseUrl()).toBe('http://127.0.0.1:4444');

    const okLocalhost = new SovereignEmbeddingsManager({ baseUrl: 'http://localhost:8080' });
    expect(okLocalhost.isConfigured()).toBe(true);
  });

  it('tracks live SovereignEngine state and throws ProviderNotConfiguredError when stopped', async () => {
    const dir = tempDir('nox-emb-');
    const engine = new SovereignEngineManager({
      dataDir: dir,
      binaryManager: new BinaryManager({ dataDir: dir, platform: 'win32', pathLookup: async () => null }),
      modelHub: new ModelHubManager({ dataDir: dir }),
      hardwareProfiler: new HardwareProfiler(),
    });
    const embeddings = new SovereignEmbeddingsManager({ engine });
    expect(embeddings.isConfigured()).toBe(false);
    await expect(embeddings.embed(['hello'])).rejects.toThrow(ProviderNotConfiguredError);
  });

  it('computes embeddings against loopback endpoint and handles empty/error responses', async () => {
    const emb = new SovereignEmbeddingsManager({
      baseUrl: 'http://127.0.0.1:9911',
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { input: string[] };
        if (body.input[0] === '__fail__') return new Response('bad', { status: 500 });
        return new Response(
          JSON.stringify({ data: body.input.map((t) => ({ embedding: t.includes('rust') ? [1, 0, 0] : [0, 1, 0] })) }),
          { status: 200 },
        );
      },
    });

    expect(await emb.embed([])).toEqual([]);
    const vecs = await emb.embed(['rust memory', 'typescript ui']);
    expect(vecs).toEqual([[1, 0, 0], [0, 1, 0]]);
    await expect(emb.embed(['__fail__'])).rejects.toThrow(/HTTP 500/);
  });

  it('integrates cleanly with SqliteMemoryEngine semantic search with zero external API keys', async () => {
    const dir = tempDir('nox-mem-');
    const emb = new SovereignEmbeddingsManager({
      baseUrl: 'http://127.0.0.1:9922',
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { input: string[] };
        return new Response(
          JSON.stringify({
            data: body.input.map((t) => ({
              embedding: t.toLowerCase().includes('gguf') ? [0.99, 0.1, 0.0] : [0.0, 0.1, 0.99],
            })),
          }),
          { status: 200 },
        );
      },
    });

    const memoryEngine = new SqliteMemoryEngine({ dataDir: dir, embeddingModel: 'noxxin-embed-nomic', embeddingDimensions: 3 });
    memoryEngine.open();
    try {
      expect(memoryEngine.hasConfiguredEmbeddings()).toBe(false);

      memoryEngine.setEmbeddingProvider(emb);
      expect(memoryEngine.hasConfiguredEmbeddings()).toBe(true);

      await memoryEngine.addMemoryWithEmbedding('user-1', { content: 'Custom GGUF quantization guide Q4_K_M', category: 'fact' });
      await memoryEngine.addMemoryWithEmbedding('user-1', { content: 'Tomato pasta recipe with basil', category: 'note' });

      const hits = await memoryEngine.semanticSearch('user-1', 'how to quantize gguf weights', 2);
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0].content).toContain('GGUF');
    } finally {
      memoryEngine.close();
    }
  });
});

describe('Sovereign FinOps Classification & Zero Cost Accounting', () => {
  it('treats noxxin-native as local zero-cost and noxxin-cloud as remote zero-API-billing', () => {
    expect(isLocalProvider('noxxin-native')).toBe(true);
    expect(isLocalProvider('ollama')).toBe(true);
    expect(isLocalProvider('llama.cpp')).toBe(true);
    expect(isLocalProvider('noxxin-cloud')).toBe(false);
    expect(isLocalProvider('gemini')).toBe(false);

    expect(estimateCostUsd('noxxin-native', 5000, 2000)).toBe(0);
    expect(estimateCostUsd('noxxin-cloud', 5000, 2000)).toBe(0);

    const ledger = new FinOpsLedger();
    ledger.open();
    expect(() => ledger.checkBudget('u1', 'noxxin-native', 'local')).not.toThrow();
    expect(() => ledger.checkBudget('u1', 'noxxin-cloud', 'local')).toThrow(/blocked in privacyMode "local"/i);
    ledger.record({
      userId: 'u1',
      providerId: 'noxxin-native',
      modelId: 'noxxin-core-3b-q4',
      privacyMode: 'local',
      tokensIn: 1200,
      tokensOut: 400,
      estimatedCostUsd: estimateCostUsd('noxxin-native', 1200, 400),
      latencyMs: 250,
    });
    expect(ledger.summary('u1').todayUsd).toBe(0);
    ledger.close();
  });

  it.each([
    ['http://127.0.0.1:8080', true],
    ['http://localhost:11434', true],
    ['http://[::1]:8080', true],
    ['https://api.openai.com/v1', false],
    ['http://192.168.1.25:8080', false],
    ['http://10.0.0.12:8080', false],
    ['http://172.16.0.4:8080', false],
    ['http://0.0.0.0:8080', false],
  ])('loopback SSRF guard for %s => allowed=%s', (url, allowed) => {
    if (allowed) {
      expect(() => new SovereignEmbeddingsManager({ baseUrl: url })).not.toThrow();
    } else {
      expect(() => new SovereignEmbeddingsManager({ baseUrl: url })).toThrow(/non-loopback/i);
    }
  });

  it('rejects malformed embedding responses without data array', async () => {
    const emb = new SovereignEmbeddingsManager({
      baseUrl: 'http://127.0.0.1:9933',
      model: 'custom-nomic',
      fetchImpl: async () => new Response(JSON.stringify({ wrongKey: [] }), { status: 200 }),
    });
    expect(emb.model).toBe('custom-nomic');
    await expect(emb.embed(['test'])).rejects.toThrow(/Invalid sovereign embeddings response/i);
  });
});
