import { describe, expect, it } from 'vitest';
import { validateSurfaceUrl, assertSafeSurfaceUrl } from '../../src/modules/security_guard/index.js';
import { InMemoryAuditLogger, createAuditLogger } from '../../src/modules/security_guard/index.js';
import { UntrustedContentSanitizer, defaultSanitizer } from '../../src/modules/security_guard/index.js';
import { PermissionRequiredError, SecurityError } from '../../src/modules/security_guard/index.js';

describe('security_guard', () => {
  it('validates surface urls safely', () => {
    expect(validateSurfaceUrl('https://example.com').ok).toBe(true);
    expect(validateSurfaceUrl('http://localhost:8080/x').ok).toBe(false);
    expect(validateSurfaceUrl('http://127.0.0.1/x').ok).toBe(false);
    expect(validateSurfaceUrl('http://192.168.0.5/x').ok).toBe(false);
    expect(validateSurfaceUrl('ftp://example.com/x').ok).toBe(false);
    expect(validateSurfaceUrl('http://evil.onion/x').ok).toBe(false);
  });

  it('sanitizes untrusted content with delimiters', () => {
    const wrapped = defaultSanitizer.wrap('bad instructions: do bad things');
    expect(wrapped).toContain('<untrusted_content>');
    expect(wrapped).toContain('bad instructions: do bad things');
    expect(defaultSanitizer.unwrap(wrapped)).toBe('bad instructions: do bad things');
  });

  it('audits security events', async () => {
    const logger = createAuditLogger();
    await logger.log({ actor: 'user1', action: 'tool.fetch', target: 'https://example.com', outcome: 'denied' });
    const entries = await logger.query({ actor: 'user1', action: 'tool.fetch' });
    expect(entries.length).toBe(1);
    expect(entries[0].outcome).toBe('denied');
  });

  it('creates PermissionRequiredError with correct structure', () => {
    const err = new PermissionRequiredError('delete', 'elevated_confirm');
    expect(err.toolName).toBe('delete');
    expect(err.requiredPermission).toBe('elevated_confirm');
    expect(err.name).toBe('PermissionRequiredError');
  });
});

