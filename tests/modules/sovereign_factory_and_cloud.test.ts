import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CoreRouter,
  NOXXIN_SYSTEM_IDENTITY,
  PrivacyPolicyViolationError,
  SovereignCloudAdapter,
  TransientProviderError,
  applyNoxxinIdentity,
  validateSovereignCloudUrl,
} from '../../src/modules/core_router/index.js';
import { isLocalAdapter } from '../../src/modules/core_router/router.js';
import {
  DatasetConsentError,
  InMemoryEvalRunStore,
  TrainingDatasetExporter,
  scrubTrainingText,
} from '../../src/modules/labs_evolution/index.js';
import { ConversationBranchStore } from '../../src/modules/conversations/index.js';
import { NoxServer } from '../../src/server.js';

const ROOT = resolve(__dirname, '..', '..');
const noxServers: NoxServer[] = [];
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (noxServers.length > 0) {
    await noxServers.pop()!.stop();
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('NOXXIN-Core Identity System Prompt', () => {
  it('defines clear sovereign identity without external vendor branding', () => {
    expect(NOXXIN_SYSTEM_IDENTITY).toContain('NOXXIN-Core');
    expect(NOXXIN_SYSTEM_IDENTITY.toLowerCase()).not.toContain('openai');
    expect(NOXXIN_SYSTEM_IDENTITY.toLowerCase()).not.toContain('anthropic');
  });

  it('prepends NOXXIN identity when missing and merges with caller system prompt cleanly', () => {
    const input = [{ role: 'user' as const, content: 'Hello' }];
    const withIdentity = applyNoxxinIdentity(input);
    expect(input).toHaveLength(1);
    expect(withIdentity).toHaveLength(2);
    expect(withIdentity[0].role).toBe('system');
    expect(withIdentity[0].content).toContain('NOXXIN-Core');

    const withCustomSystem = applyNoxxinIdentity([
      { role: 'system', content: 'Respond strictly in JSON.' },
      { role: 'user', content: 'Hi' },
    ]);
    expect(withCustomSystem).toHaveLength(2);
    expect(withCustomSystem[0].content).toContain('NOXXIN-Core');
    expect(withCustomSystem[0].content).toContain('Respond strictly in JSON.');
  });

  it('does not duplicate NOXXIN identity if already present', () => {
    const first = applyNoxxinIdentity([{ role: 'user', content: 'Ping' }]);
    const second = applyNoxxinIdentity(first);
    expect(second[0].content.match(/NOXXIN-Core/g)?.length).toBe(1);
  });
});

describe('Model Factory DatasetExporter & PII/Secret Scrubbing', () => {
  it('rejects export with DatasetConsentError (400 CONSENT_REQUIRED) when consent is not true', () => {
    const exporter = new TrainingDatasetExporter();
    expect(() => exporter.exportChatMlDataset({ userId: 'alice', consentConfirmed: false })).toThrow(DatasetConsentError);
    try {
      exporter.exportChatMlDataset({ userId: 'alice', consentConfirmed: false });
    } catch (err) {
      expect(err).toBeInstanceOf(DatasetConsentError);
      expect((err as DatasetConsentError).code).toBe('CONSENT_REQUIRED');
      expect((err as DatasetConsentError).httpStatus).toBe(400);
    }
  });

  it('deterministically scrubs private keys, Bearer tokens, sk-/AIza keys, and emails', () => {
    const sample = [
      'Authorization: Bearer myTopSecretJwtToken_123456',
      'OPENAI_API_KEY=sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz',
      'GEMINI=AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz1234',
      'Contact alice.developer@example.org for info',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
    ].join('\n');

    const scrubbed = scrubTrainingText(sample);
    expect(scrubbed.redactedCount).toBe(5);
    expect(scrubbed.text).not.toContain('myTopSecretJwtToken');
    expect(scrubbed.text).not.toContain('sk-proj-AbCdEfGh');
    expect(scrubbed.text).not.toContain('AIzaSyAbCdEfGh');
    expect(scrubbed.text).not.toContain('alice.developer@example.org');
    expect(scrubbed.text).not.toContain('MIIEowIBAAKCAQEA');
    expect(scrubbed.text).toContain('[REDACTED_TOKEN]');
    expect(scrubbed.text).toContain('[REDACTED_API_KEY]');
    expect(scrubbed.text).toContain('[REDACTED_EMAIL]');
    expect(scrubbed.text).toContain('[REDACTED_PRIVATE_KEY]');
  });

  it('strictly scopes exported ChatML JSONL to caller userId and includes passing evals', () => {
    const store = new ConversationBranchStore();
    store.open();

    const aliceConv = store.createConversation('alice', { title: 'Alice thread' });
    store.appendMessage('alice', aliceConv.id, { role: 'user', content: 'My token is Bearer alice_secret_token_999' });
    store.appendMessage('alice', aliceConv.id, { role: 'assistant', content: 'Email me at bob@secret.io never' });

    const bobConv = store.createConversation('bob', { title: 'Bob private' });
    store.appendMessage('bob', bobConv.id, { role: 'user', content: 'Bob top secret confidential prompt' });
    store.appendMessage('bob', bobConv.id, { role: 'assistant', content: 'Bob confidential answer' });

    const evalStore = new InMemoryEvalRunStore();
    evalStore.save({
      id: 'eval-1',
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      dryRun: true,
      providerId: 'noxxin-native',
      passThreshold: 0.8,
      totalCases: 2,
      passedCases: 1,
      failedCases: 1,
      passRate: 0.5,
      passed: false,
      perSkill: [],
      caseResults: [
        { skillId: 'coding', caseIndex: 0, prompt: 'Pass prompt', expectedBehavior: 'ok', passed: true, reason: 'ok', guardrailStatus: 'coherent', responsePreview: 'Pass response', latencyMs: 10 },
        { skillId: 'coding', caseIndex: 1, prompt: 'Failed prompt', expectedBehavior: 'ok', passed: false, reason: 'bad', guardrailStatus: 'flagged', responsePreview: 'Failed response', latencyMs: 10 },
      ],
    });

    const exporter = new TrainingDatasetExporter({ conversationStore: store, evalStore });
    const res = exporter.exportChatMlDataset({ userId: 'alice', consentConfirmed: true });

    expect(res.format).toBe('chatml-jsonl');
    expect(res.recordCount).toBe(2);
    expect(res.redactedCount).toBe(2);
    expect(res.jsonl).not.toContain('Bob top secret');
    expect(res.jsonl).not.toContain('Failed prompt');
    expect(res.jsonl).toContain('Pass prompt');
    expect(res.jsonl).toContain('[REDACTED_TOKEN]');
    expect(res.jsonl).toContain('[REDACTED_EMAIL]');

    for (const line of res.jsonl.split('\n')) {
      const parsed = JSON.parse(line) as { messages: Array<{ role: string; content: string }> };
      expect(parsed.messages[0].role).toBe('system');
      expect(parsed.messages[1].role).toBe('user');
      expect(parsed.messages[2].role).toBe('assistant');
    }
    store.close();
  });
});

describe('Training Kit Artifacts & Self-Hosted vLLM Compose', () => {
  it('provides starter seed_noxxin_identity.jsonl with >= 25 valid ChatML entries and zero secrets', () => {
    const seedPath = join(ROOT, 'training', 'seed_noxxin_identity.jsonl');
    expect(existsSync(seedPath)).toBe(true);
    const raw = readFileSync(seedPath, 'utf8');
    const lines = raw.trim().split(/\r?\n/);
    expect(lines.length).toBeGreaterThanOrEqual(25);
    expect(raw).not.toMatch(/sk-[A-Za-z0-9]{16,}/);
    expect(raw).not.toMatch(/AIza[0-9A-Za-z_-]{20,}/);
    for (const line of lines) {
      const obj = JSON.parse(line) as { messages: Array<{ role: string; content: string }> };
      expect(obj.messages.length).toBeGreaterThanOrEqual(3);
      expect(obj.messages[0].role).toBe('system');
    }
  });

  it('includes complete Python QLoRA/GRPO, From-Scratch, Eval Gate, Compose, and README files', () => {
    for (const rel of [
      'training/train_noxxin_core.py',
      'training/train_noxxin_zero_from_scratch.py',
      'training/evaluate_noxxin_core.py',
      'training/docker-compose.vllm.yml',
      'training/README.md',
    ]) {
      expect(existsSync(join(ROOT, rel))).toBe(true);
    }
    const compose = readFileSync(join(ROOT, 'training', 'docker-compose.vllm.yml'), 'utf8');
    expect(compose).toContain('127.0.0.1:8000:8000');
    expect(compose).toContain('VLLM_API_KEY');
    expect(compose).toContain('no-new-privileges:true');
    expect(compose).not.toMatch(/sk-[A-Za-z0-9]{16,}/);
  });
});

describe('Self-Hosted Sovereign Cloud Adapter (noxxin-cloud)', () => {
  it('validates URLs strictly, redacts secrets on getStatus(), and completes/streams with NOXXIN identity', async () => {
    expect(() => validateSovereignCloudUrl('not-a-url')).toThrow();
    expect(() => validateSovereignCloudUrl('file:///etc/passwd')).toThrow(/Unsupported scheme/i);
    expect(() => validateSovereignCloudUrl('https://user:pass@gpu.local:8000')).toThrow(/credentials/i);
    expect(validateSovereignCloudUrl('https://gpu.internal.example:8443').host).toBe('gpu.internal.example:8443');

    const unconfigured = new SovereignCloudAdapter({ baseUrl: '' });
    expect(unconfigured.configured).toBe(false);
    expect(unconfigured.getStatus()).toEqual({ configured: false, model: 'noxxin-core-cloud', endpointHost: null });

    let capturedAuth = '';
    const mockFetch: typeof fetch = async (_url, init) => {
      capturedAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
      const body = JSON.parse(String(init?.body));
      expect(body.messages[0].content).toContain('NOXXIN-Core');
      return new Response(JSON.stringify({ choices: [{ message: { content: 'vLLM response' } }] }), { status: 200 });
    };

    const adapter = new SovereignCloudAdapter({
      baseUrl: 'https://my-gpu.example.com',
      apiKey: 'secret-vllm-token-xyz',
      model: 'noxxin-core-cloud',
      fetchImpl: mockFetch,
    });
    expect(adapter.getStatus()).toEqual({ configured: true, model: 'noxxin-core-cloud', endpointHost: 'my-gpu.example.com' });
    expect(JSON.stringify(adapter.getStatus())).not.toContain('secret-vllm-token-xyz');

    const res = await adapter.complete({ messages: [{ role: 'user', content: 'hi' }], capability: 'chat' });
    expect(capturedAuth).toBe('Bearer secret-vllm-token-xyz');
    expect(res.providerId).toBe('noxxin-cloud');
    expect(res.content).toBe('vLLM response');

    const failing = new SovereignCloudAdapter({
      baseUrl: 'https://my-gpu.example.com',
      fetchImpl: async () => new Response('overloaded', { status: 503 }),
    });
    await expect(failing.complete({ messages: [{ role: 'user', content: 'hi' }], capability: 'chat' })).rejects.toThrow(TransientProviderError);
  });

  it('is strictly treated as NON-local by CoreRouter and hard-blocked in privacyMode "local" with 0 fetch calls', async () => {
    const fetchCalls: string[] = [];
    const cloud = new SovereignCloudAdapter({
      baseUrl: 'https://my-vllm.example.com',
      apiKey: 'test-key',
      fetchImpl: async (url) => {
        fetchCalls.push(String(url));
        return new Response(JSON.stringify({ choices: [{ message: { content: 'from cloud' } }] }), { status: 200 });
      },
    });
    const reg = cloud.toRegistration();
    expect(isLocalAdapter(reg)).toBe(false);

    const router = new CoreRouter({
      adapters: [{ adapter: cloud, registration: reg }],
    });

    await expect(
      router.complete({ messages: [{ role: 'user', content: 'secret' }], capability: 'chat', privacyMode: 'local' }),
    ).rejects.toThrow(PrivacyPolicyViolationError);
    expect(fetchCalls).toHaveLength(0);

    const allowed = await router.complete({
      messages: [{ role: 'user', content: 'cloud ok' }],
      capability: 'chat',
      privacyMode: 'hybrid',
    });
    expect(allowed.providerId).toBe('noxxin-cloud');
    expect(fetchCalls).toHaveLength(1);
  });
});

describe('HTTP Sovereign & Model Factory Endpoints (NoxServer)', () => {
  it('serves /api/v1/sovereign/{status,onboarding,catalog,models} with zero API keys', async () => {
    const dir = makeTempDir('nox-srv-sov-');
    const srv = new NoxServer({ port: 0, host: '127.0.0.1', dataDirectory: dir });
    noxServers.push(srv);
    const info = await srv.start();
    const authHeaders = { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' };

    const statusRes = await fetch(`http://127.0.0.1:${info.port}/api/v1/sovereign/status`, { headers: authHeaders });
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      engine: { running: boolean };
      cloud: { configured: boolean; model: string; endpointHost: string | null };
      binaries: Record<string, unknown>;
      embeddings: { id: string; configured: boolean };
    };
    expect(statusJson.engine.running).toBe(false);
    expect(statusJson.cloud.endpointHost).toBeNull();
    expect(statusJson.binaries).toHaveProperty('llama-server');
    expect(statusJson.embeddings.id).toBe('noxxin-embeddings');

    const obRes = await fetch(`http://127.0.0.1:${info.port}/api/v1/sovereign/onboarding`, { headers: authHeaders });
    expect(obRes.status).toBe(200);
    const obJson = (await obRes.json()) as { needsSetup: boolean; recommendedCatalogId: string };
    expect(obJson.needsSetup).toBe(true);
    expect(obJson.recommendedCatalogId).toMatch(/^noxxin-/);

    const catRes = await fetch(`http://127.0.0.1:${info.port}/api/v1/sovereign/catalog`, { headers: authHeaders });
    expect(catRes.status).toBe(200);
    const catJson = (await catRes.json()) as { models: unknown[]; recommendationId: string };
    expect(catJson.models.length).toBeGreaterThanOrEqual(5);

    const ggufFile = join(dir, 'custom-user-model.gguf');
    writeFileSync(ggufFile, Buffer.concat([Buffer.from('GGUF', 'ascii'), Buffer.from([3, 0, 0, 0, 1])]));
    const impRes = await fetch(`http://127.0.0.1:${info.port}/api/v1/sovereign/models/import`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ path: ggufFile, name: 'My Custom Core' }),
    });
    expect(impRes.status).toBe(201);
    const impJson = (await impRes.json()) as { model: { id: string; sha256: string } };
    expect(impJson.model.sha256).toBe(createHash('sha256').update(readFileSync(ggufFile)).digest('hex'));

    const delRes = await fetch(`http://127.0.0.1:${info.port}/api/v1/sovereign/models/${encodeURIComponent(impJson.model.id)}`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    expect(delRes.status).toBe(200);

    const badBinRes = await fetch(`http://127.0.0.1:${info.port}/api/v1/sovereign/binaries/download`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ kind: 'unknown-bin' }),
    });
    expect(badBinRes.status).toBe(400);
  });

  it('POST /api/v1/labs/dataset/export requires consent (400 CONSENT_REQUIRED) and exports user-scoped scrubbed JSONL', async () => {
    const dir = makeTempDir('nox-srv-labexp-');
    const prevAuth = process.env.NOX_AUTH_MODE;
    const prevTokens = process.env.NOX_API_TOKENS;
    process.env.NOX_AUTH_MODE = 'token';
    process.env.NOX_API_TOKENS = 'tokA:userA,tokB:userB';

    try {
      const srv = new NoxServer({ port: 0, host: '127.0.0.1', dataDirectory: dir });
      noxServers.push(srv);
      const info = await srv.start();
      const platform = await srv.ensurePlatform();
      const cA = platform.conversationStore.createConversation('userA', { title: 'A' });
      platform.conversationStore.appendMessage('userA', cA.id, { role: 'user', content: 'A secret sk-proj-0123456789abcdef' });
      platform.conversationStore.appendMessage('userA', cA.id, { role: 'assistant', content: 'Ack A' });

      const cB = platform.conversationStore.createConversation('userB', { title: 'B' });
      platform.conversationStore.appendMessage('userB', cB.id, { role: 'user', content: 'B private string never see in A' });
      platform.conversationStore.appendMessage('userB', cB.id, { role: 'assistant', content: 'Ack B' });

      const noConsentRes = await fetch(`http://127.0.0.1:${info.port}/api/v1/labs/dataset/export`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tokA', 'Content-Type': 'application/json' },
        body: JSON.stringify({ consentConfirmed: false }),
      });
      expect(noConsentRes.status).toBe(400);
      const noConsentJson = (await noConsentRes.json()) as { error?: { code?: string } };
      expect(noConsentJson.error?.code).toBe('CONSENT_REQUIRED');

      const okRes = await fetch(`http://127.0.0.1:${info.port}/api/v1/labs/dataset/export`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tokA', 'Content-Type': 'application/json' },
        body: JSON.stringify({ consentConfirmed: true }),
      });
      expect(okRes.status).toBe(200);
      const okJson = (await okRes.json()) as { format: string; recordCount: number; redactedCount: number; jsonl: string };
      expect(okJson.format).toBe('chatml-jsonl');
      expect(okJson.recordCount).toBe(1);
      expect(okJson.redactedCount).toBe(1);
      expect(okJson.jsonl).not.toContain('sk-proj-0123456789abcdef');
      expect(okJson.jsonl).not.toContain('B private string');
      expect(okJson.jsonl).toContain('[REDACTED_API_KEY]');
    } finally {
      if (prevAuth === undefined) delete process.env.NOX_AUTH_MODE;
      else process.env.NOX_AUTH_MODE = prevAuth;
      if (prevTokens === undefined) delete process.env.NOX_API_TOKENS;
      else process.env.NOX_API_TOKENS = prevTokens;
    }
  });

  it.each([
    ['Bearer abcdefgh12345678', '[REDACTED_TOKEN]', 1],
    ['sk-1234567890abcdef', '[REDACTED_API_KEY]', 1],
    ['sk-proj-1234567890abcdef', '[REDACTED_API_KEY]', 1],
    ['sk-ant-1234567890abcdef', '[REDACTED_API_KEY]', 1],
    ['AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz', '[REDACTED_API_KEY]', 1],
    ['dev-user@company.io', '[REDACTED_EMAIL]', 1],
    ['-----BEGIN EC PRIVATE KEY-----\nAAAA\n-----END EC PRIVATE KEY-----', '[REDACTED_PRIVATE_KEY]', 1],
    ['const x = a + b;', 'const x = a + b;', 0],
  ])('scrubTrainingText handles rule "%s"', (input, expectedSub, expectedCount) => {
    const out = scrubTrainingText(input);
    expect(out.redactedCount).toBe(expectedCount);
    expect(out.text).toContain(expectedSub);
  });

  it('bounds exported records via maxRecords and supports eval-only or conv-only toggles', () => {
    const store = new ConversationBranchStore();
    store.open();
    const conv = store.createConversation('alice', { title: 'Multi' });
    for (let i = 0; i < 5; i++) {
      store.appendMessage('alice', conv.id, { role: 'user', content: `Prompt ${i}` });
      store.appendMessage('alice', conv.id, { role: 'assistant', content: `Answer ${i}` });
    }
    const exporter = new TrainingDatasetExporter({ conversationStore: store });
    const bounded = exporter.exportChatMlDataset({ userId: 'alice', consentConfirmed: true, maxRecords: 2 });
    expect(bounded.recordCount).toBe(2);

    const noConv = exporter.exportChatMlDataset({
      userId: 'alice',
      consentConfirmed: true,
      includeConversations: false,
      includeEvalCases: false,
    });
    expect(noConv.recordCount).toBe(0);
    expect(noConv.jsonl).toBe('');
    store.close();
  });

  it('SovereignCloudAdapter streams SSE chunks cleanly across split boundaries', async () => {
    const adapter = new SovereignCloudAdapter({
      baseUrl: 'https://vllm.local:8000',
      model: 'noxxin-cloud-test',
      fetchImpl: async () => {
        const stream = new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Nox"}}]}\n'));
            c.enqueue(new TextEncoder().encode('\ndata: {"choices":[{"delta":{"content":"xin"}}]}\n\ndata: [DONE]\n\n'));
            c.close();
          },
        });
        return new Response(stream, { status: 200 });
      },
    });
    const tokens: string[] = [];
    const res = await adapter.stream({ messages: [{ role: 'user', content: 'hi' }], capability: 'chat' }, (t) => tokens.push(t));
    expect(tokens.join('')).toBe('Noxxin');
    expect(res.content).toBe('Noxxin');
    expect(res.model).toBe('noxxin-cloud-test');
  });

  it.each([
    'ftp://files.example.com',
    'file:///C:/models',
    'javascript:alert(1)',
    'http://admin:password@gpu.internal',
    'not a url',
  ])('validateSovereignCloudUrl rejects unsafe URL "%s"', (badUrl) => {
    expect(() => validateSovereignCloudUrl(badUrl)).toThrow();
  });

  it('HTTP /api/v1/sovereign/models/start returns 404 on unknown model and /stop succeeds idempotently', async () => {
    const dir = makeTempDir('nox-srv-stop-');
    const srv = new NoxServer({ port: 0, host: '127.0.0.1', dataDirectory: dir });
    noxServers.push(srv);
    const info = await srv.start();
    const headers = { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' };

    const startMiss = await fetch(`http://127.0.0.1:${info.port}/api/v1/sovereign/models/start`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ modelId: 'does-not-exist' }),
    });
    expect(startMiss.status).toBe(404);

    const stopOk = await fetch(`http://127.0.0.1:${info.port}/api/v1/sovereign/models/stop`, {
      method: 'POST',
      headers,
      body: '{}',
    });
    expect(stopOk.status).toBe(200);
  });
});
