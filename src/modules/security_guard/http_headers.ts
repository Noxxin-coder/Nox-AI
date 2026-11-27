import type { IncomingMessage, ServerResponse } from 'node:http';

export const BASE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

export const DEFAULT_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'";

export interface CorsConfig {
  readonly allowedOrigins: ReadonlySet<string>;
  readonly restricted: boolean;
}

export function resolveCorsConfig(env: NodeJS.ProcessEnv = process.env): CorsConfig {
  const raw = env.NOX_CORS_ORIGINS;
  if (!raw || !raw.trim()) {
    return { allowedOrigins: new Set(), restricted: true };
  }
  const origins = raw
    .split(',')
    .map((o) => o.trim())
    .filter((o) => o.length > 0);
  return { allowedOrigins: new Set(origins), restricted: true };
}

export function applySecurityHeaders(
  response: ServerResponse,
  options: { readonly csp?: string; readonly skipCsp?: boolean } = {},
): void {
  for (const [name, value] of Object.entries(BASE_SECURITY_HEADERS)) {
    if (!response.hasHeader(name)) {
      response.setHeader(name, value);
    }
  }
  if (!options.skipCsp && !response.hasHeader('Content-Security-Policy')) {
    response.setHeader('Content-Security-Policy', options.csp ?? DEFAULT_CSP);
  }
}

export function isOriginAllowed(origin: string | undefined, config: CorsConfig): boolean {
  if (!origin) return false;
  return config.allowedOrigins.has(origin);
}

export function applyCorsHeaders(
  request: IncomingMessage,
  response: ServerResponse,
  config: CorsConfig,
): boolean {
  const origin = request.headers.origin;
  if (!origin) {
    return true;
  }
  if (isOriginAllowed(origin, config)) {
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Vary', 'Origin');
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Nox-User-Id');
    return true;
  }
  return false;
}