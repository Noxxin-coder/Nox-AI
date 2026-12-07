import { isIP } from 'node:net';
import { SecurityError } from '../security_guard/errors.js';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (LOOPBACK_HOSTS.has(normalized)) return true;
  if (isIP(normalized) === 4 && normalized.startsWith('127.')) return true;
  return false;
}

export interface LoopbackValidationResult {
  readonly ok: boolean;
  readonly url?: URL;
  readonly reason?: string;
}

/**
 * Validates that a local multimodal Studio worker URL (`sd-server`, `whisper-cli`,
 * `piper`, or local Blender bridge) targets strictly loopback HTTP(S) (`127.0.0.1`,
 * `localhost`, `::1`). Blocks SSRF to remote hosts or private LAN/cloud metadata IPs.
 * Throws `SecurityError` on any invalid or non-loopback URL.
 */
export function validateLoopbackWorkerUrl(rawUrl: string, envVarName = 'STUDIO_WORKER_URL'): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SecurityError(`Invalid worker URL syntax in ${envVarName}.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SecurityError(`Unsupported worker URL protocol "${parsed.protocol}" in ${envVarName}. Only http and https are allowed.`);
  }
  if (parsed.username || parsed.password) {
    throw new SecurityError(`Worker URLs in ${envVarName} must not contain embedded credentials.`);
  }
  if (!isLoopbackHost(parsed.hostname)) {
    throw new SecurityError(`Refusing non-loopback local Studio worker URL "${rawUrl}" in ${envVarName}. Only loopback hosts are allowed.`);
  }
  return parsed;
}

export function assertLoopbackWorkerUrl(rawUrl: string, envVarName = 'STUDIO_WORKER_URL'): string {
  const parsed = validateLoopbackWorkerUrl(rawUrl, envVarName);
  return parsed.toString().replace(/\/$/, '');
}
