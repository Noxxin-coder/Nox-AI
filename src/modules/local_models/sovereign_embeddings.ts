import type { EmbeddingProviderAdapter } from '../memory_system/rag/embeddings.js';
import { ProviderNotConfiguredError } from '../core_router/errors.js';
import { isLoopbackHostname } from './hardware_profiler.js';
import type { SovereignEngineManager } from './sovereign_engine.js';

export interface SovereignEmbeddingsOptions {
  readonly engine?: SovereignEngineManager;
  readonly baseUrl?: string;
  readonly model?: string;
  readonly dimensions?: number;
  readonly fetchImpl?: typeof fetch;
}

export class SovereignEmbeddingsManager implements EmbeddingProviderAdapter {
  readonly id = 'noxxin-embeddings';
  readonly dimensions: number;
  readonly model: string;
  private readonly engine: SovereignEngineManager | undefined;
  private readonly explicitBaseUrl: string | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(options: SovereignEmbeddingsOptions = {}) {
    this.engine = options.engine;
    const rawUrl = options.baseUrl ?? process.env.NOX_SOVEREIGN_EMBED_URL;
    if (rawUrl) {
      const parsed = new URL(rawUrl);
      if (!isLoopbackHostname(parsed.hostname)) {
        throw new Error(`Refusing non-loopback sovereign embeddings URL "${rawUrl}".`);
      }
      this.explicitBaseUrl = rawUrl.replace(/\/$/, '');
    }
    this.model = options.model ?? process.env.NOX_SOVEREIGN_EMBED_MODEL ?? 'noxxin-embed-nomic';
    this.dimensions = options.dimensions ?? 384;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  getBaseUrl(): string | null {
    return this.explicitBaseUrl ?? this.engine?.getBaseUrl() ?? null;
  }

  isConfigured(): boolean {
    return this.getBaseUrl() !== null;
  }

  async embed(texts: string[]): Promise<number[][]> {
    const baseUrl = this.getBaseUrl();
    if (!baseUrl) {
      throw new ProviderNotConfiguredError(
        this.id,
        'Start the Sovereign Engine or set loopback NOX_SOVEREIGN_EMBED_URL to compute local embeddings.',
      );
    }
    if (texts.length === 0) return [];

    const response = await this.fetchImpl(`${baseUrl}/v1/embeddings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: this.model, input: texts }),
      signal: AbortSignal.timeout(15_000),
    });

    if (!response.ok) {
      throw new Error(`Sovereign embeddings error: HTTP ${response.status}`);
    }
    const json = (await response.json()) as { data?: Array<{ embedding?: number[] }> };
    if (!json.data || !Array.isArray(json.data)) {
      throw new Error('Invalid sovereign embeddings response.');
    }
    return json.data.map((entry) => entry.embedding ?? []);
  }
}
