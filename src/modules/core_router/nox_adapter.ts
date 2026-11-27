import {
  DEFAULT_MODEL_CONFIG,
  validateModelConfig,
  type ModelConfig,
} from '../../config.js';
import {
  streamChatCompletion,
  requestChatCompletion,
  type ChatMessage,
} from '../../providers/openaiCompatible.js';
import type { Capability, CompletionRequest, CompletionResult, ProviderRegistration } from './provider_types.js';
import { ProviderNotConfiguredError } from './errors.js';
import { buildSystemPrompt, type InteractionMode } from './interaction_modes.js';

export interface NoxAiAdapterOptions {
  modelConfig?: Partial<ModelConfig>;
  interactionMode?: InteractionMode;
  allowedCapabilities?: readonly Capability[];
}

export class NoxAiOpenAiAdapter {
  readonly id = 'nox-ai-core';
  readonly kind = 'nox-ai';
  readonly capabilities: readonly Capability[];
  readonly configured: boolean;
  readonly baseUrl: string;
  readonly model: string;
  private readonly modelConfig: ModelConfig;
  private readonly interactionMode: InteractionMode;

  constructor(options: NoxAiAdapterOptions = {}) {
    this.interactionMode = options.interactionMode ?? 'normal';
    this.capabilities = options.allowedCapabilities ?? ['chat', 'reasoning', 'coding'];
    try {
      const merged = { ...DEFAULT_MODEL_CONFIG, ...options.modelConfig };
      this.modelConfig = validateModelConfig(merged);
      this.baseUrl = this.modelConfig.baseUrl;
      this.model = this.modelConfig.model;
      this.configured = true;
    } catch {
      this.modelConfig = DEFAULT_MODEL_CONFIG;
      this.baseUrl = '';
      this.model = '';
      this.configured = false;
    }
  }

  private assertConfigured(): void {
    if (!this.configured) {
      throw new ProviderNotConfiguredError(
        this.id,
        'Configure NOX_PROVIDER, NOX_BASE_URL, and NOX_MODEL (or use Settings UI) to connect to an OpenAI-compatible server (e.g., Ollama at http://localhost:11434, model llama3.1).'
      );
    }
  }

  private buildMessages(request: CompletionRequest): ChatMessage[] {
    const systemPrompt = buildSystemPrompt(this.interactionMode);
    const messages: ChatMessage[] = [];
    if (systemPrompt.trim()) {
      messages.push({ role: 'system', content: systemPrompt });
    }
    for (const msg of request.messages) {
      messages.push(msg);
    }
    return messages;
  }

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    this.assertConfigured();
    const messages = this.buildMessages(request);
    const content = await requestChatCompletion(this.modelConfig, messages, {
      maxTokens: request.maxTokens ?? this.modelConfig.timeoutMs ? 512 : 1024,
      temperature: request.temperature,
      signal: request.signal,
    });
    return {
      content,
      providerId: this.id,
      model: this.model,
      capability: request.capability,
      attempts: [this.id],
      fallbackUsed: false,
    };
  }

  async stream(request: CompletionRequest, onToken: (token: string) => void): Promise<CompletionResult> {
    this.assertConfigured();
    const messages = this.buildMessages(request);
    const content = await streamChatCompletion(this.modelConfig, messages, onToken, request.signal);
    return {
      content,
      providerId: this.id,
      model: this.model,
      capability: request.capability,
      attempts: [this.id],
      fallbackUsed: false,
    };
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