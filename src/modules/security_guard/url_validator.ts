import { isIP } from 'node:net';
import { SecurityError } from './errors.js';

const HTTP_SCHEMES = new Set(['http:', 'https:']);

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.',
  '0.0.0.0',
  '::',
  '::1',
]);

const BLOCKED_HOSTNAME_SUFFIXES = ['.localhost', '.local', '.internal', '.onion'];

const ONION_SUFFIX = '.onion';

function isBlockedIpv4(hostname: string): boolean {
  const parts = hostname.split('.');
  if (parts.length !== 4) {
    return false;
  }
  const octets = parts.map((part) => Number.parseInt(part, 10));
  if (octets.some((octet) => Number.isNaN(octet) || octet < 0 || octet > 255)) {
    return false;
  }
  const first = octets[0] ?? 0;
  const second = octets[1] ?? 0;
  if (first === 0) return true; // 0.0.0.0/8
  if (first === 10) return true; // 10.0.0.0/8
  if (first === 127) return true; // 127.0.0.0/8 (loopback)
  if (first === 169 && second === 254) return true; // 169.254.0.0/16
  if (first === 172 && second >= 16 && second <= 31) return true; // 172.16.0.0/12
  if (first === 192 && second === 168) return true; // 192.168.0.0/16
  if (first >= 224) return true; // 224.0.0.0/4 + 240.0.0.0/4 reserved
  // 100.64.0.0/10 CGNAT
  if (first === 100 && second >= 64 && second <= 127) return true;
  return false;
}

function expandIpv6(hostname: string): number[] | null {
  const value = hostname.replace(/^\[/, '').replace(/\]$/, '').toLowerCase();
  if (!value.includes(':')) {
    return null;
  }
  const doubleColon = value.includes('::');
  const sections = doubleColon ? value.split('::') : [value];
  const head = (sections[0] ?? '')
    .split(':')
    .filter((part) => part.length > 0)
    .map((part) => Number.parseInt(part, 16));
  const tail = (sections[1] ?? '')
    .split(':')
    .filter((part) => part.length > 0)
    .map((part) => Number.parseInt(part, 16));
  if (head.some(Number.isNaN) || tail.some(Number.isNaN)) {
    return null;
  }
  const missing = 8 - head.length - tail.length;
  if (doubleColon) {
    if (missing < 1) {
      return null;
    }
    const middle = new Array<number>(missing).fill(0);
    return [...head, ...middle, ...tail];
  }
  if (head.length !== 8) {
    return null;
  }
  return head;
}

function embeddedIpv4FromMapped(hostname: string): string | null {
  const groups = expandIpv6(hostname);
  if (groups === null) {
    return null;
  }
  // ::ffff:0:0/96 -> first 5 groups zero, group 5 = 0xffff, groups 6-7 = IPv4
  const firstFiveZero = groups.slice(0, 5).every((g) => g === 0);
  const prefixFfff = groups[5] === 0xffff;
  if (!firstFiveZero || !prefixFfff) {
    return null;
  }
  const highWord = (groups[6] ?? 0) & 0xffff;
  const lowWord = (groups[7] ?? 0) & 0xffff;
  const ipv4Int = ((highWord << 16) | lowWord) >>> 0;
  return [
    (ipv4Int >>> 24) & 255,
    (ipv4Int >>> 16) & 255,
    (ipv4Int >>> 8) & 255,
    ipv4Int & 255,
  ].join('.');
}

function isBlockedIpv6(hostname: string): boolean {
  const groups = expandIpv6(hostname);
  if (groups === null) {
    return false;
  }
  const allZero = groups.every((group) => group === 0);
  if (allZero) {
    return true; // :: (unspecified)
  }
  const isLoopback =
    groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1;
  if (isLoopback) {
    return true; // ::1
  }
  const first = groups[0] ?? 0;
  const linkLocal = first >= 0xfe80 && first <= 0xfebf; // fe80::/10
  if (linkLocal) {
    return true;
  }
  const uniqueLocal = (first >> 6) === 0x3f && first >= 0xfc00 && first <= 0xfdff; // fc00::/7
  if (uniqueLocal) {
    return true;
  }
  const multicast = first >= 0xff00 && first <= 0xffff; // ff00::/8
  if (multicast) {
    return true;
  }
  const mappedIpv4 = embeddedIpv4FromMapped(hostname);
  if (mappedIpv4 !== null && isBlockedIpv4(mappedIpv4)) {
    return true;
  }
  return false;
}

export interface SurfaceUrlValidation {
  ok: boolean;
  url?: URL;
  reason?: string;
}

export function validateSurfaceUrl(
  rawUrl: string,
  options: { allowHttp?: boolean } = {}
): SurfaceUrlValidation {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'Invalid URL syntax.' };
  }

  if (!HTTP_SCHEMES.has(parsed.protocol) || (!options.allowHttp && parsed.protocol !== 'https:')) {
    if (parsed.protocol === 'https:' && !options.allowHttp) {
      return { ok: false, reason: 'HTTPS-only validation is required.' };
    }
    if (!HTTP_SCHEMES.has(parsed.protocol)) {
      return { ok: false, reason: `Unsupported scheme "${parsed.protocol}". Only http and https are allowed.` };
    }
    return { ok: false, reason: 'Unsupported scheme.' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'Credentials must not be embedded in surface URLs.' };
  }

  const hostname = parsed.hostname.toLowerCase();
  const hostnameNormalized = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1).toLowerCase() : hostname;
  if (BLOCKED_HOSTNAMES.has(hostnameNormalized)) {
    return { ok: false, reason: `Blocked hostname "${hostnameNormalized}".` };
  }
  const blockedBySuffix = BLOCKED_HOSTNAME_SUFFIXES.some(
    (suffix) => hostnameNormalized === suffix.slice(1) || hostnameNormalized.endsWith(suffix)
  );
  if (blockedBySuffix) {
    return { ok: false, reason: `Blocked hostname suffix "${hostnameNormalized}".` };
  }

  const ipVersion = isIP(hostnameNormalized);
  if (ipVersion === 4 && isBlockedIpv4(hostnameNormalized)) {
    return { ok: false, reason: `Blocked private or reserved IPv4 address "${hostnameNormalized}".` };
  }
  if (ipVersion === 6 && isBlockedIpv6(hostnameNormalized)) {
    return { ok: false, reason: `Blocked private or reserved IPv6 address "${hostnameNormalized}".` };
  }

  return { ok: true, url: parsed };
}

export function assertSafeSurfaceUrl(rawUrl: string, options: { allowHttp?: boolean } = {}): URL {
  const result = validateSurfaceUrl(rawUrl, options);
  if (!result.ok || result.url === undefined) {
    throw new SecurityError(result.reason ?? 'Surface URL rejected.');
  }
  return result.url;
}
