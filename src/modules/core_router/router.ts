import { isIP } from 'node:net';
import type {
  Capability,
  CompletionRequest,
  CompletionResult,
  PrivacyMode,
  ProviderRegistration,
} from './provider_types.js';
import { NoProviderAvailableError, PrivacyPolicyViolationError, ProviderNotConfiguredError } from './errors.js';
import { CircuitBreakerImpl, isTransientStatus, TransientProviderError, type CircuitBreaker, type CircuitState } from './circuit_breaker.js';

function isLoopbackUrl(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  try {
    const clean = new URL(baseUrl).hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (clean === 'localhost' || clean === '127.0.0.1' || clean === '::1') return true;
    return isIP(clean) === 4 && clean.startsWith('127.');
  } catch {
    return false;
  }
}

/**
 * True ONLY when the adapter targets a local/loopback endpoint. Strictly false
 * for cloud adapters (gemini, anthropic) and any remote URL.
 */
export function isLocalAdapter(registration: ProviderRegistration): boolean {
  const id = registration.id.toLowerCase();
  const kind = registration.kind.toLowerCase();
  if (id === 'noxxin-cloud' || id.includes('sovereign-cloud') || kind === 'sovereign-cloud') return false;
  if (id.includes('gemini') || id.includes('anthropic') || id.includes('openai')) return false;
  if (id === 'noxxin-native' || kind === 'sovereign-local') {
    return registration.baseUrl ? isLoopbackUrl(registration.baseUrl) : true;
  }
  if (id.includes('ollama') || id.includes('llama')) return true;
  return isLoopbackUrl(registration.baseUrl);
}

export interface CompletionProviderAdapter {
  readonly id: string;
  readonly capabilities: readonly Capability[];
  readonly configured: boolean;
  complete(request: CompletionRequest): Promise<CompletionResult>;
  stream(request: CompletionRequest, onToken: (token: string) => void): Promise<CompletionResult>;
}

export interface AdapterRegistration {
  readonly registration: ProviderRegistration;
  readonly adapter: CompletionProviderAdapter;
}

export interface RouterFallbackPolicy {
  readonly strategy: 'first_available' | 'round_robin';
  readonly maxAttempts?: number;
}

export interface RouterAuditLogger {
  log(entry: { actor: string; action: string; target: string; outcome: string; metadata?: Record<string, unknown> }): Promise<void>;
}

export interface CoreRouterOptions {
  readonly adapters: readonly AdapterRegistration[];
  readonly fallbackPolicy?: RouterFallbackPolicy;
  readonly maxFallbackAttempts?: number;
  readonly fallbackOrder?: readonly string[];
  readonly auditLogger?: RouterAuditLogger;
  readonly circuitBreakerOptions?: { readonly failureThreshold?: number; readonly cooldownMs?: number; readonly now?: () => number };
}

export class CoreRouter {
  private readonly adapters: Map<string, CompletionProviderAdapter>;
  private readonly registrations: Map<string, ProviderRegistration>;
  private readonly fallbackPolicy: RouterFallbackPolicy;
  private readonly maxFallbackAttempts: number;
  private readonly fallbackOrder: readonly string[] | undefined;
  private readonly auditLogger: RouterAuditLogger | undefined;
  private readonly breakers = new Map<string, CircuitBreaker>();
  private roundRobinIndex = 0;

  constructor(options: CoreRouterOptions) {
    this.adapters = new Map();
    this.registrations = new Map();
    this.fallbackPolicy = options.fallbackPolicy ?? { strategy: 'first_available' };
    this.maxFallbackAttempts = options.maxFallbackAttempts ?? 3;
    this.fallbackOrder = options.fallbackOrder;
    this.auditLogger = options.auditLogger;
    for (const entry of options.adapters) {
      this.adapters.set(entry.registration.id, entry.adapter);
      this.registrations.set(entry.registration.id, entry.registration);
      this.breakers.set(entry.registration.id, new CircuitBreakerImpl(options.circuitBreakerOptions));
    }
  }

  private breakerFor(id: string): CircuitBreaker {
    let breaker = this.breakers.get(id);
    if (!breaker) {
      breaker = new CircuitBreakerImpl();
      this.breakers.set(id, breaker);
    }
    return breaker;
  }

  circuitState(id: string): CircuitState {
    return this.breakerFor(id).state;
  }

  private candidatesFor(capability: Capability): ProviderRegistration[] {
    return Array.from(this.registrations.values())
      .filter((r) => r.configured && r.capabilities.includes(capability));
  }

  async route(capability: Capability, privacyMode: PrivacyMode = 'hybrid'): Promise<ProviderRegistration> {
    let candidates = this.candidatesFor(capability);
    if (privacyMode === 'local') {
      candidates = candidates.filter((r) => isLocalAdapter(r));
      if (candidates.length === 0) {
        throw new PrivacyPolicyViolationError(
          `privacyMode "local" requires a local adapter for capability "${capability}", but none is configured. Cloud providers are blocked.`,
        );
      }
    }
    if (candidates.length === 0) {
      throw new ProviderNotConfiguredError(
        capability,
        `No configured provider supports capability "${capability}". Register a provider adapter with this capability.`
      );
    }
    if (this.fallbackPolicy.strategy === 'round_robin') {
      const index = this.roundRobinIndex % candidates.length;
      this.roundRobinIndex += 1;
      return candidates[index];
    }
    return candidates[0];
  }

  private orderedCandidates(capability: Capability, providerId?: string, privacyMode: PrivacyMode = 'hybrid'): ProviderRegistration[] {
    if (providerId) {
      const explicit = this.registrations.get(providerId);
      if (!explicit) return [];
      if (privacyMode === 'local' && !isLocalAdapter(explicit)) return [];
      return [explicit];
    }
    let candidates = this.candidatesFor(capability);
    if (privacyMode === 'local') {
      candidates = candidates.filter((r) => isLocalAdapter(r));
    }
    if (this.fallbackOrder && this.fallbackOrder.length > 0) {
      const byId = new Map(candidates.map((c) => [c.id, c]));
      const ordered: ProviderRegistration[] = [];
      for (const id of this.fallbackOrder) {
        const found = byId.get(id);
        if (found) { ordered.push(found); byId.delete(id); }
      }
      for (const rest of byId.values()) ordered.push(rest);
      return ordered;
    }
    if (this.fallbackPolicy.strategy === 'round_robin') {
      const shift = this.roundRobinIndex % Math.max(candidates.length, 1);
      this.roundRobinIndex += 1;
      return [...candidates.slice(shift), ...candidates.slice(0, shift)];
    }
    return candidates;
  }

  private async attempt(
    provider: CompletionProviderAdapter,
    request: CompletionRequest,
    onToken?: (token: string) => void
  ): Promise<CompletionResult> {
    if (onToken) {
      return provider.stream(request, onToken);
    }
    return provider.complete(request);
  }

  private isTransient(error: unknown): boolean {
    if (error instanceof TransientProviderError) return isTransientStatus(error.status);
    if (error instanceof Error) {
      return /network|timeout|fetch failed|aborted/i.test(error.message);
    }
    return false;
  }

  private async runWithFailover(
    request: CompletionRequest,
    onToken: ((token: string) => void) | undefined,
    explicitProviderId: string | undefined,
  ): Promise<CompletionResult> {
    const privacyMode: PrivacyMode = request.privacyMode ?? 'hybrid';
    const candidates = this.orderedCandidates(request.capability, explicitProviderId, privacyMode);
    if (candidates.length === 0) {
      if (privacyMode === 'local') {
        throw new PrivacyPolicyViolationError(
          `privacyMode "local" blocks all cloud providers for capability "${request.capability}" and no local adapter is available.`,
        );
      }
      if (explicitProviderId) {
        throw new ProviderNotConfiguredError(explicitProviderId, `Provider "${explicitProviderId}" is not registered or not configured.`);
      }
      throw new ProviderNotConfiguredError(
        request.capability,
        `No configured provider supports capability "${request.capability}". Register a provider adapter with this capability.`
      );
    }

    const maxAttempts = Math.min(this.maxFallbackAttempts, candidates.length);
    const attempts: string[] = [];

    for (let i = 0; i < maxAttempts; i++) {
      const candidate = candidates[i];
      attempts.push(candidate.id);
      const adapter = this.adapters.get(candidate.id);
      if (!adapter || !adapter.configured) {
        if (explicitProviderId) {
          throw new ProviderNotConfiguredError(candidate.id, `Provider "${candidate.id}" is not configured.`);
        }
        continue;
      }
      const breaker = this.breakerFor(candidate.id);
      if (!breaker.canAttempt()) {
        continue;
      }
      try {
        const result = await this.attempt(adapter, request, onToken);
        breaker.recordSuccess();
        return { ...result, attempts, fallbackUsed: i > 0 };
      } catch (error) {
        if (this.isTransient(error)) {
          breaker.recordFailure();
          await this.auditLogger?.log({
            actor: 'core_router',
            action: 'router.failover',
            target: candidate.id,
            outcome: 'error',
            metadata: { attempt: i + 1, reason: error instanceof Error ? error.message : 'transient' },
          });
          continue;
        }
        // Non-transient: surface to caller without tripping breaker.
        throw error;
      }
    }

    if (privacyMode === 'local') {
      throw new PrivacyPolicyViolationError(
        `privacyMode "local": all local adapters failed for capability "${request.capability}" (tried: ${attempts.join(', ') || 'none'}). Cloud failover is blocked.`,
      );
    }
    throw new NoProviderAvailableError(request.capability, attempts);
  }

  async complete(request: CompletionRequest & { readonly providerId?: string }): Promise<CompletionResult> {
    return this.runWithFailover(request, undefined, request.providerId);
  }

  async stream(
    request: CompletionRequest & { readonly providerId?: string },
    onToken: (token: string) => void
  ): Promise<CompletionResult> {
    return this.runWithFailover(request, onToken, request.providerId);
  }

  listProviders(): ProviderRegistration[] {
    return Array.from(this.registrations.values());
  }
}