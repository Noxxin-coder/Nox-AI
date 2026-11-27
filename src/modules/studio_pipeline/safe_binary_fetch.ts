import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { SecurityError } from '../security_guard/errors.js';
import { validateSurfaceUrl } from '../security_guard/url_validator.js';

export interface BinaryDnsLookupResult {
  readonly address: string;
  readonly family: number;
}

export interface BinaryDnsResolver {
  (hostname: string, options?: { all?: boolean }): Promise<BinaryDnsLookupResult[]>;
}

export interface BinaryHttpTransport {
  (url: string, init?: RequestInit): Promise<Response>;
}

export interface SafeBinaryFetchOptions {
  readonly maxBytes?: number;
  readonly maxRedirects?: number;
  readonly dnsResolver?: BinaryDnsResolver;
  readonly httpTransport?: BinaryHttpTransport;
  readonly signal?: AbortSignal;
  readonly userAgent?: string;
}

export interface SafeBinaryFetchResult {
  readonly url: string;
  readonly contentType: string;
  readonly data: Uint8Array;
}

export class BinaryFetchTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BinaryFetchTooLargeError';
  }
}

export class BinaryRedirectLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BinaryRedirectLimitError';
  }
}

export class BinaryFetchAbortedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BinaryFetchAbortedError';
  }
}

const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 3;
const DEFAULT_USER_AGENT = 'NOXXIN-AI/0.1 (StudioBinaryFetch)';
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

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
  if (first === 0) return true;
  if (first === 10) return true;
  if (first === 127) return true;
  if (first === 169 && second === 254) return true;
  if (first === 172 && second >= 16 && second <= 31) return true;
  if (first === 192 && second === 168) return true;
  if (first >= 224) return true;
  if (first === 100 && second >= 64 && second <= 127) return true;
  return false;
}

function isBlockedIpv6(hostname: string): boolean {
  const groups = expandIpv6(hostname);
  if (groups === null) {
    return false;
  }
  const allZero = groups.every((group) => group === 0);
  if (allZero) {
    return true;
  }
  const isLoopback = groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1;
  if (isLoopback) {
    return true;
  }
  const first = groups[0] ?? 0;
  const linkLocal = first >= 0xfe80 && first <= 0xfebf;
  if (linkLocal) {
    return true;
  }
  const uniqueLocal = (first >> 6) === 0x3f && first >= 0xfc00 && first <= 0xfdff;
  if (uniqueLocal) {
    return true;
  }
  const multicast = first >= 0xff00 && first <= 0xffff;
  if (multicast) {
    return true;
  }
  const mappedIpv4 = embeddedIpv4FromMapped(hostname);
  if (mappedIpv4 !== null && isBlockedIpv4(mappedIpv4)) {
    return true;
  }
  return false;
}

function isBlockedIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) {
    return isBlockedIpv4(ip);
  }
  if (version === 6) {
    return isBlockedIpv6(ip);
  }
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

async function validateDnsResolution(hostname: string, resolver: BinaryDnsResolver): Promise<void> {
  const addresses = await resolver(hostname, { all: true });
  for (const addr of addresses) {
    if (isBlockedIp(addr.address)) {
      throw new SecurityError(
        `DNS resolution blocked: "${hostname}" resolved to blocked IP "${addr.address}".`
      );
    }
  }
}

function defaultDnsResolver(hostname: string, options?: { all?: boolean }): Promise<BinaryDnsLookupResult[]> {
  return lookup(hostname, { ...options, all: true }) as Promise<BinaryDnsLookupResult[]>;
}

function defaultHttpTransport(url: string, init?: RequestInit): Promise<Response> {
  return fetch(url, init);
}

function resolveRedirect(location: string, baseUrl: string): string {
  const resolved = new URL(location, baseUrl);
  return resolved.toString();
}

export async function safeBinaryFetch(
  rawUrl: string,
  options: SafeBinaryFetchOptions = {}
): Promise<SafeBinaryFetchResult> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const dnsResolver = options.dnsResolver ?? defaultDnsResolver;
  const httpTransport = options.httpTransport ?? defaultHttpTransport;
  const signal = options.signal;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;

  let currentUrl = rawUrl;
  const visitedUrls: string[] = [];

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (visitedUrls.includes(currentUrl)) {
      throw new BinaryRedirectLimitError(`Redirect loop detected at "${currentUrl}".`);
    }
    visitedUrls.push(currentUrl);

    const validation = validateSurfaceUrl(currentUrl, { allowHttp: false });
    if (!validation.ok || !validation.url) {
      throw new SecurityError(`URL rejected: ${validation.reason ?? 'invalid URL'}.`);
    }
    const url = validation.url;

    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const ipVersion = isIP(hostname);
    if (ipVersion !== 0) {
      if (isBlockedIp(hostname)) {
        throw new SecurityError(`URL rejected: blocked IP "${hostname}".`);
      }
    } else {
      await validateDnsResolution(hostname, dnsResolver);
    }

    if (signal?.aborted) {
      throw new BinaryFetchAbortedError('Binary fetch aborted.');
    }

    const init: RequestInit = {
      redirect: 'manual',
      headers: {
        'User-Agent': userAgent,
      },
      signal,
    };

    const response = await httpTransport(url.toString(), init);
    const status = response.status;

    if (REDIRECT_CODES.has(status)) {
      const location = response.headers.get('location');
      if (!location) {
        throw new SecurityError(`Redirect response ${status} has no Location header.`);
      }
      currentUrl = resolveRedirect(location, url.toString());
      continue;
    }

    if (!response.ok) {
      throw new Error(`HTTP ${status} ${response.statusText}`);
    }

    const contentType = response.headers.get('content-type') ?? 'application/octet-stream';
    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('Response has no body.');
    }

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
      if (signal?.aborted) {
        throw new BinaryFetchAbortedError('Binary fetch aborted.');
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          throw new BinaryFetchTooLargeError(`Response exceeds maximum byte limit of ${maxBytes} bytes.`);
        }
        chunks.push(new Uint8Array(value));
      }
    }

    const totalLen = chunks.reduce((sum, c) => sum + c.byteLength, 0);
    const data = new Uint8Array(totalLen);
    let offset = 0;
    for (const chunk of chunks) {
      data.set(chunk, offset);
      offset += chunk.byteLength;
    }

    return { url: url.toString(), contentType, data };
  }

  throw new BinaryRedirectLimitError(`Maximum redirect limit (${maxRedirects}) exceeded.`);
}
