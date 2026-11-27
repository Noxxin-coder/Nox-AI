export { SecurityError, PermissionRequiredError, UntrustedContentError } from './errors.js';
export {
  validateSurfaceUrl,
  assertSafeSurfaceUrl,
  type SurfaceUrlValidation,
} from './url_validator.js';
export {
  UntrustedContentSanitizer,
  defaultSanitizer,
} from './sanitizer.js';
export {
  AuditLogger,
  InMemoryAuditLogger,
  createAuditLogger,
  type AuditLogEntry,
  PersistentAuditLogger,
} from './audit_logger.js';
export {
  UnauthorizedIdentityError,
  OperatorAccessDeniedError,
  resolveRequestIdentity,
  resolveOperatorIdentity,
  resolveAuthModeFromOptions,
  type ResolvedIdentity,
  type RequestIdentityInput,
  type IdentityOptions,
  type OperatorIdentity,
  type OperatorIdentityOptions,
} from './identity.js';
export {
  SlidingWindowRateLimiter,
  extractClientIp,
  resolveRateLimitConfig,
  type RateLimiterOptions,
  type RateLimitResult,
  type RateLimitHeaders,
  type RateLimitConfig,
} from './rate_limiter.js';
export {
  InMemoryQuotaManager,
  PersistentQuotaManager,
  resolveDailyQuotaUnits,
  QUOTA_WEIGHTS,
  type QuotaManager,
  type QuotaManagerOptions,
  type QuotaStatus,
  type QuotaAction,
} from './quota_manager.js';
export {
  applySecurityHeaders,
  applyCorsHeaders,
  isOriginAllowed,
  resolveCorsConfig,
  BASE_SECURITY_HEADERS,
  DEFAULT_CSP,
  type CorsConfig,
} from './http_headers.js';
export {
  validateStartupConfig,
  assertStartupConfig,
  StartupSecurityError,
  type StartupCheckOptions,
  type StartupCheckResult,
} from './startup_check.js';