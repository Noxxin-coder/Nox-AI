import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { SecurityError } from '../security_guard/errors.js';
import { assertSafeSurfaceUrl, validateSurfaceUrl, defaultSanitizer } from '../security_guard/index.js';

export interface Citation {
  readonly url: string;
  readonly title: string;
  readonly retrievedAt: string;
  readonly excerpt: string;
}

export class RedirectLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RedirectLimitError';
  }
}

export class ResponseTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResponseTooLargeError';
  }
}

export class UnsupportedContentTypeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedContentTypeError';
  }
}

export class FetchTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FetchTimeoutError';
  }
}

export interface DnsLookupResult {
  readonly address: string;
  readonly family: number;
}

export interface DnsResolver {
  (hostname: string, options?: { all?: boolean }): Promise<DnsLookupResult[]>;
}

export interface HttpTransport {
  (url: string, init?: RequestInit): Promise<Response>;
}

export interface SafeHttpFetchOptions {
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly maxRedirects?: number;
  readonly dnsResolver?: DnsResolver;
  readonly httpTransport?: HttpTransport;
}

export interface SafeFetchResult {
  readonly url: string;
  readonly title: string;
  readonly text: string;
  readonly citation: Citation;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BYTES = 1_048_576;
const DEFAULT_MAX_REDIRECTS = 3;

function defaultDnsResolver(hostname: string, options?: { all?: boolean }): Promise<DnsLookupResult[]> {
  return lookup(hostname, { ...options, all: true }) as Promise<DnsLookupResult[]>;
}

function defaultHttpTransport(url: string, init?: RequestInit): Promise<Response> {
  return fetch(url, init);
}

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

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
  const isLoopback =
    groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1;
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

async function validateDnsResolution(hostname: string, resolver: DnsResolver): Promise<void> {
  const addresses = await resolver(hostname, { all: true });
  for (const addr of addresses) {
    if (isBlockedIp(addr.address)) {
      throw new SecurityError(
        `DNS resolution blocked: "${hostname}" resolved to blocked IP "${addr.address}".`
      );
    }
  }
}

function isAllowedContentType(contentType: string | null): boolean {
  if (!contentType) {
    return false;
  }
  const normalized = contentType.toLowerCase().split(';')[0]?.trim() ?? '';
  return (
    normalized.startsWith('text/') ||
    normalized === 'application/json' ||
    normalized === 'application/xml' ||
    normalized === 'application/xhtml+xml' ||
    normalized === 'application/ld+json'
  );
}

function extractTitle(html: string): string {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!match?.[1]) {
    return 'Untitled';
  }
  return match[1].replace(/<[^>]+>/g, '').trim();
}

function htmlToText(html: string): string {
  let text = html;
  text = text.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  text = text.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  text = text.replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '');
  text = text.replace(/<!--[\s\S]*?-->/g, '');
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<\/(p|div|h[1-6]|li|tr|blockquote)>/gi, '\n\n');
  text = text.replace(/<[^>]+>/g, '');
  text = text.replace(/&nbsp;/g, ' ');
  text = text.replace(/&amp;/g, '&');
  text = text.replace(/&lt;/g, '<');
  text = text.replace(/&gt;/g, '>');
  text = text.replace(/&quot;/g, '"');
  text = text.replace(/&#39;/g, "'");
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

function resolveRedirect(location: string, baseUrl: string): string {
  const resolved = new URL(location, baseUrl);
  return resolved.toString();
}

export async function safeHttpFetch(
  rawUrl: string,
  options: SafeHttpFetchOptions = {}
): Promise<SafeFetchResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const dnsResolver = options.dnsResolver ?? defaultDnsResolver;
  const httpTransport = options.httpTransport ?? defaultHttpTransport;

  let currentUrl = rawUrl;
  const visitedUrls: string[] = [];

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (visitedUrls.includes(currentUrl)) {
      throw new RedirectLimitError(`Redirect loop detected at "${currentUrl}".`);
    }
    visitedUrls.push(currentUrl);

    const validation = validateSurfaceUrl(currentUrl);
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

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const init: RequestInit = {
        signal: controller.signal,
        redirect: 'manual',
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5',
          'User-Agent': 'NOXXIN-AI/0.1 (SurfaceWebFetch)',
        },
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

      const contentType = response.headers.get('content-type');
      if (!isAllowedContentType(contentType)) {
        throw new UnsupportedContentTypeError(
          `Unsupported content type: "${contentType ?? 'unknown'}". Allowed: text/*, application/json, application/xml, application/xhtml+xml.`
        );
      }

      const reader = response.body?.getReader();
      if (!reader) {
        throw new Error('Response has no body.');
      }
      const chunks: string[] = [];
      let totalBytes = 0;
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            throw new ResponseTooLargeError(
              `Response exceeds maximum byte limit of ${maxBytes} bytes.`
            );
          }
          chunks.push(decoder.decode(value, { stream: true }));
        }
      }
      const rawText = chunks.join('');
      const title = extractTitle(rawText);
      const plainText = htmlToText(rawText);
      const wrapped = defaultSanitizer.wrap(plainText);

      return {
        url: url.toString(),
        title,
        text: wrapped,
        citation: {
          url: url.toString(),
          title,
          retrievedAt: new Date().toISOString(),
          excerpt: plainText.slice(0, 200),
        },
      };
    } catch (error) {
      if (error instanceof RedirectLimitError || error instanceof ResponseTooLargeError
        || error instanceof UnsupportedContentTypeError || error instanceof SecurityError) {
        throw error;
      }
      if (controller.signal.aborted) {
        throw new FetchTimeoutError(`Fetch timed out after ${timeoutMs}ms.`);
      }
      throw new Error(`Fetch failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      clearTimeout(timeout);
    }
  }

  throw new RedirectLimitError(`Maximum redirect limit (${maxRedirects}) exceeded.`);
}