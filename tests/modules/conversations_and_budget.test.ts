import { describe, expect, it, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteDriver } from '../../src/modules/memory_system/sqlite_driver.js';
import {
  ConversationBranchStore,
  allocateContextBudget,
  estimateTokens,
  extractArtifacts,
} from '../../src/modules/conversations/index.js';
import { startNoxServer } from '../../src/server.js';

const tempDirs: string[] = [];
const mockServers: Server[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nox-m5-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (mockServers.length > 0) {
    const srv = mockServers.pop();
    if (srv?.listening) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
});

describe('ConversationBranchStore (SQLite + branching)', () => {
  it('persists conversations and messages across close/reopen', () => {
    const dir = makeTempDir();
    const dbPath = join(dir, 'noxxin.db');
    const driver1 = new SqliteDriver({ mode: 'file', dbPath });
    driver1.open();
    const store1 = new ConversationBranchStore({ driver: driver1 });
    store1.open();

    const conv = store1.createConversation('alice', { title: 'Test Thread', privacyMode: 'local' });
    const m1 = store1.appendMessage('alice', conv.id, { role: 'user', content: 'Build a badge' })!;
    store1.appendMessage('alice', conv.id, {
      role: 'assistant',
      content: 'Here:\n```html\n<div>Badge</div>\n```',
      parentMessageId: m1.id,
      providerId: 'nox-ai-core',
      modelId: 'llama3.1',
      tokensIn: 5,
      tokensOut: 10,
    });
    store1.close();
    driver1.close();

    const driver2 = new SqliteDriver({ mode: 'file', dbPath });
    driver2.open();
    const store2 = new ConversationBranchStore({ driver: driver2 });
    store2.open();
    const loaded = store2.getConversation('alice', conv.id);
    expect(loaded).toBeDefined();
    expect(loaded!.conversation.privacyMode).toBe('local');
    expect(loaded!.messages).toHaveLength(2);
    expect(loaded!.messages[1].artifacts).toHaveLength(1);
    expect(loaded!.messages[1].artifacts[0].kind).toBe('html');
    expect(store2.getConversation('bob', conv.id)).toBeUndefined();
    store2.close();
    driver2.close();
  });

  it('forks a conversation up to a chosen message without mutating original', () => {
    const store = new ConversationBranchStore();
    store.open();
    const conv = store.createConversation('alice', { title: 'Root' });
    const m1 = store.appendMessage('alice', conv.id, { role: 'user', content: 'Turn 1' })!;
    const m2 = store.appendMessage('alice', conv.id, { role: 'assistant', content: 'Reply 1', parentMessageId: m1.id })!;
    const m3 = store.appendMessage('alice', conv.id, { role: 'user', content: 'Turn 2', parentMessageId: m2.id })!;

    const forked = store.forkConversation('alice', conv.id, m2.id, { title: 'Fork A' });
    expect(forked).toBeDefined();
    expect(forked!.conversation.title).toBe('Fork A');
    expect(forked!.messages.map((m) => m.content)).toEqual(['Turn 1', 'Reply 1']);
    expect(store.getConversation('alice', conv.id)!.messages).toHaveLength(3);
    expect(m3.content).toBe('Turn 2');
    expect(store.forkConversation('bob', conv.id, m2.id)).toBeUndefined();
  });

  it('extracts html, svg, mermaid, json, and code artifacts accurately', () => {
    const md = [
      '```html\n<p>Hi</p>\n```',
      '```svg\n<svg><circle r="5"/></svg>\n```',
      '```mermaid\ngraph TD; A-->B;\n```',
      '```ts\nconst x = 1;\n```',
    ].join('\n');
    const arts = extractArtifacts(md);
    expect(arts.map((a) => a.kind)).toEqual(['html', 'svg', 'mermaid', 'code']);
  });
});

describe('ContextBudgetAllocator', () => {
  it('allocates buckets deterministically and compacts older history when budget is tight', () => {
    const longHistory = Array.from({ length: 12 }, (_, i) => ({
      id: `h-${i}`,
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `Turn ${i}: ` + 'x'.repeat(240),
    }));
    const alloc = allocateContextBudget({
      maxContextTokens: 800,
      reservedOutputTokens: 200,
      systemPrompt: 'You are NOXXIN AI.',
      attachments: [{ id: 'a1', name: 'notes.txt', mimeType: 'text/plain', content: 'important data' }],
      memoryChunks: ['Fact 1: local-first architecture'],
      history: longHistory,
      currentMessage: 'Summarize latest status',
    });

    expect(alloc.totalBudget).toBe(800);
    expect(alloc.usedTokens).toBeLessThanOrEqual(600);
    expect(alloc.compaction.compacted).toBe(true);
    expect(alloc.compaction.droppedTurns).toBeGreaterThan(0);
    expect(alloc.compaction.summaryText).toContain('Compacted');
    // Most recent turn must be preserved
    expect(alloc.includedHistory[alloc.includedHistory.length - 1]?.content).toContain('Turn 11:');
    expect(estimateTokens('abcd')).toBe(1);
  });
});

describe('M5 Conversations & SSE HTTP surface', () => {
  it('creates, streams SSE with artifacts + budget, forks, and enforces cross-user 404', async () => {
    const llm = createServer((req, res) => {
      if (req.url === '/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"choices":[{"delta":{"content":"Hello!\\n```html\\n<h1>Hi</h1>\\n```"}}]}\n\n');
        res.end('data: [DONE]\n\n');
        return;
      }
      res.writeHead(404);
      res.end();
    });
    mockServers.push(llm);
    await new Promise<void>((resolve) => llm.listen(0, '127.0.0.1', resolve));
    const llmPort = (llm.address() as { port: number }).port;

    const dir = makeTempDir();
    const server = await startNoxServer({
      port: 0,
      dataDirectory: dir,
      skipBrowserGuard: true,
      modelConfig: {
        provider: 'ollama',
        baseUrl: `http://127.0.0.1:${llmPort}`,
        model: 'mock-llama',
      },
    });
    const base = `http://127.0.0.1:${server.address.port}`;
    const aliceHeaders = { 'x-nox-user-id': 'alice', 'Content-Type': 'application/json' };
    const bobHeaders = { 'x-nox-user-id': 'bob', 'Content-Type': 'application/json' };

    try {
      const createRes = await fetch(`${base}/api/v1/conversations`, {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({ title: 'Design Demo', privacyMode: 'local' }),
      });
      expect(createRes.status).toBe(201);
      const { conversation } = (await createRes.json()) as { conversation: { id: string } };

      const streamRes = await fetch(`${base}/api/v1/conversations/${conversation.id}/messages/stream`, {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          message: 'Generate a greeting card',
          privacyMode: 'local',
          attachments: [{ id: '1', name: 'spec.md', mimeType: 'text/markdown', content: '# Spec' }],
        }),
      });
      expect(streamRes.status).toBe(200);
      expect(streamRes.headers.get('content-type')).toContain('text/event-stream');
      const sseText = await streamRes.text();
      const events = sseText
        .split('\n\n')
        .filter((f) => f.startsWith('data:'))
        .map((f) => JSON.parse(f.slice(5).trim()) as { type: string; artifacts?: unknown[]; message?: { id: string } });
      const types = events.map((e) => e.type);
      expect(types).toContain('context_budget');
      expect(types).toContain('user_message');
      expect(types).toContain('content_delta');
      expect(types).toContain('artifacts');
      expect(types).toContain('done');

      const doneEvt = events.find((e) => e.type === 'done')!;
      const assistantMsgId = doneEvt.message!.id;

      // Cross-user anti-enumeration returns 404
      const bobGet = await fetch(`${base}/api/v1/conversations/${conversation.id}`, { headers: bobHeaders });
      expect(bobGet.status).toBe(404);
      const bobDel = await fetch(`${base}/api/v1/conversations/${conversation.id}`, { method: 'DELETE', headers: bobHeaders });
      expect(bobDel.status).toBe(404);

      // Fork conversation from assistant message
      const forkRes = await fetch(`${base}/api/v1/conversations/${conversation.id}/fork`, {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({ forkFromMessageId: assistantMsgId, title: 'Branch 1' }),
      });
      expect(forkRes.status).toBe(201);
      const forked = (await forkRes.json()) as { conversation: { id: string; title: string }; messages: unknown[] };
      expect(forked.conversation.title).toBe('Branch 1');
      expect(forked.messages).toHaveLength(2);
    } finally {
      await server.stop();
    }
  }, 20_000);
});
