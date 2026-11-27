import type { ChatMessage } from '../../providers/openaiCompatible.js';
import type { Capability, CompletionRequest, CompletionResult, ProviderRegistration } from './provider_types.js';
import { ProviderNotConfiguredError } from './errors.js';

export interface GeminiAdapterOptions {
  readonly apiKey?: string;
  readonly model?: string;
  readonly baseUrl?: string;
  readonly capabilities?: readonly Capability[];
  readonly fetch?: typeof fetch;
}

interface GeminiPart { readonly text?: string }
interface GeminiCandidate { readonly content?: { readonly parts?: readonly GeminiPart[] } }
interface GeminiResponse { readonly candidates?: readonly GeminiCandidate[] }

function extractText(json: GeminiResponse): string {
  const parts = json.candidates?.[0]?.content?.parts ?? [];
  return parts.map((p) => p.text ?? '').join('');
}

export class GeminiProviderAdapter {
  readonly id = 'gemini';
  readonly kind = 'gemini';
  readonly capabilities: readonly Capability[];
  readonly configured: boolean;
  readonly model: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(options: GeminiAdapterOptions = {}) {
    this.apiKey = options.apiKey ?? process.env.NOX_GEMINI_API_KEY ?? '';
    this.model = options.model ?? process.env.NOX_GEMINI_MODEL ?? 'gemini-2.5-flash';
    this.baseUrl = (options.baseUrl ?? process.env.NOX_GEMINI_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
    this.capabilities = options.capabilities ?? ['chat', 'reasoning', 'coding', 'vision'];
    this.fetchFn = options.fetch ?? fetch;
    this.configured = this.apiKey.trim().length > 0;
  }

  private assertConfigured(): void {
    if (!this.configured) {
      throw new ProviderNotConfiguredError(this.id, 'Set NOX_GEMINI_API_KEY to enable the native Google Gemini provider.');
    }
  }

  private buildContents(messages: readonly ChatMessage[]): { role: string; parts: GeminiPart[] }[] {
    return messages.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));
  }

  private buildSystemInstruction(messages: readonly ChatMessage[]): { parts: GeminiPart[] } | undefined {
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    if (!system.trim()) return undefined;
    return { parts: [{ text: system }] };
  }

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    this.assertConfigured();
    const nonSystem = request.messages.filter((m) => m.role !== 'system');
    const body = {
      contents: this.buildContents(nonSystem),
      systemInstruction: this.buildSystemInstruction(request.messages),
      generationConfig: { ...(request.maxTokens ? { maxOutputTokens: request.maxTokens } : {}), ...(request.temperature !== undefined ? { temperature: request.temperature } : {}) },
    };
    const url = `${this.baseUrl}/models/${this.model}:generateContent`;
    const response = await this.fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
      body: JSON.stringify(body),
      signal: request.signal,
    });
    if (!response.ok) {
      throw await this.toError(response);
    }
    const json = await response.json() as GeminiResponse;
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
    const nonSystem = request.messages.filter((m) => m.role !== 'system');
    const body = {
      contents: this.buildContents(nonSystem),
      systemInstruction: this.buildSystemInstruction(request.messages),
      generationConfig: { ...(request.maxTokens ? { maxOutputTokens: request.maxTokens } : {}), ...(request.temperature !== undefined ? { temperature: request.temperature } : {}) },
    };
    const url = `${this.baseUrl}/models/${this.model}:streamGenerateContent?alt=sse`;
    const response = await this.fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
      body: JSON.stringify(body),
      signal: request.signal,
    });
    if (!response.ok) {
      throw await this.toError(response);
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Gemini stream had no body.');
    const decoder = new TextDecoder();
    let buffer = '';
    let full = '';
    const processLine = (line: string): void => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) return;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      try {
        const json = JSON.parse(payload) as GeminiResponse;
        const text = extractText(json);
        if (text) { full += text; onToken(text); }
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
      return new TransientProviderError(response.status, `Gemini upstream error (${response.status}).`);
    }
    return new Error(`Gemini request failed (${response.status}): ${safe}`);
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