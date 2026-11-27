import { describe, expect, it } from 'vitest';
import { validateSurfaceUrl, assertSafeSurfaceUrl } from '../../src/modules/security_guard/index.js';
import { SecurityError } from '../../src/modules/security_guard/errors.js';

describe('security_guard SSRF bypass matrix', () => {
  const blockedUrls = [
    'http://127.0.0.1',
    'http://127.0.0.2:3000',
    'http://0x7f000001',
    'http://2130706433',
    'http://0.0.0.0',
    'http://10.1.2.3',
    'http://172.16.5.4',
    'http://192.168.0.1',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]',
    'http://[::ffff:127.0.0.1]',
    'http://[::ffff:7f00:1]',
    'http://[::ffff:169.254.169.254]',
    'http://localhost.',
    'http://example.onion',
    'file:///etc/passwd',
    'ftp://example.com',
  ];

  it('blocks all SSRF bypass vectors', () => {
    for (const url of blockedUrls) {
      const result = validateSurfaceUrl(url);
      expect(result.ok, `Expected URL to be BLOCKED: ${url}`).toBe(false);
    }
  });

  it('allows public https URLs', () => {
    const result = validateSurfaceUrl('https://example.com/docs');
    expect(result.ok).toBe(true);
  });

  it('throws SecurityError via assertSafeSurfaceUrl for blocked URLs', () => {
    expect(() => assertSafeSurfaceUrl('http://127.0.0.1')).toThrow(SecurityError);
  });

  it('rejects URLs with credentials even for public hosts', () => {
    const result = validateSurfaceUrl('http://user:pass@example.com/path');
    expect(result.ok).toBe(false);
  });

  it('rejects uppercase scheme file URLs', () => {
    const result = validateSurfaceUrl('FILE:///etc/passwd');
    expect(result.ok).toBe(false);
  });
});
