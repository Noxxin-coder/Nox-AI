import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BINARY_CATALOG,
  BinaryChecksumError,
  BinaryManager,
  BinaryNotFoundError,
  HardwareProfiler,
  ModelHubError,
  ModelHubManager,
  NoxxinNativeAdapter,
  SOVEREIGN_MODEL_CATALOG,
  SovereignEngineError,
  SovereignEngineManager,
  isGgufMagicValid,
} from '../../src/modules/local_models/index.js';
import { SqliteDriver } from '../../src/modules/memory_system/sqlite_driver.js';
import { TransientProviderError } from '../../src/modules/core_router/circuit_breaker.js';
import { ProviderNotConfiguredError } from '../../src/modules/core_router/errors.js';

function createFakeGgufBuffer(extra = 'noxxin-test'): Buffer {
  return Buffer.concat([Buffer.from('GGUF', 'ascii'), Buffer.from([3, 0, 0, 0]), Buffer.from(extra, 'utf8')]);
}

function makeFakeChild(): ChildProcess {
  const emitter = new EventEmitter() as ChildProcess & { killed: boolean; exitCode: number | null; pid: number };
  emitter.killed = false;
  emitter.exitCode = null;
  emitter.pid = 42424;
  emitter.kill = vi.fn(() => {
    emitter.killed = true;
    emitter.exitCode = 0;
    queueMicrotask(() => emitter.emit('exit', 0, null));
    return true;
  }) as unknown as ChildProcess['kill'];
  return emitter;
}

const tempDirs: string[] = [];
const activeServers: Server[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await new Promise<void>((r) => srv.close(() => r()));
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Sovereign BinaryManager', () => {
  it('defines commercial-safe open-source metadata for all 5 sovereign binaries', () => {
    for (const kind of ['llama-server', 'whisper-cli', 'piper', 'sd-server', 'blender'] as const) {
      const entry = BINARY_CATALOG[kind];
      expect(entry.kind).toBe(kind);
      expect(entry.displayName.length).toBeGreaterThan(3);
      expect(entry.homepage.startsWith('https://')).toBe(true);
      expect(entry.executableNames.win32.endsWith('.exe')).toBe(true);
    }
  });

  it('resolves managed binaries, env overrides, and missing binaries accurately', async () => {
    const dir = makeTempDir('nox-bin-');
    const mgr = new BinaryManager({ dataDir: dir, platform: 'win32', pathLookup: async () => null });

    const missing = await mgr.resolveBinaryPath('llama-server');
    expect(missing.found).toBe(false);
    expect(missing.source).toBe('missing');

    const nestedDir = join(mgr.binDir, 'llama-server', 'nested');
    mkdirSync(nestedDir, { recursive: true });
    const exePath = join(nestedDir, 'llama-server.exe');
    writeFileSync(exePath, 'binary-stub');

    const foundManaged = await mgr.resolveBinaryPath('llama-server');
    expect(foundManaged.found).toBe(true);
    expect(foundManaged.source).toBe('managed');
    expect(foundManaged.path).toBe(exePath);

    const overrideFile = join(dir, 'custom-llama.exe');
    writeFileSync(overrideFile, 'override');
    const prevEnv = process.env.NOX_LLAMA_SERVER_BIN;
    process.env.NOX_LLAMA_SERVER_BIN = overrideFile;
    try {
      const foundEnv = await mgr.resolveBinaryPath('llama-server');
      expect(foundEnv.found).toBe(true);
      expect(foundEnv.source).toBe('env');
    } finally {
      if (prevEnv === undefined) delete process.env.NOX_LLAMA_SERVER_BIN;
      else process.env.NOX_LLAMA_SERVER_BIN = prevEnv;
    }
  });

  it('enforces HTTPS URL guard and SHA-256 verification on downloadBinary', async () => {
    const dir = makeTempDir('nox-bindl-');
    const payload = Buffer.from('MZ-mock-llama-binary');
    const expectedSha = createHash('sha256').update(payload).digest('hex');

    const mgr = new BinaryManager({
      dataDir: dir,
      platform: 'win32',
      fetchImpl: async () => new Response(new Uint8Array(payload), { status: 200, headers: { 'content-length': String(payload.byteLength) } }),
    });

    await expect(
      mgr.downloadBinary('llama-server', { overrideUrl: 'http://example.com/llama.exe' }),
    ).rejects.toThrow();

    await expect(
      mgr.downloadBinary('llama-server', { overrideUrl: 'https://github.com/ggml-org/llama.cpp/releases/download/b1/llama-server.exe', expectedSha256: '0'.repeat(64) }),
    ).rejects.toThrow(BinaryChecksumError);

    const ok = await mgr.downloadBinary('llama-server', {
      overrideUrl: 'https://github.com/ggml-org/llama.cpp/releases/download/b1/llama-server.exe',
      expectedSha256: expectedSha,
    });
    expect(ok.sha256).toBe(expectedSha);
    expect(existsSync(ok.path)).toBe(true);
  });

  it('throws BinaryNotFoundError if platform has no configured download URL', async () => {
    const dir = makeTempDir('nox-binurl-');
    const mgr = new BinaryManager({ dataDir: dir, platform: 'linux', pathLookup: async () => null });
    await expect(mgr.downloadBinary('sd-server')).rejects.toThrow(BinaryNotFoundError);
    const status = await mgr.getStatus();
    expect(status['llama-server'].found).toBe(false);
    expect(status['piper'].downloadAvailable).toBe(true);
    expect(status['sd-server'].downloadAvailable).toBe(false);
  });
});

describe('Sovereign ModelHubManager', () => {
  it('lists exclusively Apache-2.0 and MIT commercial-safe catalog entries', () => {
    expect(SOVEREIGN_MODEL_CATALOG.length).toBeGreaterThanOrEqual(5);
    for (const entry of SOVEREIGN_MODEL_CATALOG) {
      expect(['Apache-2.0', 'MIT']).toContain(entry.license);
      expect(entry.commercialAllowed).toBe(true);
      expect(entry.downloadUrl.startsWith('https://')).toBe(true);
    }
  });

  it('recommends best catalog model according to detected hardware', () => {
    const hub = new ModelHubManager();
    const baseHw = {
      platform: 'win32',
      arch: 'x64',
      cpuModel: 'Test',
      cpuCores: 8,
      freeRamMb: 4096,
      freeDiskMb: 50_000,
      accelerationBackend: 'cpu' as const,
      detectedAt: new Date().toISOString(),
    };

    expect(hub.recommendCatalogId({ ...baseHw, totalRamMb: 6144, gpus: [] })).toBe('noxxin-core-3b-q4');
    expect(hub.recommendCatalogId({ ...baseHw, totalRamMb: 16384, gpus: [{ name: 'RTX 4060', vendor: 'NVIDIA', totalVramMb: 8192, freeVramMb: 8000 }] })).toBe('noxxin-core-7b-q4');
    expect(hub.recommendCatalogId({ ...baseHw, totalRamMb: 32768, gpus: [{ name: 'RTX 4090', vendor: 'NVIDIA', totalVramMb: 24576, freeVramMb: 24000 }] })).toBe('noxxin-phi4-14b-q4');
  });

  it('validates GGUF magic bytes and handles import/list/delete cleanly', async () => {
    const dir = makeTempDir('nox-hub-');
    const hub = new ModelHubManager({ dataDir: dir });

    const badExt = join(dir, 'not-a-model.bin');
    writeFileSync(badExt, createFakeGgufBuffer());
    await expect(hub.importLocalModel(badExt)).rejects.toThrow(ModelHubError);

    const badMagic = join(dir, 'fake.gguf');
    writeFileSync(badMagic, 'NOT_GGUF_DATA');
    expect(isGgufMagicValid(badMagic)).toBe(false);
    await expect(hub.importLocalModel(badMagic)).rejects.toThrow(/valid GGUF/i);

    const goodGguf = join(dir, 'custom-noxxin.gguf');
    writeFileSync(goodGguf, createFakeGgufBuffer('weights'));
    expect(isGgufMagicValid(goodGguf)).toBe(true);

    const imported = await hub.importLocalModel(goodGguf, { name: 'Custom NOXXIN', role: 'chat' });
    expect(imported.source).toBe('imported');
    expect(imported.sha256).toHaveLength(64);
    expect(hub.listInstalled()).toHaveLength(1);
    expect(hub.deleteModel(imported.id)).toBe(true);
    expect(hub.listInstalled()).toHaveLength(0);
  });

  it('downloads catalog GGUF, verifies magic bytes + SHA-256, and writes manifest', async () => {
    const dir = makeTempDir('nox-hubdl-');
    const buf = createFakeGgufBuffer('catalog-weights');
    const sha = createHash('sha256').update(buf).digest('hex');

    const hub = new ModelHubManager({
      dataDir: dir,
      fetchImpl: async () => new Response(new Uint8Array(buf), { status: 200, headers: { 'content-length': String(buf.byteLength) } }),
    });

    const record = await hub.downloadModel('noxxin-core-3b-q4', { expectedSha256: sha });
    expect(record.id).toBe('noxxin-core-3b-q4');
    expect(record.license).toBe('Apache-2.0');
    expect(existsSync(record.filePath)).toBe(true);
    expect(hub.getInstalledModel('noxxin-core-3b-q4')?.sha256).toBe(sha);
  });
});

describe('SovereignEngineManager & NoxxinNativeAdapter', () => {
  it('throws clear coded errors when binary or model is missing', async () => {
    const dir = makeTempDir('nox-eng-err-');
    const binaryManager = new BinaryManager({ dataDir: dir, platform: 'win32', pathLookup: async () => null });
    const modelHub = new ModelHubManager({ dataDir: dir });
    const hardwareProfiler = new HardwareProfiler();
    const engine = new SovereignEngineManager({ dataDir: dir, binaryManager, modelHub, hardwareProfiler });

    await expect(engine.startModel('missing-id')).rejects.toMatchObject({ code: 'MODEL_NOT_FOUND' });

    const ggufPath = join(dir, 'local.gguf');
    writeFileSync(ggufPath, createFakeGgufBuffer());
    const model = await modelHub.importLocalModel(ggufPath);
    await expect(engine.startModel(model.id)).rejects.toMatchObject({ code: 'BINARY_NOT_FOUND' });
  });

  it('persists lastActiveModelId in SQLite, auto-resumes on restart, and exposes live registration getters', async () => {
    const dir = makeTempDir('nox-eng-ok-');
    const driver = new SqliteDriver({ mode: 'file', dbPath: join(dir, 'nox.db') });
    driver.open();

    const binaryManager = new BinaryManager({ dataDir: dir, platform: 'win32', pathLookup: async () => null });
    mkdirSync(join(binaryManager.binDir, 'llama-server'), { recursive: true });
    writeFileSync(join(binaryManager.binDir, 'llama-server', 'llama-server.exe'), 'stub');

    const modelHub = new ModelHubManager({ dataDir: dir });
    const ggufPath = join(dir, 'noxxin-v1.gguf');
    writeFileSync(ggufPath, createFakeGgufBuffer());
    const model = await modelHub.importLocalModel(ggufPath, { id: 'noxxin-v1' });

    const fakeChild = makeFakeChild();
    const spawnSpy = vi.fn(() => fakeChild);
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
      }
      if (url.endsWith('/v1/chat/completions')) {
        return new Response(
          JSON.stringify({ choices: [{ message: { content: 'Sovereign local reply' } }] }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    };

    const hardwareProfiler = new HardwareProfiler();
    const engine = new SovereignEngineManager({
      dataDir: dir,
      driver,
      binaryManager,
      modelHub,
      hardwareProfiler,
      fetchImpl: mockFetch,
      spawnImpl: spawnSpy,
      portAllocator: async () => 45123,
      healthTimeoutMs: 1000,
    });

    const adapter = new NoxxinNativeAdapter({ engine, fetchImpl: mockFetch });
    const reg = adapter.toRegistration();
    expect(reg.configured).toBe(false);
    await expect(adapter.complete({ messages: [{ role: 'user', content: 'hi' }], capability: 'chat' })).rejects.toThrow(ProviderNotConfiguredError);

    const onboardingBefore = await engine.getOnboardingState();
    expect(onboardingBefore.hasBinary).toBe(true);
    expect(onboardingBefore.installedModelCount).toBe(1);

    const status = await engine.startModel(model.id);
    expect(status.running).toBe(true);
    expect(status.port).toBe(45123);
    expect(reg.configured).toBe(true);
    expect(spawnSpy).toHaveBeenCalledWith(expect.stringContaining('llama-server.exe'), expect.arrayContaining(['--host', '127.0.0.1', '--port', '45123']));

    const completed = await adapter.complete({ messages: [{ role: 'user', content: 'hi' }], capability: 'chat' });
    expect(completed.content).toBe('Sovereign local reply');
    expect(completed.providerId).toBe('noxxin-native');

    await engine.stop();
    expect(reg.configured).toBe(false);

    // Boot a fresh manager reading the same SQLite DB -> auto-resume succeeds non-fatally
    const engine2 = new SovereignEngineManager({
      dataDir: dir,
      driver,
      binaryManager,
      modelHub,
      hardwareProfiler,
      fetchImpl: mockFetch,
      spawnImpl: () => makeFakeChild(),
      portAllocator: async () => 45124,
      healthTimeoutMs: 1000,
    });
    const resumed = await engine2.autoResumeLastModel();
    expect(resumed.resumed).toBe(true);
    expect(resumed.modelId).toBe('noxxin-v1');
    await engine2.stop();
    driver.close();
  });

  it('autoResumeLastModel is non-throwing when previous model or binary disappeared', async () => {
    const dir = makeTempDir('nox-resume-miss-');
    const binaryManager = new BinaryManager({ dataDir: dir, platform: 'win32', pathLookup: async () => null });
    const modelHub = new ModelHubManager({ dataDir: dir });
    const engine = new SovereignEngineManager({
      dataDir: dir,
      binaryManager,
      modelHub,
      hardwareProfiler: new HardwareProfiler(),
    });

    expect(await engine.autoResumeLastModel()).toEqual({ resumed: false, reason: 'no_previous_model' });
    engine.setLastActiveModelId('deleted-model');
    expect(await engine.autoResumeLastModel()).toEqual({ resumed: false, modelId: 'deleted-model', reason: 'model_missing' });
    expect(readFileSync(join(dir, 'sovereign-settings.json'), 'utf8')).toContain('deleted-model');
  });

  it('streams tokens cleanly and throws TransientProviderError on 503', async () => {
    const dir = makeTempDir('nox-stream-');
    const binaryManager = new BinaryManager({ dataDir: dir, platform: 'win32', pathLookup: async () => null });
    mkdirSync(join(binaryManager.binDir, 'llama-server'), { recursive: true });
    writeFileSync(join(binaryManager.binDir, 'llama-server', 'llama-server.exe'), 'stub');
    const modelHub = new ModelHubManager({ dataDir: dir });
    const ggufPath = join(dir, 's.gguf');
    writeFileSync(ggufPath, createFakeGgufBuffer());
    const model = await modelHub.importLocalModel(ggufPath);

    let failChat = false;
    const mockFetch: typeof fetch = async (input) => {
      if (String(input).endsWith('/health')) return new Response('ok', { status: 200 });
      if (failChat) return new Response('busy', { status: 503 });
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n'));
          controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"lo!"}}]}\n\ndata: [DONE]\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    };

    const engine = new SovereignEngineManager({
      dataDir: dir,
      binaryManager,
      modelHub,
      hardwareProfiler: new HardwareProfiler(),
      fetchImpl: mockFetch,
      spawnImpl: () => makeFakeChild(),
      portAllocator: async () => 45125,
    });
    await engine.startModel(model.id);

    const adapter = new NoxxinNativeAdapter({ engine, fetchImpl: mockFetch });
    const tokens: string[] = [];
    const res = await adapter.stream({ messages: [{ role: 'user', content: 'hi' }], capability: 'chat' }, (t) => tokens.push(t));
    expect(tokens.join('')).toBe('Hello!');
    expect(res.content).toBe('Hello!');

    failChat = true;
    await expect(adapter.complete({ messages: [{ role: 'user', content: 'hi' }], capability: 'chat' })).rejects.toThrow(TransientProviderError);
    await engine.stop();
  });

  it('setupRecommended completes full 1-Click binary + model + start pipeline cleanly', async () => {
    const dir = makeTempDir('nox-setup-');
    const binaryPayload = Buffer.from('llama-bin');
    const ggufPayload = createFakeGgufBuffer('setup-weights');
    const binaryManager = new BinaryManager({
      dataDir: dir,
      platform: 'win32',
      pathLookup: async () => null,
      fetchImpl: async () => new Response(new Uint8Array(binaryPayload), { status: 200 }),
    });
    const modelHub = new ModelHubManager({
      dataDir: dir,
      fetchImpl: async () => new Response(new Uint8Array(ggufPayload), { status: 200 }),
    });
    const engine = new SovereignEngineManager({
      dataDir: dir,
      binaryManager,
      modelHub,
      hardwareProfiler: new HardwareProfiler(),
      fetchImpl: async () => new Response('ok', { status: 200 }),
      spawnImpl: () => makeFakeChild(),
      portAllocator: async () => 45126,
    });

    const stages: string[] = [];
    const out = await engine.setupRecommended({
      catalogId: 'noxxin-core-3b-q4',
      onProgress: (stage) => stages.push(stage),
    });
    expect(out.ok).toBe(true);
    expect(out.modelId).toBe('noxxin-core-3b-q4');
    expect(stages).toEqual(['downloading_binary', 'downloading_model', 'starting_engine']);
    await engine.stop();
  });

  it.each(SOVEREIGN_MODEL_CATALOG.map((e) => [e.id, e]))(
    'catalog entry "%s" meets Sovereign commercial-license & GGUF metadata requirements',
    (_id, entry) => {
      expect(entry.commercialAllowed).toBe(true);
      expect(['Apache-2.0', 'MIT']).toContain(entry.license);
      expect(entry.filename.endsWith('.gguf')).toBe(true);
      expect(entry.minRamMb).toBeGreaterThan(0);
      expect(entry.sizeBytes).toBeGreaterThan(0);
      expect(entry.quantization.length).toBeGreaterThan(0);
    },
  );

  it.each(['llama-server', 'whisper-cli', 'piper', 'sd-server', 'blender'] as const)(
    'BINARY_CATALOG entry "%s" exposes platform executables & env var',
    (kind) => {
      const meta = BINARY_CATALOG[kind];
      expect(meta.envVar).toMatch(/^NOX_/);
      expect(meta.executableNames.win32.endsWith('.exe')).toBe(true);
      expect(meta.executableNames.linux.length).toBeGreaterThan(2);
      expect(meta.executableNames.darwin.length).toBeGreaterThan(2);
    },
  );

  it('handles GGUF edge cases, corrupt manifests, and non-destructive external import cleanup', async () => {
    const dir = makeTempDir('nox-edge-');
    expect(isGgufMagicValid(join(dir, 'does-not-exist.gguf'))).toBe(false);
    const tiny = join(dir, 'tiny.gguf');
    writeFileSync(tiny, 'GGU');
    expect(isGgufMagicValid(tiny)).toBe(false);
    const wrongCase = join(dir, 'lower.gguf');
    writeFileSync(wrongCase, 'gguf1234');
    expect(isGgufMagicValid(wrongCase)).toBe(false);

    const externalDir = makeTempDir('nox-ext-');
    const extGguf = join(externalDir, 'external-trained.gguf');
    writeFileSync(extGguf, createFakeGgufBuffer('external'));

    const hub = new ModelHubManager({ dataDir: dir });
    const linked = await hub.importLocalModel(extGguf, { copyFile: false, id: 'ext-model' });
    expect(linked.filePath).toBe(extGguf);
    expect(hub.deleteModel('nonexistent-id')).toBe(false);
    expect(hub.deleteModel('ext-model')).toBe(true);
    // Deleting linked external model never destroys user's original external training file
    expect(existsSync(extGguf)).toBe(true);
  });

  it('setupRecommended honors allowBinaryDownload=false cleanly without throwing', async () => {
    const dir = makeTempDir('nox-nobin-');
    const engine = new SovereignEngineManager({
      dataDir: dir,
      binaryManager: new BinaryManager({ dataDir: dir, platform: 'win32', pathLookup: async () => null }),
      modelHub: new ModelHubManager({ dataDir: dir }),
      hardwareProfiler: new HardwareProfiler(),
    });
    const out = await engine.setupRecommended({ allowBinaryDownload: false });
    expect(out.ok).toBe(false);
    expect(out.errorCode).toBe('BINARY_NOT_FOUND');
    expect((await engine.getOnboardingState()).needsSetup).toBe(true);
  });
});
