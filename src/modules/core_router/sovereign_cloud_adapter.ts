import type { ChatMessage } from '../../providers/openaiCompatible.js';
import type { Capability, CompletionRequest, CompletionResult, ProviderRegistration } from './provider_types.js';
import { ProviderNotConfiguredError } from './errors.js';
import { TransientProviderError, isTransientStatus } from './circuit_breaker.js';
import { applyNoxxinIdentity } from './noxxin_identity.js';

export interface SovereignCloudAdapterOptions {
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly model?: string;
  readonly capabilities?: readonly Capability[];
  readonly fetchImpl?: typeof fetch;
}

export interface SovereignCloudStatus {
  readonly configured: boolean;
  readonly model: string;
  readonly endpointHost: string | null;
}

export function validateSovereignCloudUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid NOX_SOVEREIGN_CLOUD_URL: "${rawUrl}".`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Unsupported scheme "${parsed.protocol}" in NOX_SOVEREIGN_CLOUD_URL. Only http: and https: are allowed.`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new Error('NOX_SOVEREIGN_CLOUD_URL must not contain embedded username/password credentials.');
  }
  return parsed;
}

export class SovereignCloudAdapter {
  readonly id = 'noxxin-cloud';
  readonly kind = 'sovereign-cloud';
  readonly capabilities: readonly Capability[];
  readonly configured: boolean;
  readonly model: string;
  readonly baseUrl: string;
  readonly endpointHost: string | null;
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;

  constructor(options: SovereignCloudAdapterOptions = {}) {
    const rawUrl = (options.baseUrl ?? process.env.NOX_SOVEREIGN_CLOUD_URL ?? '').trim();
    this.apiKey = (options.apiKey ?? process.env.NOX_SOVEREIGN_CLOUD_KEY ?? '').trim();
    this.model = (options.model ?? process.env.NOX_SOVEREIGN_CLOUD_MODEL ?? 'noxxin-core-cloud').trim() || 'noxxin-core-cloud';
    this.capabilities = options.capabilities ?? ['chat', 'reasoning', 'coding'];
    this.fetchFn = options.fetchImpl ?? globalThis.fetch;

    if (rawUrl) {
      const parsed = validateSovereignCloudUrl(rawUrl);
      this.baseUrl = parsed.toString().replace(/\/$/, '');
      this.endpointHost = parsed.host;
      this.configured = true;
    } else {
      this.baseUrl = '';
      this.endpointHost = null;
      this.configured = false;
    }
  }

  getStatus(): SovereignCloudStatus {
    return {
      configured: this.configured,
      model: this.model,
      endpointHost: this.endpointHost,
    };
  }

  private assertConfigured(): void {
    if (!this.configured || !this.baseUrl) {
      throw new ProviderNotConfiguredError(
        this.id,
        'Set NOX_SOVEREIGN_CLOUD_URL (and optional NOX_SOVEREIGN_CLOUD_KEY) to connect your self-hosted vLLM/SGLang GPU server.',
      );
    }
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    return headers;
  }

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    this.assertConfigured();
    const messages = applyNoxxinIdentity(request.messages) as ChatMessage[];
    const response = await this.fetchFn(`${this.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: this.headers(),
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
      throw await this.toError(response);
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
    this.assertConfigured();
    const messages = applyNoxxinIdentity(request.messages) as ChatMessage[];
    const response = await this.fetchFn(`${this.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: this.headers(),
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
      throw await this.toError(response);
    }
    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('Sovereign cloud stream had no body.');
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
        const json = JSON.parse(payload) as { choices?: Array<{ delta?: { content?: string } }> };
        const delta = json.choices?.[0]?.delta?.content;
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

  private async toError(response: Response): Promise<Error> {
    let detail = '';
    try {
      detail = await response.text();
    } catch {
      // ignore
    }
    const safe = detail.slice(0, 200);
    if (isTransientStatus(response.status)) {
      return new TransientProviderError(response.status, `Sovereign cloud upstream error (${response.status}).`);
    }
    return new Error(`Sovereign cloud request failed (${response.status}): ${safe}`);
  }

  toRegistration(): ProviderRegistration {
    return {
      id: this.id,
      kind: this.kind,
      capabilities: this.capabilities,
      configured: this.configured,
      baseUrl: this.baseUrl || undefined,
      model: this.model || undefined,
    };
  }
}
