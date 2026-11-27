import { mkdirSync, accessSync, constants } from 'node:fs';
import { join, resolve } from 'node:path';

export interface StartupCheckOptions {
  readonly dataDir?: string;
}

export interface StartupCheckResult {
  readonly ok: boolean;
  readonly warnings: readonly string[];
  readonly errors: readonly string[];
}

export class StartupSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StartupSecurityError';
  }

  toJSON(): { code: string; message: string } {
    return { code: 'startup_security_error', message: this.message };
  }
}

function nonEmpty(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

export function validateStartupConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: StartupCheckOptions = {},
): StartupCheckResult {
  const warnings: string[] = [];
  const errors: string[] = [];
  const nodeEnv = env.NODE_ENV ?? 'development';
  const authMode = (env.NOX_AUTH_MODE ?? 'local').toLowerCase();
  const strictProd = (env.NOX_STRICT_PROD ?? '').toLowerCase() === 'true';
  const hasApiTokens = nonEmpty(env.NOX_API_TOKENS);
  const hasAdminTokens = nonEmpty(env.NOX_ADMIN_TOKENS);
  const hasCorsOrigins = nonEmpty(env.NOX_CORS_ORIGINS);

  if (nodeEnv === 'production') {
    if (authMode === 'local') {
      warnings.push('NODE_ENV=production but NOX_AUTH_MODE=local; set NOX_AUTH_MODE=token for public deployments.');
    }
    if (!hasAdminTokens) {
      warnings.push('NODE_ENV=production but NOX_ADMIN_TOKENS is empty; Labs operator endpoints will fail closed in token mode.');
    }
    if (!hasCorsOrigins) {
      warnings.push('NODE_ENV=production but NOX_CORS_ORIGINS is empty; CORS is restricted to same-origin only.');
    }
  }

  if (strictProd) {
    if (authMode !== 'token') {
      errors.push('NOX_STRICT_PROD=true requires NOX_AUTH_MODE=token.');
    }
    if (!hasApiTokens) {
      errors.push('NOX_STRICT_PROD=true requires a non-empty NOX_API_TOKENS.');
    }
  }

  const dataDir = options.dataDir ?? env.NOX_DATA_DIR;
  if (dataDir) {
    try {
      mkdirSync(resolve(dataDir), { recursive: true });
      const probe = join(resolve(dataDir), '.startup_write_probe');
      mkdirSync(resolve(dataDir), { recursive: true });
      accessSync(resolve(dataDir), constants.W_OK);
      // Write-and-delete probe to confirm writability without leaving artifacts.
      try {
        const fs = require('node:fs') as typeof import('node:fs');
        fs.writeFileSync(probe, 'ok', { encoding: 'utf8', mode: 0o600 });
        fs.unlinkSync(probe);
      } catch {
        errors.push('NOX_DATA_DIR is not writable.');
      }
    } catch {
      errors.push('NOX_DATA_DIR could not be created or is not writable.');
    }
  }

  return { ok: errors.length === 0, warnings, errors };
}

export function assertStartupConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: StartupCheckOptions = {},
): StartupCheckResult {
  const result = validateStartupConfig(env, options);
  if (!result.ok) {
    throw new StartupSecurityError(result.errors.join(' '));
  }
  return result;
}