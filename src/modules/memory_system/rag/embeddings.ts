import { ProviderNotConfiguredError } from '../../core_router/errors.js';

export { ProviderNotConfiguredError };

export interface EmbeddingProviderAdapter {
  readonly id: string;
  isConfigured(): boolean;
  embed(texts: string[]): Promise<number[][]>;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error('Vectors must have the same length.');
  }

  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  if (normA === 0 || normB === 0) {
    return 0;
  }

  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export class OpenAiCompatibleEmbeddingAdapter implements EmbeddingProviderAdapter {
  id: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly fetchImpl: (url: string, init?: RequestInit) => Promise<Response>;

  constructor(options: {
    readonly baseUrl?: string;
    readonly model?: string;
    readonly apiKey?: string;
    readonly fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  } = {}) {
    this.id = `openai-compatible:${options.model ?? process.env.NOX_EMBEDDING_MODEL ?? ''}`;
    this.baseUrl = options.baseUrl ?? process.env.NOX_EMBEDDING_BASE_URL ?? '';
    this.model = options.model ?? process.env.NOX_EMBEDDING_MODEL ?? '';
    this.apiKey = options.apiKey ?? process.env.NOX_EMBEDDING_API_KEY ?? '';
    this.fetchImpl = options.fetch ?? fetch;
  }

  isConfigured(): boolean {
    return !!(this.baseUrl && this.model && this.apiKey);
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (!this.isConfigured()) {
      throw new ProviderNotConfiguredError(
        'openai-compatible-embeddings',
        'Set NOX_EMBEDDING_BASE_URL, NOX_EMBEDDING_MODEL, and NOX_EMBEDDING_API_KEY.',
      );
    }

    if (texts.length === 0) {
      return [];
    }

    const url = new URL('/v1/embeddings', this.baseUrl).toString();
    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        input: texts,
      }),
    });

    if (!response.ok) {
      throw new Error(`Embedding provider error: ${response.statusText}`);
    }

    const data = await response.json() as { data?: Array<{ embedding: number[] }> };
    if (!data?.data || !Array.isArray(data.data)) {
      throw new Error('Invalid embedding provider response.');
    }

    return data.data.map(entry => entry.embedding);
  }
}