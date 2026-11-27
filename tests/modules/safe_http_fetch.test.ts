import { describe, expect, it } from 'vitest';
import { safeHttpFetch, RedirectLimitError, ResponseTooLargeError, UnsupportedContentTypeError, FetchTimeoutError } from '../../src/modules/tool_gateway/safe_http_fetch.js';
import type { DnsLookupResult } from '../../src/modules/tool_gateway/safe_http_fetch.js';
import { SecurityError } from '../../src/modules/security_guard/index.js';

function makeDnsResolver(ips: string[]): (hostname: string, opts?: { all?: boolean }) => Promise<DnsLookupResult[]> {
  return async (hostname: string): Promise<DnsLookupResult[]> => {
    return ips.map((ip, i) => ({ address: ip, family: i === 0 ? 4 : 6 }));
  };
}

function makeResponse(status: number, headers: Record<string, string>, body: string): Response {
  const response = new Response(body, {
    status,
    headers,
  });
  return response;
}

describe('safe_http_fetch', () => {
  const publicDns = makeDnsResolver(['93.184.216.34']);

  it('fetches public URL, extracts text, wraps in delimiters, returns citation', async () => {
    const httpTransport = async (): Promise<Response> => {
      return makeResponse(200, {
        'content-type': 'text/html; charset=utf-8',
      }, '<html><head><title>Test Page</title></head><body><script>alert(1)</script><p>Hello world</p></body></html>');
    };
    const result = await safeHttpFetch('https://example.com/page', {
      dnsResolver: publicDns,
      httpTransport,
    });
    expect(result.url).toBe('https://example.com/page');
    expect(result.title).toBe('Test Page');
    expect(result.text).toContain('<untrusted_content>');
    expect(result.text).toContain('Hello world');
    expect(result.text).not.toContain('alert(1)');
    expect(result.citation.title).toBe('Test Page');
    expect(result.citation.url).toBe('https://example.com/page');
  });

  it('blocks DNS rebinding: public hostname resolving to 127.0.0.1', async () => {
    const httpTransport = async (): Promise<Response> => {
      throw new Error('Transport should not be called for blocked DNS');
    };
    await expect(safeHttpFetch('https://malicious.example/', {
      dnsResolver: makeDnsResolver(['127.0.0.1']),
      httpTransport,
    })).rejects.toThrow(SecurityError);
  });

  it('blocks DNS rebinding: public hostname resolving to 10.0.0.5', async () => {
    const httpTransport = async (): Promise<Response> => {
      throw new Error('Transport should not be called for blocked DNS');
    };
    await expect(safeHttpFetch('https://malicious.example/', {
      dnsResolver: makeDnsResolver(['10.0.0.5']),
      httpTransport,
    })).rejects.toThrow(SecurityError);
  });

  it('blocks DNS rebinding: public hostname resolving to 169.254.169.254', async () => {
    const httpTransport = async (): Promise<Response> => {
      throw new Error('Transport should not be called for blocked DNS');
    };
    await expect(safeHttpFetch('https://malicious.example/', {
      dnsResolver: makeDnsResolver(['169.254.169.254']),
      httpTransport,
    })).rejects.toThrow(SecurityError);
  });

  it('blocks DNS rebinding: public hostname resolving to ::1', async () => {
    const httpTransport = async (): Promise<Response> => {
      throw new Error('Transport should not be called for blocked DNS');
    };
    await expect(safeHttpFetch('https://malicious.example/', {
      dnsResolver: makeDnsResolver(['::1']),
      httpTransport,
    })).rejects.toThrow(SecurityError);
  });

  it('follows safe redirect to another public URL', async () => {
    let callCount = 0;
    const httpTransport = async (url: string): Promise<Response> => {
      callCount++;
      if (callCount === 1) {
        return makeResponse(301, { 'location': 'https://example.org/redirected', 'content-type': 'text/html' }, '');
      }
      return makeResponse(200, { 'content-type': 'text/html; charset=utf-8' }, '<html><head><title>Redirected</title></head><body>OK</body></html>');
    };
    const result = await safeHttpFetch('https://example.com/start', {
      dnsResolver: publicDns,
      httpTransport,
    });
    expect(result.url).toBe('https://example.org/redirected');
    expect(result.title).toBe('Redirected');
  });

  it('blocks redirect to private IP', async () => {
    let callCount = 0;
    const httpTransport = async (): Promise<Response> => {
      callCount++;
      if (callCount === 1) {
        return makeResponse(302, { 'location': 'http://169.254.169.254/latest/meta-data/', 'content-type': 'text/html' }, '');
      }
      throw new Error('Should not reach private IP');
    };
    await expect(safeHttpFetch('https://safe.example/go', {
      dnsResolver: publicDns,
      httpTransport,
    })).rejects.toThrow(SecurityError);
  });

  it('blocks redirect loop (>3 hops)', async () => {
    let callCount = 0;
    const httpTransport = async (): Promise<Response> => {
      callCount++;
      return makeResponse(302, { 'location': `https://example.org/hop${callCount}`, 'content-type': 'text/html' }, '');
    };
    await expect(safeHttpFetch('https://example.com/start', {
      dnsResolver: publicDns,
      httpTransport,
      maxRedirects: 3,
    })).rejects.toThrow(RedirectLimitError);
  });

  it('rejects oversized responses', async () => {
    const httpTransport = async (): Promise<Response> => {
      return makeResponse(200, { 'content-type': 'text/plain' }, 'x'.repeat(2000));
    };
    await expect(safeHttpFetch('https://example.com/big', {
      dnsResolver: publicDns,
      httpTransport,
      maxBytes: 1000,
    })).rejects.toThrow(ResponseTooLargeError);
  });

  it('rejects binary content types', async () => {
    const httpTransport = async (): Promise<Response> => {
      return makeResponse(200, { 'content-type': 'application/octet-stream' }, 'binary data');
    };
    await expect(safeHttpFetch('https://example.com/binary', {
      dnsResolver: publicDns,
      httpTransport,
    })).rejects.toThrow(UnsupportedContentTypeError);
  });

  it('strips scripts and styles from HTML', async () => {
    const httpTransport = async (): Promise<Response> => {
      return makeResponse(200, { 'content-type': 'text/html' }, '<html><head><title>T</title><style>body{color:red}</style><script>alert(1)</script></head><body><p>Clean text</p></body></html>');
    };
    const result = await safeHttpFetch('https://example.com/', {
      dnsResolver: publicDns,
      httpTransport,
    });
    expect(result.text).toContain('Clean text');
    expect(result.text).not.toContain('alert(1)');
    expect(result.text).not.toContain('body{color:red}');
  });

  it('rejects non-http schemes', async () => {
    await expect(safeHttpFetch('file:///etc/passwd', {
      dnsResolver: publicDns,
      httpTransport: async () => { throw new Error('unreachable'); },
    })).rejects.toThrow(SecurityError);
  });
});