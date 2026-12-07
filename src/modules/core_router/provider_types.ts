import type { ChatMessage } from '../../providers/openaiCompatible.js';

export const CHAT_CAPABILITIES = [
  'chat',
  'reasoning',
  'coding',
  'vision',
  'image_gen',
  'video_gen',
  'audio_asr',
  'audio_tts',
  'embedding',
] as const;

export type Capability =
  (typeof CHAT_CAPABILITIES)[number];

export type PrivacyMode = 'local' | 'hybrid' | 'cloud';

export const CAPABILITY_DESCRIPTIONS: Record<Capability, string> = {
  chat: 'General conversational turn-taking.',
  reasoning: 'Step-by-step multi-hop reasoning.',
  coding: 'Code generation, review, and refactoring assistance.',
  vision: 'Image understanding and multimodal understanding.',
  image_gen: 'Text-to-image generation.',
  video_gen: 'Text-to-video generation.',
  audio_asr: 'Speech recognition / transcription.',
  audio_tts: 'Speech synthesis / text-to-speech.',
  embedding: 'Vector embedding creation for retrieval.',
};

export interface CompletionRequest {
  readonly messages: readonly ChatMessage[];
  readonly capability: Capability;
  readonly mode?: string;
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly signal?: AbortSignal;
  readonly privacyMode?: PrivacyMode;
}

export interface CompletionResult {
  readonly content: string;
  readonly providerId: string;
  readonly model: string;
  readonly capability: Capability;
  readonly attempts: readonly string[];
  readonly fallbackUsed: boolean;
}

export interface ProviderRegistration {
  readonly id: string;
  readonly kind: string;
  readonly capabilities: readonly Capability[];
  readonly configured: boolean;
  readonly baseUrl?: string;
  readonly model?: string;
}

export interface ProviderRegistry {
  register(registration: ProviderRegistration): void;
  list(): ProviderRegistration[];
  findFor(capability: Capability): ProviderRegistration | undefined;
}