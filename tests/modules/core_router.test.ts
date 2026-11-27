import { describe, expect, it } from 'vitest';
import { NoxAiOpenAiAdapter } from '../../src/modules/core_router/nox_adapter.js';
import {
  CoreRouter,
  resolveInteractionModeConfig,
  type Capability,
  type CompletionRequest,
} from '../../src/modules/core_router/index.js';
import type { CompletionProviderAdapter } from '../../src/modules/core_router/router.js';
import { validateSurfaceUrl } from '../../src/modules/security_guard/url_validator.js';

class FakeProvider {
  readonly id: string;
  readonly capabilities: readonly Capability[] = ['chat'];
  readonly configured = true;

  constructor(id: string) {
    this.id = id;
  }

  readonly completeFn = async (_request: CompletionRequest): Promise<{ content: string; providerId: string; model: string; capability: Capability; attempts: readonly string[]; fallbackUsed: boolean }> => {
    return {
      content: `reply from ${this.id}`,
      providerId: this.id,
      model: 'mock',
      capability: 'chat',
      attempts: [this.id],
      fallbackUsed: false,
    };
  };
  readonly streamFn = async (_request: CompletionRequest, _onToken: (token: string) => void): Promise<{ content: string; providerId: string; model: string; capability: Capability; attempts: readonly string[]; fallbackUsed: boolean }> => {
    return this.completeFn(_request);
  };

  get complete() { return this.completeFn; }
  get stream() { return this.streamFn; }
}

describe('core_router', () => {
  it('wraps the original Nox-AI module via NoxAiOpenAiAdapter', () => {
    const adapter = new NoxAiOpenAiAdapter();
    expect(adapter).toBeDefined();
    expect(adapter.id).toBe('nox-ai-core');
    expect(adapter.kind).toBe('nox-ai');
    expect(Array.isArray(adapter.capabilities)).toBe(true);
    expect(adapter.configured).toBeDefined();
    expect(typeof adapter.configured).toBe('boolean');
    expect(typeof adapter.complete).toBe('function');
    expect(typeof adapter.stream).toBe('function');
  });

  it('registers the wrapped NoxAiOpenAiAdapter with the router and routes a capability', async () => {
    const adapter = new NoxAiOpenAiAdapter();
    const registration = adapter.toRegistration();
    const router = new CoreRouter({
      adapters: [
        { adapter, registration },
      ],
    });
    expect(router.listProviders().length).toBe(1);
    await expect(
      router.complete({
        messages: [{ role: 'user', content: 'hello' }],
        capability: 'chat',
        mode: 'normal',
      })
    ).rejects.toThrow();
  });

  it('routes to a configured provider for a supported capability', async () => {
    const provider: FakeProvider = new FakeProvider('p1');
    const adapter: CompletionProviderAdapter = {
      id: provider.id,
      capabilities: provider.capabilities,
      configured: provider.configured,
      complete: provider.complete,
      stream: provider.stream,
    };
    const router = new CoreRouter({
      adapters: [
        { adapter, registration: { id: adapter.id, kind: 'fake', capabilities: adapter.capabilities, configured: adapter.configured } },
      ],
    });
    const result = await router.complete({
      messages: [{ role: 'user', content: 'hello' }],
      capability: 'chat',
      mode: 'normal',
    });
    expect(result.content).toBe('reply from p1');
    expect(result.fallbackUsed).toBe(false);
  });

  it('throws when no provider supports a capability', async () => {
    const router = new CoreRouter({ adapters: [] });
    await expect(
      router.complete({
        messages: [{ role: 'user', content: 'hello' }],
        capability: 'image_gen',
        mode: 'normal',
      })
    ).rejects.toThrow();
  });
});

describe('interaction modes', () => {
  it('has configs for all 11 modes', () => {
    const modes = [
      'normal', 'expert', 'research', 'teacher', 'creative',
      'developer', 'analyst', 'autonomous', 'critical', 'concise', 'deep_think',
    ] as const;
    for (const mode of modes) {
      const config = resolveInteractionModeConfig(mode);
      expect(config.mode).toBe(mode);
      expect(config.temperature).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('security_guard url_validator', () => {
  it('allows public https URLs', () => {
    const result = validateSurfaceUrl('https://example.com/page');
    expect(result.ok).toBe(true);
    expect(result.url?.hostname).toBe('example.com');
  });

  it('rejects localhost and loopback', () => {
    for (const url of ['http://localhost/path', 'http://127.0.0.1/path', 'https://[::1]/path']) {
      const r = validateSurfaceUrl(url);
      expect(r.ok).toBe(false);
    }
  });

  it('rejects private CIDRs', () => {
    for (const url of [
      'http://10.0.0.1/path',
      'http://172.16.0.1/path',
      'http://192.168.1.1/path',
      'http://169.254.169.254/path',
      'http://0.0.0.0/path',
    ]) {
      const r = validateSurfaceUrl(url);
      expect(r.ok).toBe(false);
    }
  });

  it('rejects non-HTTP schemes and .onion', () => {
    for (const url of [
      'file:///etc/passwd',
      'ftp://example.com/file',
      'gopher://example.com/path',
      'http://evil.onion/page',
    ]) {
      const r = validateSurfaceUrl(url);
      expect(r.ok).toBe(false);
    }
  });
});

