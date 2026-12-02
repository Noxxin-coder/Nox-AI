import { isLoopbackHostname } from './hardware_profiler.js';

export type LocalRuntimeKind = 'ollama' | 'llama.cpp';

export interface RuntimeModelInfo {
  readonly name: string;
  readonly sizeBytes?: number;
  readonly loaded: boolean;
  readonly vramMb?: number;
}

export interface RuntimeStatus {
  readonly kind: LocalRuntimeKind;
  readonly baseUrl: string;
  readonly available: boolean;
  readonly models: readonly RuntimeModelInfo[];
  readonly loadedModels: readonly string[];
  readonly error?: string;
}

export interface DetectRuntimesResult {
  readonly ollama: RuntimeStatus;
  readonly llamaCpp: RuntimeStatus;
}

export interface BenchmarkResult {
  readonly runtime: LocalRuntimeKind;
  readonly model: string;
  readonly ttftMs: number;
  readonly totalMs: number;
  readonly tokensOut: number;
  readonly tokensPerSec: number;
}

export interface LocalRuntimeManagerOptions {
  readonly ollamaBaseUrl?: string;
  readonly llamaCppBaseUrl?: string;
  readonly allowRemote?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly idleUnloadMs?: number;
  readonly now?: () => number;
}

const DEFAULT_OLLAMA = 'http://127.0.0.1:11434';
const DEFAULT_LLAMA_CPP = 'http://127.0.0.1:8080';
const PROBE_TIMEOUT_MS = 2000;

export class LocalRuntimeManager {
  private readonly ollamaBaseUrl: string;
  private readonly llamaCppBaseUrl: string;
  private readonly allowRemote: boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly idleUnloadMs: number;
  private readonly now: () => number;
  private lastActivity = new Map<string, number>();
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(options: LocalRuntimeManagerOptions = {}) {
    this.ollamaBaseUrl = (options.ollamaBaseUrl ?? process.env.NOX_OLLAMA_BASE_URL ?? DEFAULT_OLLAMA).replace(/\/$/, '');
    this.llamaCppBaseUrl = (options.llamaCppBaseUrl ?? process.env.NOX_LLAMA_CPP_BASE_URL ?? DEFAULT_LLAMA_CPP).replace(/\/$/, '');
    this.allowRemote = options.allowRemote ?? process.env.NOX_ALLOW_REMOTE_LOCAL_RUNTIME === 'true';
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.idleUnloadMs = options.idleUnloadMs ?? 0;
    this.now = options.now ?? (() => Date.now());
    this.assertLoopback(this.ollamaBaseUrl, 'ollama');
    this.assertLoopback(this.llamaCppBaseUrl, 'llama.cpp');
    this.startIdleScheduler();
  }

  private assertLoopback(baseUrl: string, label: string): void {
    let hostname: string;
    try {
      hostname = new URL(baseUrl).hostname;
    } catch {
      throw new Error(`Invalid ${label} base URL: "${baseUrl}".`);
    }
    if (!isLoopbackHostname(hostname) && !this.allowRemote) {
      throw new Error(
        `Refusing non-loopback ${label} runtime URL "${baseUrl}". Set NOX_ALLOW_REMOTE_LOCAL_RUNTIME=true to override (SSRF risk).`,
      );
    }
  }

  private startIdleScheduler(): void {
    if (this.idleUnloadMs <= 0) return;
    this.idleTimer = setInterval(() => {
      void this.runIdleUnload();
    }, Math.min(this.idleUnloadMs, 60_000));
    this.idleTimer.unref?.();
  }

  private async runIdleUnload(): Promise<void> {
    const cutoff = this.now() - this.idleUnloadMs;
    for (const [key, ts] of this.lastActivity) {
      if (ts < cutoff) {
        const [runtime, model] = key.split('::');
        if (runtime && model) {
          try {
            await this.unloadModel(runtime as LocalRuntimeKind, model);
          } catch {
            // best-effort
          }
        }
        this.lastActivity.delete(key);
      }
    }
  }

  markActivity(runtime: LocalRuntimeKind, model: string): void {
    this.lastActivity.set(`${runtime}::${model}`, this.now());
  }

  async detectRuntimes(): Promise<DetectRuntimesResult> {
    const [ollama, llamaCpp] = await Promise.all([this.detectOllama(), this.detectLlamaCpp()]);
    return { ollama, llamaCpp };
  }

  private async detectOllama(): Promise<RuntimeStatus> {
    try {
      const [tagsRes, psRes] = await Promise.all([
        this.fetchImpl(`${this.ollamaBaseUrl}/api/tags`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) }),
        this.fetchImpl(`${this.ollamaBaseUrl}/api/ps`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) }).catch(() => null),
      ]);
      if (!tagsRes.ok) {
        return { kind: 'ollama', baseUrl: this.ollamaBaseUrl, available: false, models: [], loadedModels: [], error: `HTTP ${tagsRes.status}` };
      }
      const tagsJson = (await tagsRes.json()) as { models?: Array<{ name: string; size?: number }> };
      const models: RuntimeModelInfo[] = (tagsJson.models ?? []).map((m) => ({ name: m.name, sizeBytes: m.size, loaded: false }));

      const loadedModels: string[] = [];
      if (psRes && psRes.ok) {
        const psJson = (await psRes.json()) as { models?: Array<{ name: string; size?: number; size_vram?: number }> };
        for (const m of psJson.models ?? []) {
          loadedModels.push(m.name);
          const existingIndex = models.findIndex((x) => x.name === m.name);
          if (existingIndex >= 0) {
            models[existingIndex] = { ...models[existingIndex], loaded: true, vramMb: m.size_vram ? Math.round(m.size_vram / (1024 * 1024)) : undefined };
          } else {
            models.push({ name: m.name, sizeBytes: m.size, loaded: true, vramMb: m.size_vram ? Math.round(m.size_vram / (1024 * 1024)) : undefined });
          }
        }
      }
      return { kind: 'ollama', baseUrl: this.ollamaBaseUrl, available: true, models, loadedModels };
    } catch (error) {
      return { kind: 'ollama', baseUrl: this.ollamaBaseUrl, available: false, models: [], loadedModels: [], error: error instanceof Error ? error.message : 'unreachable' };
    }
  }

  private async detectLlamaCpp(): Promise<RuntimeStatus> {
    try {
      const [healthRes, modelsRes] = await Promise.all([
        this.fetchImpl(`${this.llamaCppBaseUrl}/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) }).catch(() => null),
        this.fetchImpl(`${this.llamaCppBaseUrl}/v1/models`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) }).catch(() => null),
      ]);
      const available = (healthRes?.ok ?? false) || (modelsRes?.ok ?? false);
      if (!available) {
        return { kind: 'llama.cpp', baseUrl: this.llamaCppBaseUrl, available: false, models: [], loadedModels: [], error: 'unreachable' };
      }
      const models: RuntimeModelInfo[] = [];
      if (modelsRes && modelsRes.ok) {
        const modelsJson = (await modelsRes.json()) as { data?: Array<{ id: string }> };
        for (const m of modelsJson.data ?? []) {
          models.push({ name: m.id, loaded: true });
        }
      }
      const loadedModels = models.map((m) => m.name);
      return { kind: 'llama.cpp', baseUrl: this.llamaCppBaseUrl, available: true, models, loadedModels };
    } catch (error) {
      return { kind: 'llama.cpp', baseUrl: this.llamaCppBaseUrl, available: false, models: [], loadedModels: [], error: error instanceof Error ? error.message : 'unreachable' };
    }
  }

  async unloadModel(runtime: LocalRuntimeKind, modelName: string): Promise<{ ok: boolean; message: string }> {
    this.lastActivity.delete(`${runtime}::${modelName}`);
    if (runtime === 'ollama') {
      try {
        const res = await this.fetchImpl(`${this.ollamaBaseUrl}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: modelName, keep_alive: 0 }),
          signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        });
        if (!res.ok) {
          return { ok: false, message: `Ollama unload failed (HTTP ${res.status}).` };
        }
        return { ok: true, message: `Unloaded "${modelName}" from Ollama.` };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : 'unload failed' };
      }
    }
    return { ok: false, message: 'llama.cpp single-model mode does not support runtime unload; restart llama-server to free VRAM.' };
  }

  async benchmarkModel(runtime: LocalRuntimeKind, modelName: string, prompt = 'Reply with a single word: ok'): Promise<BenchmarkResult> {
    const start = this.now();
    let ttftMs = 0;
    let tokensOut = 0;
    let firstTokenAt = 0;

    if (runtime === 'ollama') {
      const res = await this.fetchImpl(`${this.ollamaBaseUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: modelName, prompt, stream: true }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok || !res.body) {
        throw new Error(`Ollama benchmark failed (HTTP ${res.status}).`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          const json = JSON.parse(trimmed) as { response?: string; done?: boolean };
          if (json.response) {
            tokensOut += 1;
            if (firstTokenAt === 0) {
              firstTokenAt = this.now();
              ttftMs = firstTokenAt - start;
            }
          }
        }
      }
    } else {
      const res = await this.fetchImpl(`${this.llamaCppBaseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: modelName, messages: [{ role: 'user', content: prompt }], max_tokens: 16, stream: false }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        throw new Error(`llama.cpp benchmark failed (HTTP ${res.status}).`);
      }
      const json = (await res.json()) as { usage?: { completion_tokens?: number }; choices?: Array<{ message?: { content?: string } }> };
      tokensOut = json.usage?.completion_tokens ?? (json.choices?.[0]?.message?.content?.split(/\s+/).length ?? 1);
      ttftMs = this.now() - start;
    }

    this.markActivity(runtime, modelName);
    const totalMs = Math.max(this.now() - start, 1);
    const tokensPerSec = tokensOut > 0 ? Math.round((tokensOut / totalMs) * 1000 * 10) / 10 : 0;
    return { runtime, model: modelName, ttftMs, totalMs, tokensOut, tokensPerSec };
  }

  close(): void {
    this.closed = true;
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
    this.lastActivity.clear();
  }

  get isClosed(): boolean {
    return this.closed;
  }
}