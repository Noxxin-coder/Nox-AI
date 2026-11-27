import { createHash, timingSafeEqual } from 'node:crypto';

export interface ResolvedIdentity {
  readonly mode: 'local' | 'token';
  readonly userId: string;
  readonly authenticated: boolean;
}

export interface IdentityOptions {
  readonly authMode?: string;
  readonly apiTokens?: string;
}

export interface RequestIdentityInput {
  readonly authorizationHeader?: string | null;
  readonly userIdHeader?: string | null;
  readonly queryUserId?: string | null;
}

export interface OperatorIdentity {
  readonly mode: 'local' | 'token';
  readonly operatorId: string;
  readonly authenticated: boolean;
  readonly isOperator: boolean;
}

export interface OperatorIdentityOptions {
  readonly authMode?: string;
  readonly apiTokens?: string;
  readonly adminTokens?: string;
}

export class OperatorAccessDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OperatorAccessDeniedError';
  }

  toJSON(): { code: string; message: string } {
    return { code: 'forbidden', message: this.message };
  }
}

export class UnauthorizedIdentityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnauthorizedIdentityError';
  }

  toJSON(): { code: string; message: string } {
    return { code: 'unauthorized', message: this.message };
  }
}

function hashToken(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

function safeEqual(a: string, b: string): boolean {
  const bufA = hashToken(a);
  const bufB = hashToken(b);
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function resolveAuthMode(options: IdentityOptions): 'local' | 'token' {
  const mode = (options.authMode ?? process.env.NOX_AUTH_MODE ?? 'local').toLowerCase();
  return mode === 'token' ? 'token' : 'local';
}

function parseTokenMap(apiTokens: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!apiTokens) {
    return map;
  }
  const trimmed = apiTokens.trim();
  if (trimmed.length === 0) {
    return map;
  }

  if (trimmed.startsWith('{')) {
    let parsed: Record<string, string>;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new UnauthorizedIdentityError('NOX_API_TOKENS JSON is invalid.');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new UnauthorizedIdentityError('NOX_API_TOKENS must be a JSON object of token:userId pairs.');
    }
    for (const [token, userId] of Object.entries(parsed)) {
      map.set(token, String(userId));
    }
    return map;
  }

  for (const part of trimmed.split(',')) {
    const [token, userId] = part.trim().split(':');
    if (!token || !userId) {
      throw new UnauthorizedIdentityError('NOX_API_TOKENS must contain token:userId pairs.');
    }
    map.set(token.trim(), userId.trim());
  }
  return map;
}

export function resolveRequestIdentity(
  input: RequestIdentityInput,
  options: IdentityOptions = {}
): ResolvedIdentity {
  const mode = resolveAuthMode(options);
  const apiTokens = options.apiTokens ?? process.env.NOX_API_TOKENS;

  if (mode === 'token') {
    const tokenMap = parseTokenMap(apiTokens);
    const header = (input.authorizationHeader ?? '').trim();
    if (!header.startsWith('Bearer ')) {
      throw new UnauthorizedIdentityError('A valid Bearer token is required.');
    }
    const token = header.slice('Bearer '.length).trim();
    if (!token) {
      throw new UnauthorizedIdentityError('Bearer token is empty.');
    }

    let matchedUserId: string | undefined;
    for (const [mappedToken, mappedUserId] of tokenMap.entries()) {
      if (safeEqual(token, mappedToken)) {
        matchedUserId = mappedUserId;
        break;
      }
    }
    if (!matchedUserId) {
      throw new UnauthorizedIdentityError('Invalid or unknown bearer token.');
    }
    return { mode: 'token', userId: matchedUserId, authenticated: true };
  }

  const userId = (input.userIdHeader ?? input.queryUserId ?? '').trim();
  if (!userId) {
    throw new UnauthorizedIdentityError('A userId is required.');
  }
  return { mode: 'local', userId, authenticated: true };
}

export function resolveAuthModeFromOptions(options: IdentityOptions): 'local' | 'token' {
  return resolveAuthMode(options);
}

function parseAdminTokenMap(adminTokens: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!adminTokens) {
    return map;
  }
  const trimmed = adminTokens.trim();
  if (trimmed.length === 0) {
    return map;
  }

  if (trimmed.startsWith('{')) {
    let parsed: Record<string, string>;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new OperatorAccessDeniedError('NOX_ADMIN_TOKENS JSON is invalid.');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new OperatorAccessDeniedError('NOX_ADMIN_TOKENS must be a JSON object of token:operatorId pairs.');
    }
    for (const [token, operatorId] of Object.entries(parsed)) {
      map.set(token, String(operatorId));
    }
    return map;
  }

  for (const part of trimmed.split(',')) {
    const [token, operatorId] = part.trim().split(':');
    if (!token || !operatorId) {
      throw new OperatorAccessDeniedError('NOX_ADMIN_TOKENS must contain token:operatorId pairs.');
    }
    map.set(token.trim(), operatorId.trim());
  }
  return map;
}

export function resolveOperatorIdentity(
  input: RequestIdentityInput,
  options: OperatorIdentityOptions = {},
): OperatorIdentity {
  const mode = resolveAuthMode(options);
  const adminTokens = options.adminTokens ?? process.env.NOX_ADMIN_TOKENS;

  if (mode === 'token') {
    const adminMap = parseAdminTokenMap(adminTokens);
    const header = (input.authorizationHeader ?? '').trim();
    if (!header.startsWith('Bearer ')) {
      throw new UnauthorizedIdentityError('A valid Bearer token is required.');
    }
    const token = header.slice('Bearer '.length).trim();
    if (!token) {
      throw new UnauthorizedIdentityError('Bearer token is empty.');
    }

    for (const [mappedToken, mappedOperatorId] of adminMap.entries()) {
      if (safeEqual(token, mappedToken)) {
        return { mode: 'token', operatorId: mappedOperatorId, authenticated: true, isOperator: true };
      }
    }
    // Token is valid (or not) — if adminMap is empty or token doesn't match, fail closed.
    throw new OperatorAccessDeniedError('Operator access denied.');
  }

  // local mode
  const configuredAdmins = parseAdminTokenMap(adminTokens);
  if (configuredAdmins.size > 0) {
    // Admin tokens are configured even in local mode — enforce them.
    const header = (input.authorizationHeader ?? '').trim();
    if (header.startsWith('Bearer ')) {
      const token = header.slice('Bearer '.length).trim();
      for (const [mappedToken, mappedOperatorId] of configuredAdmins.entries()) {
        if (safeEqual(token, mappedToken)) {
          return { mode: 'local', operatorId: mappedOperatorId, authenticated: true, isOperator: true };
        }
      }
    }
    throw new OperatorAccessDeniedError('Operator access denied.');
  }

  // No admin tokens configured in local mode — permit local dev operator access.
  const userId = (input.userIdHeader ?? input.queryUserId ?? '').trim();
  const operatorId = userId || 'local-operator';
  return { mode: 'local', operatorId, authenticated: true, isOperator: true };
}