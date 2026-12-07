export {
  RouterError,
  ProviderNotConfiguredError,
  NoProviderAvailableError,
  RoutingBudgetExceededError,
  PrivacyPolicyViolationError,
} from './errors.js';

export {
  CHAT_CAPABILITIES,
  type Capability,
  type PrivacyMode,
  CAPABILITY_DESCRIPTIONS,
  type CompletionRequest,
  type CompletionResult,
  type ProviderRegistration,
  type ProviderRegistry,
} from './provider_types.js';

export { InMemoryProviderRegistry } from './provider_registry.js';

export type {
  InteractionMode,
  InteractionModeConfig,
} from './interaction_modes.js';
export {
  DEFAULT_INTERACTION_MODE,
  INTERACTION_MODE_CONFIGS,
  resolveInteractionModeConfig,
  buildSystemPrompt,
  isTrivialQuery,
} from './interaction_modes.js';

export { NoxAiOpenAiAdapter, type NoxAiAdapterOptions } from './nox_adapter.js';
export { GeminiProviderAdapter, type GeminiAdapterOptions } from './gemini_adapter.js';
export { AnthropicProviderAdapter, type AnthropicAdapterOptions } from './anthropic_adapter.js';
export {
  SovereignCloudAdapter,
  validateSovereignCloudUrl,
  type SovereignCloudAdapterOptions,
  type SovereignCloudStatus,
} from './sovereign_cloud_adapter.js';
export {
  NOXXIN_SYSTEM_IDENTITY,
  applyNoxxinIdentity,
  type ApplyNoxxinIdentityOptions,
} from './noxxin_identity.js';
export {
  CircuitBreakerImpl,
  isTransientStatus,
  TransientProviderError,
  type CircuitBreaker,
  type CircuitState,
  type CircuitBreakerOptions,
} from './circuit_breaker.js';

export type {
  CompletionProviderAdapter,
  AdapterRegistration,
  RouterFallbackPolicy,
  CoreRouterOptions,
  RouterAuditLogger,
} from './router.js';
export { CoreRouter, isLocalAdapter } from './router.js';