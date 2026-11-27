export type CircuitState = 'closed' | 'open' | 'half_open';

export interface CircuitBreakerOptions {
  readonly failureThreshold?: number;
  readonly cooldownMs?: number;
  readonly now?: () => number;
}

export interface CircuitBreaker {
  readonly state: CircuitState;
  canAttempt(): boolean;
  recordSuccess(): void;
  recordFailure(): void;
}

export class CircuitBreakerImpl implements CircuitBreaker {
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private failures = 0;
  private openedAt = 0;
  private currentState: CircuitState = 'closed';

  constructor(options: CircuitBreakerOptions = {}) {
    this.failureThreshold = options.failureThreshold ?? 3;
    this.cooldownMs = options.cooldownMs ?? 30_000;
    this.now = options.now ?? (() => Date.now());
  }

  get state(): CircuitState {
    if (this.currentState === 'open' && this.now() - this.openedAt >= this.cooldownMs) {
      this.currentState = 'half_open';
    }
    return this.currentState;
  }

  canAttempt(): boolean {
    const state = this.state;
    return state === 'closed' || state === 'half_open';
  }

  recordSuccess(): void {
    this.failures = 0;
    this.currentState = 'closed';
  }

  recordFailure(): void {
    this.failures += 1;
    if (this.currentState === 'half_open' || this.failures >= this.failureThreshold) {
      this.currentState = 'open';
      this.openedAt = this.now();
    }
  }
}

export function isTransientStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

export class TransientProviderError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = 'TransientProviderError';
  }
}