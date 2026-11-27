import type { ChatMessage } from '../../providers/openaiCompatible.js';
import type { Capability, CompletionRequest, CompletionResult, ProviderRegistration } from './provider_types.js';
import { ProviderNotConfiguredError } from './errors.js';

export interface AnthropicAdapterOptions {
  readonly apiKey?: string;
  readonly model?: string;
  readonly baseUrl?: string;
  readonly capabilities?: readonly Capability[];
  readonly fetch?: typeof fetch;
}

interface AnthropicContentBlock { readonly type?: string; readonly text?: string }
interface AnthropicResponse { readonly content?: readonly AnthropicContentBlock[] }

function extractText(json: AnthropicResponse): string {
  return (json.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('');
}

export class AnthropicProviderAdapter {
  readonly id = 'anthropic';
  readonly kind = 'anthropic';
  readonly capabilities: readonly Capability[];
  readonly configured: boolean;
  readonly model: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(options: AnthropicAdapterOptions = {}) {
    this.apiKey = options.apiKey ?? process.env.NOX_ANTHROPIC_API_KEY ?? '';
    this.model = options.model ?? process.env.NOX_ANTHROPIC_MODEL ?? 'claude-sonnet-4-6';
    this.baseUrl = (options.baseUrl ?? process.env.NOX_ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com').replace(/\/$/, '');
    this.capabilities = options.capabilities ?? ['chat', 'reasoning', 'coding', 'vision'];
    this.fetchFn = options.fetch ?? fetch;
    this.configured = this.apiKey.trim().length > 0;
  }

  private assertConfigured(): void {
    if (!this.configured) {
      throw new ProviderNotConfiguredError(this.id, 'Set NOX_ANTHROPIC_API_KEY to enable the native Anthropic Claude provider.');
    }
  }

  private buildBody(request: CompletionRequest, stream: boolean): Record<string, unknown> {
    const system = request.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    const messages = request.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }));
    return {
      model: this.model,
      max_tokens: request.maxTokens ?? 1024,
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(system.trim() ? { system } : {}),
      messages,
      stream,
    };
  }

  private headers(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'x-api-key': this.apiKey,
      'anthropic-version': '2023-06-01',
    };
  }

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    this.assertConfigured();
    const response = await this.fetchFn(`${this.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(this.buildBody(request, false)),
      signal: request.signal,
    });
    if (!response.ok) throw await this.toError(response);
    const json = await response.json() as AnthropicResponse;
    return {
      content: extractText(json),
      providerId: this.id,
      model: this.model,
      capability: request.capability,
      attempts: [this.id],
      fallbackUsed: false,
    };
  }

  async stream(request: CompletionRequest, onToken: (token: string) => void): Promise<CompletionResult> {
    this.assertConfigured();
    const response = await this.fetchFn(`${this.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(this.buildBody(request, true)),
      signal: request.signal,
    });
    if (!response.ok) throw await this.toError(response);
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Anthropic stream had no body.');
    const decoder = new TextDecoder();
    let buffer = '';
    let full = '';
    const processLine = (line: string): void => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) return;
      const payload = trimmed.slice(5).trim();
      if (!payload) return;
      try {
        const json = JSON.parse(payload) as { type?: string; delta?: { type?: string; text?: string } };
        if (json.type === 'content_block_delta' && json.delta?.type === 'text_delta' && json.delta.text) {
          full += json.delta.text;
          onToken(json.delta.text);
        }
      } catch { /* ignore partial */ }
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
    const { TransientProviderError, isTransientStatus } = await import('./circuit_breaker.js');
    let detail = '';
    try { detail = await response.text(); } catch { /* ignore */ }
    const safe = detail.slice(0, 200);
    if (isTransientStatus(response.status)) {
      return new TransientProviderError(response.status, `Anthropic upstream error (${response.status}).`);
    }
    return new Error(`Anthropic request failed (${response.status}): ${safe}`);
  }

  toRegistration(): ProviderRegistration {
    return {
      id: this.id,
      kind: this.kind,
      capabilities: this.capabilities,
      configured: this.configured,
      model: this.model || undefined,
    };
  }
}