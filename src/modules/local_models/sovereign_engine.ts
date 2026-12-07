import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { join, resolve } from 'node:path';
import type { SqliteDriver } from '../memory_system/sqlite_driver.js';
import type { ChatMessage } from '../../providers/openaiCompatible.js';
import type { Capability, CompletionRequest, CompletionResult, ProviderRegistration } from '../core_router/provider_types.js';
import { ProviderNotConfiguredError } from '../core_router/errors.js';
import { TransientProviderError, isTransientStatus } from '../core_router/circuit_breaker.js';
import { applyNoxxinIdentity } from '../core_router/noxxin_identity.js';
import type { BinaryManager } from './binary_manager.js';
import type { ModelHubManager } from './model_hub.js';
import type { HardwareProfiler, HardwareProfile } from './hardware_profiler.js';

export interface SovereignEngineStatus {
  readonly running: boolean;
  readonly modelId: string | null;
  readonly port: number | null;
  readonly baseUrl: string | null;
  readonly pid: number | null;
  readonly binaryAvailable: boolean;
  readonly lastActiveModelId: string | null;
  readonly error: string | null;
}

export interface SovereignOnboardingState {
  readonly needsSetup: boolean;
  readonly hasBinary: boolean;
  readonly installedModelCount: number;
  readonly activeModelId: string | null;
  readonly lastActiveModelId: string | null;
  readonly recommendedCatalogId: string;
  readonly recommendedModelName: string;
  readonly recommendedSizeBytes: number;
  readonly hardwareSummary: string;
}

export interface SovereignEngineOptions {
  readonly dataDir?: string;
  readonly driver?: SqliteDriver;
  readonly binaryManager: BinaryManager;
  readonly modelHub: ModelHubManager;
  readonly hardwareProfiler: HardwareProfiler;
  readonly fetchImpl?: typeof fetch;
  readonly spawnImpl?: (binPath: string, args: readonly string[]) => ChildProcess;
  readonly portAllocator?: () => Promise<number>;
  readonly healthTimeoutMs?: number;
}

export class SovereignEngineError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'SovereignEngineError';
  }
}

function allocateLoopbackPort(): Promise<number> {
  return new Promise((resolvePromise, reject) => {
    const srv = createNetServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to allocate loopback port.')));
        return;
      }
      const { port } = addr;
      srv.close((err) => {
        if (err) reject(err);
        else resolvePromise(port);
      });
    });
  });
}

function formatHardwareSummary(profile: HardwareProfile): string {
  if (profile.gpus.length > 0) {
    const gpu = profile.gpus[0];
    const vramGb = Math.max(1, Math.round(gpu.totalVramMb / 1024));
    return `${gpu.name} (${vramGb} GB VRAM) · ${Math.round(profile.totalRamMb / 1024)} GB RAM`;
  }
  return `${profile.cpuCores} CPU cores · ${Math.round(profile.totalRamMb / 1024)} GB RAM (${profile.accelerationBackend.toUpperCase()})`;
}

export class SovereignEngineManager {
  private readonly dataDir: string | undefined;
  private readonly driver: SqliteDriver | undefined;
  private readonly binaryManager: BinaryManager;
  private readonly modelHub: ModelHubManager;
  private readonly hardwareProfiler: HardwareProfiler;
  private readonly fetchImpl: typeof fetch;
  private readonly spawnImpl: (binPath: string, args: readonly string[]) => ChildProcess;
  private readonly portAllocator: () => Promise<number>;
  private readonly healthTimeoutMs: number;
  private readonly settingsJsonPath: string | undefined;

  private child: ChildProcess | null = null;
  private activeModelId: string | null = null;
  private activePort: number | null = null;
  private lastError: string | null = null;
  private cachedLastActiveModelId: string | null = null;
  private schemaReady = false;

  constructor(options: SovereignEngineOptions) {
    this.dataDir = options.dataDir ? resolve(options.dataDir) : undefined;
    this.driver = options.driver;
    this.binaryManager = options.binaryManager;
    this.modelHub = options.modelHub;
    this.hardwareProfiler = options.hardwareProfiler;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.spawnImpl = options.spawnImpl ?? ((binPath, args) =>
      spawn(binPath, [...args], { shell: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }));
    this.portAllocator = options.portAllocator ?? allocateLoopbackPort;
    this.healthTimeoutMs = options.healthTimeoutMs ?? 15_000;
    this.settingsJsonPath = this.dataDir ? join(this.dataDir, 'sovereign-settings.json') : undefined;
  }

  private ensureSettingsTable(): void {
    if (this.schemaReady || !this.driver) return;
    this.driver.exec(`
      CREATE TABLE IF NOT EXISTS sovereign_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    this.schemaReady = true;
  }

  getLastActiveModelId(): string | null {
    if (this.driver) {
      try {
        this.ensureSettingsTable();
        const row = this.driver.get<{ value: string }>(
          'SELECT value FROM sovereign_settings WHERE key = ? LIMIT 1',
          ['lastActiveModelId'],
        );
        const val = row?.value?.trim() || null;
        this.cachedLastActiveModelId = val;
        return val;
      } catch {
        return this.cachedLastActiveModelId;
      }
    }
    if (this.settingsJsonPath && existsSync(this.settingsJsonPath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.settingsJsonPath, 'utf8')) as { lastActiveModelId?: unknown };
        const val = typeof parsed.lastActiveModelId === 'string' && parsed.lastActiveModelId.trim()
          ? parsed.lastActiveModelId.trim()
          : null;
        this.cachedLastActiveModelId = val;
        return val;
      } catch {
        return this.cachedLastActiveModelId;
      }
    }
    return this.cachedLastActiveModelId;
  }

  setLastActiveModelId(modelId: string | null): void {
    this.cachedLastActiveModelId = modelId;
    const now = new Date().toISOString();
    if (this.driver) {
      try {
        this.ensureSettingsTable();
        if (modelId) {
          this.driver.run(
            `INSERT INTO sovereign_settings (key, value, updated_at) VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
            ['lastActiveModelId', modelId, now],
          );
        } else {
          this.driver.run('DELETE FROM sovereign_settings WHERE key = ?', ['lastActiveModelId']);
        }
        return;
      } catch {
        // Fall through to JSON if driver closed
      }
    }
    if (this.settingsJsonPath && this.dataDir) {
      mkdirSync(this.dataDir, { recursive: true });
      const tmp = `${this.settingsJsonPath}.tmp`;
      writeFileSync(tmp, JSON.stringify({ lastActiveModelId: modelId, updatedAt: now }, null, 2), 'utf8');
      renameSync(tmp, this.settingsJsonPath);
    }
  }

  isRunning(): boolean {
    return this.activePort !== null && this.activeModelId !== null;
  }

  getBaseUrl(): string | null {
    return this.activePort !== null ? `http://127.0.0.1:${this.activePort}` : null;
  }

  async getStatus(): Promise<SovereignEngineStatus> {
    const bin = await this.binaryManager.resolveBinaryPath('llama-server');
    return {
      running: this.isRunning(),
      modelId: this.activeModelId,
      port: this.activePort,
      baseUrl: this.getBaseUrl(),
      pid: this.child?.pid ?? null,
      binaryAvailable: bin.found,
      lastActiveModelId: this.getLastActiveModelId(),
      error: this.lastError,
    };
  }

  async getOnboardingState(): Promise<SovereignOnboardingState> {
    const [bin, profile] = await Promise.all([
      this.binaryManager.resolveBinaryPath('llama-server'),
      this.hardwareProfiler.getProfile(false),
    ]);
    const installed = this.modelHub.listInstalled().filter((m) => m.role !== 'embedding' && m.role !== 'audio');
    const recommendedCatalogId = this.modelHub.recommendCatalogId(profile);
    const catalogEntry = this.modelHub.getCatalogEntry(recommendedCatalogId);
    const lastActiveModelId = this.getLastActiveModelId();
    const needsSetup = !this.isRunning() && installed.length === 0;

    return {
      needsSetup,
      hasBinary: bin.found,
      installedModelCount: installed.length,
      activeModelId: this.activeModelId,
      lastActiveModelId,
      recommendedCatalogId,
      recommendedModelName: catalogEntry?.name ?? recommendedCatalogId,
      recommendedSizeBytes: catalogEntry?.sizeBytes ?? 0,
      hardwareSummary: formatHardwareSummary(profile),
    };
  }

  async startModel(
    modelId: string,
    options: { contextSize?: number; gpuLayers?: number; port?: number } = {},
  ): Promise<SovereignEngineStatus> {
    const model = this.modelHub.getInstalledModel(modelId);
    if (!model || !existsSync(model.filePath)) {
      throw new SovereignEngineError('MODEL_NOT_FOUND', `Installed sovereign model "${modelId}" was not found on disk.`);
    }

    const bin = await this.binaryManager.resolveBinaryPath('llama-server');
    if (!bin.found || !bin.path) {
      throw new SovereignEngineError(
        'BINARY_NOT_FOUND',
        'NOXXIN native runtime binary (llama-server) is not installed yet. Click Setup Wizard or download it from Models & Hardware.',
      );
    }

    await this.stop();
    this.lastError = null;

    const port = options.port ?? (await this.portAllocator());
    const contextSize = options.contextSize ?? 8192;
    const gpuLayers = options.gpuLayers ?? 99;

    const args = [
      '-m', model.filePath,
      '--host', '127.0.0.1',
      '--port', String(port),
      '-c', String(contextSize),
      '-ngl', String(gpuLayers),
    ];

    const child = this.spawnImpl(bin.path, args);
    this.child = child;
    this.activePort = port;
    this.activeModelId = modelId;

    let exitedEarly = false;
    child.once('exit', () => {
      exitedEarly = true;
      if (this.child === child) {
        this.child = null;
        this.activePort = null;
        this.activeModelId = null;
      }
    });

    const healthUrl = `http://127.0.0.1:${port}/health`;
    const deadline = Date.now() + this.healthTimeoutMs;
    let healthy = false;

    while (Date.now() < deadline && !exitedEarly) {
      try {
        const res = await this.fetchImpl(healthUrl, { signal: AbortSignal.timeout(1000) });
        if (res.ok) {
          healthy = true;
          break;
        }
      } catch {
        // Still booting
      }
      await new Promise((r) => setTimeout(r, 50));
    }

    if (!healthy) {
      await this.stop();
      this.lastError = exitedEarly ? 'llama-server exited immediately on startup.' : 'llama-server did not pass healthcheck in time.';
      throw new SovereignEngineError('ENGINE_START_FAILED', this.lastError);
    }

    this.setLastActiveModelId(modelId);
    return this.getStatus();
  }

  async autoResumeLastModel(): Promise<{ resumed: boolean; modelId?: string; reason?: string }> {
    const lastId = this.getLastActiveModelId();
    if (!lastId) {
      return { resumed: false, reason: 'no_previous_model' };
    }
    const model = this.modelHub.getInstalledModel(lastId);
    if (!model || !existsSync(model.filePath)) {
      return { resumed: false, modelId: lastId, reason: 'model_missing' };
    }
    const bin = await this.binaryManager.resolveBinaryPath('llama-server');
    if (!bin.found) {
      return { resumed: false, modelId: lastId, reason: 'binary_missing' };
    }
    try {
      await this.startModel(lastId);
      return { resumed: true, modelId: lastId };
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'auto_resume_failed';
      this.lastError = reason;
      return { resumed: false, modelId: lastId, reason };
    }
  }

  async setupRecommended(options: {
    catalogId?: string;
    allowBinaryDownload?: boolean;
    signal?: AbortSignal;
    onProgress?: (stage: string, downloadedBytes?: number, totalBytes?: number | null) => void;
  } = {}): Promise<{
    ok: boolean;
    modelId?: string;
    status?: SovereignEngineStatus;
    errorCode?: string;
    message: string;
  }> {
    const profile = await this.hardwareProfiler.getProfile(false);
    const catalogId = options.catalogId ?? this.modelHub.recommendCatalogId(profile);

    const bin = await this.binaryManager.resolveBinaryPath('llama-server');
    if (!bin.found) {
      if (options.allowBinaryDownload === false) {
        return {
          ok: false,
          errorCode: 'BINARY_NOT_FOUND',
          message: 'llama-server binary not found. Download or install llama-server before starting setup.',
        };
      }
      options.onProgress?.('downloading_binary', 0, null);
      try {
        await this.binaryManager.downloadBinary('llama-server', {
          signal: options.signal,
        });
      } catch (err) {
        return {
          ok: false,
          errorCode: err instanceof SovereignEngineError ? err.code : 'BINARY_NOT_FOUND',
          message: err instanceof Error ? err.message : 'Failed to install llama-server binary.',
        };
      }
    }

    let model = this.modelHub.getInstalledModel(catalogId);
    if (!model) {
      options.onProgress?.('downloading_model', 0, null);
      try {
        model = await this.modelHub.downloadModel(catalogId, {
          signal: options.signal,
        });
      } catch (err) {
        return {
          ok: false,
          errorCode: 'MODEL_DOWNLOAD_FAILED',
          message: err instanceof Error ? err.message : 'Failed to download recommended model.',
        };
      }
    }

    options.onProgress?.('starting_engine');
    try {
      const status = await this.startModel(model.id);
      return {
        ok: true,
        modelId: model.id,
        status,
        message: `Sovereign Engine running with ${model.name}.`,
      };
    } catch (err) {
      return {
        ok: false,
        errorCode: err instanceof SovereignEngineError ? err.code : 'ENGINE_START_FAILED',
        message: err instanceof Error ? err.message : 'Failed to start Sovereign Engine.',
      };
    }
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.activePort = null;
    this.activeModelId = null;

    if (!child) return;

    await new Promise<void>((resolvePromise) => {
      if (child.exitCode !== null || child.killed) {
        resolvePromise();
        return;
      }
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        resolvePromise();
      }, 2000);
      timer.unref?.();
      child.once('exit', () => {
        clearTimeout(timer);
        resolvePromise();
      });
      try {
        child.kill('SIGTERM');
      } catch {
        clearTimeout(timer);
        resolvePromise();
      }
    });
  }
}

export interface NoxxinNativeAdapterOptions {
  readonly engine: SovereignEngineManager;
  readonly fetchImpl?: typeof fetch;
  readonly capabilities?: readonly Capability[];
}

export class NoxxinNativeAdapter {
  readonly id = 'noxxin-native';
  readonly kind = 'sovereign-local';
  readonly capabilities: readonly Capability[];
  private readonly engine: SovereignEngineManager;
  private readonly fetchFn: typeof fetch;

  constructor(options: NoxxinNativeAdapterOptions) {
    this.engine = options.engine;
    this.fetchFn = options.fetchImpl ?? globalThis.fetch;
    this.capabilities = options.capabilities ?? ['chat', 'reasoning', 'coding'];
  }

  get configured(): boolean {
    return this.engine.isRunning();
  }

  get model(): string {
    return this.engine.getLastActiveModelId() ?? 'noxxin-core';
  }

  get baseUrl(): string {
    return this.engine.getBaseUrl() ?? 'http://127.0.0.1';
  }

  private assertRunning(): string {
    const url = this.engine.getBaseUrl();
    if (!url) {
      throw new ProviderNotConfiguredError(
        this.id,
        'Start a local .gguf model in Models & Hardware -> Sovereign Engine (or run 1-Click Setup).',
      );
    }
    return url;
  }

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    const baseUrl = this.assertRunning();
    const messages = applyNoxxinIdentity(request.messages) as ChatMessage[];
    const response = await this.fetchFn(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        messages,
        max_tokens: request.maxTokens ?? 1024,
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
        stream: false,
      }),
      signal: request.signal,
    });
    if (!response.ok) {
      if (isTransientStatus(response.status)) {
        throw new TransientProviderError(response.status, `Sovereign native engine error (${response.status}).`);
      }
      throw new Error(`Sovereign native engine failed (${response.status}): ${await response.text().catch(() => '')}`);
    }
    const json = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return {
      content: json.choices?.[0]?.message?.content ?? '',
      providerId: this.id,
      model: this.model,
      capability: request.capability,
      attempts: [this.id],
      fallbackUsed: false,
    };
  }

  async stream(request: CompletionRequest, onToken: (token: string) => void): Promise<CompletionResult> {
    const baseUrl = this.assertRunning();
    const messages = applyNoxxinIdentity(request.messages) as ChatMessage[];
    const response = await this.fetchFn(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        messages,
        max_tokens: request.maxTokens ?? 1024,
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
        stream: true,
      }),
      signal: request.signal,
    });
    if (!response.ok) {
      if (isTransientStatus(response.status)) {
        throw new TransientProviderError(response.status, `Sovereign native engine error (${response.status}).`);
      }
      throw new Error(`Sovereign native engine failed (${response.status}): ${await response.text().catch(() => '')}`);
    }
    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('Sovereign native stream had no body.');
    }
    const decoder = new TextDecoder();
    let buffer = '';
    let full = '';
    const processLine = (line: string): void => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) return;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      try {
        const parsed = JSON.parse(payload) as { choices?: Array<{ delta?: { content?: string } }> };
        const delta = parsed.choices?.[0]?.delta?.content;
        if (delta) {
          full += delta;
          onToken(delta);
        }
      } catch {
        // partial SSE frame
      }
    };
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        processLine(line);
      }
    }
    if (buffer.trim()) processLine(buffer);
    return {
      content: full,
      providerId: this.id,
      model: this.model,
      capability: request.capability,
      attempts: [this.id],
      fallbackUsed: false,
    };
  }

  toRegistration(): ProviderRegistration {
    const self = this;
    return {
      id: this.id,
      kind: this.kind,
      capabilities: this.capabilities,
      get configured(): boolean {
        return self.configured;
      },
      get baseUrl(): string {
        return self.baseUrl;
      },
      get model(): string {
        return self.model;
      },
    };
  }
}
