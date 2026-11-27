import type { AuditLogger } from './audit_logger.js';

export interface RateLimiterOptions {
  readonly limit: number;
  readonly windowMs: number;
  readonly auditLogger?: AuditLogger;
  readonly now?: () => number;
}

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly resetAt: number;
  readonly retryAfterSeconds: number;
}

export interface RateLimitHeaders {
  'X-RateLimit-Limit': string;
  'X-RateLimit-Remaining': string;
  'X-RateLimit-Reset': string;
  'Retry-After'?: string;
}

export function extractClientIp(
  socketRemoteAddress: string | undefined,
  forwardedFor: string | null | undefined,
  trustProxy: boolean,
): string {
  if (trustProxy && forwardedFor) {
    const first = forwardedFor.split(',')[0]?.trim();
    if (first) {
      return first;
    }
  }
  return socketRemoteAddress ?? 'unknown';
}

export class SlidingWindowRateLimiter {
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly auditLogger: AuditLogger | undefined;
  private readonly now: () => number;
  private readonly hits = new Map<string, number[]>();

  constructor(options: RateLimiterOptions) {
    this.limit = options.limit;
    this.windowMs = options.windowMs;
    this.auditLogger = options.auditLogger;
    this.now = options.now ?? (() => Date.now());
  }

  check(key: string): RateLimitResult {
    const now = this.now();
    const windowStart = now - this.windowMs;
    const existing = this.hits.get(key) ?? [];
    const pruned = existing.filter((ts) => ts > windowStart);

    if (pruned.length >= this.limit) {
      const oldest = pruned[0] ?? now;
      const resetAt = oldest + this.windowMs;
      const retryAfterSeconds = Math.max(0, Math.ceil((resetAt - now) / 1000));
      this.hits.set(key, pruned);
      void this.auditLogger?.log({
        actor: key,
        action: 'rate_limit.exceeded',
        target: key,
        outcome: 'denied',
        metadata: { limit: this.limit, windowMs: this.windowMs },
      });
      return {
        allowed: false,
        limit: this.limit,
        remaining: 0,
        resetAt,
        retryAfterSeconds,
      };
    }

    pruned.push(now);
    this.hits.set(key, pruned);
    const resetAt = (pruned[0] ?? now) + this.windowMs;
    return {
      allowed: true,
      limit: this.limit,
      remaining: Math.max(0, this.limit - pruned.length),
      resetAt,
      retryAfterSeconds: 0,
    };
  }

  toHeaders(result: RateLimitResult): RateLimitHeaders {
    const headers: RateLimitHeaders = {
      'X-RateLimit-Limit': String(result.limit),
      'X-RateLimit-Remaining': String(result.remaining),
      'X-RateLimit-Reset': String(Math.ceil(result.resetAt / 1000)),
    };
    if (!result.allowed) {
      headers['Retry-After'] = String(result.retryAfterSeconds);
    }
    return headers;
  }

  reset(key?: string): void {
    if (key) {
      this.hits.delete(key);
    } else {
      this.hits.clear();
    }
  }
}

export interface RateLimitConfig {
  readonly chatPerMin: number;
  readonly studioPerMin: number;
  readonly generalPerMin: number;
  readonly trustProxy: boolean;
}

export function resolveRateLimitConfig(env: NodeJS.ProcessEnv = process.env): RateLimitConfig {
  const parse = (value: string | undefined, fallback: number): number => {
    if (value === undefined) return fallback;
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
  };
  return {
    chatPerMin: parse(env.NOX_RATE_LIMIT_CHAT_PER_MIN, 60),
    studioPerMin: parse(env.NOX_RATE_LIMIT_STUDIO_PER_MIN, 20),
    generalPerMin: parse(env.NOX_RATE_LIMIT_GENERAL_PER_MIN, 120),
    trustProxy: (env.NOX_TRUST_PROXY ?? '').toLowerCase() === 'true',
  };
}