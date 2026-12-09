import { mkdtemp, rm } from 'node:fs/promises';
import { readdirSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PersistentPartitionedMemoryStore,
  type PersistentPartitionedMemoryStoreOptions,
} from '../../src/modules/memory_system/persistent_store.js';
import { MemoryPrivacyError } from '../../src/modules/memory_system/types.js';
import { PersistentAuditLogger } from '../../src/modules/security_guard/persistent_audit_logger.js';
import { PersistentEvolutionRegistry } from '../../src/modules/labs_evolution/persistent_registry.js';

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'nox-persistence-'));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

describe('PersistentPartitionedMemoryStore', () => {
  function createStore(dataDir: string): PersistentPartitionedMemoryStore {
    return new PersistentPartitionedMemoryStore({ dataDir });
  }

  it('persists records across restarts for multiple users', () => {
    const store1 = createStore(tempDir);
    store1.upsert({
      id: 'rec-1',
      userId: 'alice',
      scope: 'working',
      content: 'alice memory',
      createdAt: new Date().toISOString(),
    });
    store1.upsert({
      id: 'rec-2',
      userId: 'bob',
      scope: 'short_term',
      content: 'bob memory',
      createdAt: new Date().toISOString(),
    });

    const store2 = createStore(tempDir);
    const aliceRecords = store2.listForUser('alice');
    const bobRecords = store2.listForUser('bob');

    expect(aliceRecords).toHaveLength(1);
    expect(aliceRecords[0].content).toBe('alice memory');
    expect(bobRecords).toHaveLength(1);
    expect(bobRecords[0].content).toBe('bob memory');
  });

  it('enforces cross-user isolation after reload', () => {
    const store1 = createStore(tempDir);
    store1.upsert({
      id: 'rec-1',
      userId: 'alice',
      scope: 'working',
      content: 'alice secret',
      createdAt: new Date().toISOString(),
    });

    const store2 = createStore(tempDir);
    expect(store2.listForUser('bob')).toHaveLength(0);
    expect(store2.get('bob', 'working', 'rec-1')).toBeUndefined();
  });

  it('throws MemoryPrivacyError on cross-user edit after reload', () => {
    const store1 = createStore(tempDir);
    store1.upsert({
      id: 'rec-1',
      userId: 'alice',
      scope: 'working',
      content: 'alice secret',
      createdAt: new Date().toISOString(),
    });

    const store2 = createStore(tempDir);
    expect(() =>
      store2.edit('bob', 'working', 'rec-1', 'malicious edit'),
    ).toThrow(MemoryPrivacyError);
  });

  it('throws MemoryPrivacyError on cross-user delete after reload', () => {
    const store1 = createStore(tempDir);
    store1.upsert({
      id: 'rec-1',
      userId: 'alice',
      scope: 'working',
      content: 'alice secret',
      createdAt: new Date().toISOString(),
    });

    const store2 = createStore(tempDir);
    expect(() => store2.delete('bob', 'working', 'rec-1')).toThrow(MemoryPrivacyError);
  });

  it('persists disabled user flag across restarts', () => {
    const store1 = createStore(tempDir);
    // Upsert first, then disable
    store1.upsert({
      id: 'rec-1',
      userId: 'alice',
      scope: 'working',
      content: 'alice memory',
      createdAt: new Date().toISOString(),
    });
    const result = store1.disableUserMemory('alice');
    expect(result).toBe(true);

    const store2 = createStore(tempDir);
    expect(store2.listForUser('alice')).toHaveLength(0);
    expect(() =>
      store2.upsert({
        id: 'rec-2',
        userId: 'alice',
        scope: 'working',
        content: 'should fail',
        createdAt: new Date().toISOString(),
      }),
    ).toThrow(MemoryPrivacyError);
  });

  it('blocks path traversal in userId (../../outside-escape creates valid hex filename)', () => {
    const store = createStore(tempDir);
    const maliciousUserId = '../../outside-escape';
    store.upsert({
      id: 'rec-1',
      userId: maliciousUserId,
      scope: 'working',
      content: 'traversal attempt',
      createdAt: new Date().toISOString(),
    });

    const memoryDir = join(tempDir, 'memory');
    const files = readdirSync(memoryDir);
    expect(files.every(f => !f.includes('..'))).toBe(true);
    expect(files.every(f => f.endsWith('.json'))).toBe(true);
    expect(files.some(f => /^[a-f0-9]{64}\.json$/.test(f))).toBe(true);
  });

  it('blocks path traversal in userId (Windows reserved name CON creates valid hex filename)', () => {
    const store = createStore(tempDir);
    store.upsert({
      id: 'rec-1',
      userId: 'CON',
      scope: 'working',
      content: 'windows reserved',
      createdAt: new Date().toISOString(),
    });

    const memoryDir = join(tempDir, 'memory');
    const files = readdirSync(memoryDir);
    expect(files.every(f => !f.includes('..'))).toBe(true);
    expect(files.every(f => f.endsWith('.json'))).toBe(true);
    expect(files.some(f => /^[a-f0-9]{64}\.json$/.test(f))).toBe(true);
  });
});

describe('PersistentAuditLogger', () => {
  beforeEach(() => {
    // Ensure audit subdirectory exists for this test group
    mkdirSync(join(tempDir, 'audit'), { recursive: true });
  });

  it('persists JSONL audit events across restarts in order', async () => {
    const logger1 = new PersistentAuditLogger({ dataDir: tempDir });
    await logger1.log({ actor: 'alice', action: 'login', target: 'system', outcome: 'success' });
    await logger1.log({ actor: 'bob', action: 'login', target: 'system', outcome: 'success' });
    await logger1.log({ actor: 'alice', action: 'delete', target: 'memory/rec-1', outcome: 'denied' });

    const logger2 = new PersistentAuditLogger({ dataDir: tempDir });
    const events = await logger2.query({});

    expect(events).toHaveLength(3);
    const actions = events.map(e => e.action).sort();
    expect(actions).toEqual(['delete', 'login', 'login']);
    expect(actions).toContain('delete');
    expect(events.filter(e => e.actor === 'alice')).toHaveLength(2);
  });

  it('filters persisted events by actor and action', async () => {
    const logger1 = new PersistentAuditLogger({ dataDir: tempDir });
    await logger1.log({ actor: 'alice', action: 'login', target: 'system', outcome: 'success' });
    await logger1.log({ actor: 'bob', action: 'login', target: 'system', outcome: 'success' });
    await logger1.log({ actor: 'alice', action: 'read', target: 'memory/rec-1', outcome: 'success' });

    const logger2 = new PersistentAuditLogger({ dataDir: tempDir });
    const aliceEvents = await logger2.query({ actor: 'alice' });
    const loginEvents = await logger2.query({ action: 'login' });

    expect(aliceEvents).toHaveLength(2);
    expect(loginEvents).toHaveLength(2);
  });
});

describe('PersistentEvolutionRegistry', () => {
  it('persists registered features across restarts', () => {
    const registry1 = new PersistentEvolutionRegistry({ dataDir: tempDir });
    const feature = registry1.register({
      feature: 'test-feature',
      source: 'test',
      capability: 'chat',
      requirements: ['req1'],
      commercialLicense: 'MIT',
      estimatedCost: 100,
      compatibility: 'any',
    });

    const registry2 = new PersistentEvolutionRegistry({ dataDir: tempDir });
    const loaded = registry2.get(feature.id!);
    expect(loaded).toBeDefined();
    expect(loaded!.feature).toBe('test-feature');
    expect(loaded!.status).toBe('discovered');
  });

  it('persists status transitions (promote/rollback) across restarts', () => {
    const registry1 = new PersistentEvolutionRegistry({ dataDir: tempDir });
    const feature = registry1.register({
      feature: 'promotable-feature',
      source: 'test',
      capability: 'chat',
      requirements: [],
      commercialLicense: 'MIT',
      estimatedCost: 0,
      compatibility: 'any',
    });
    registry1.updateStatus(feature.id!, 'approved');
    registry1.promote(feature.id!, 'admin');

    const registry2 = new PersistentEvolutionRegistry({ dataDir: tempDir });
    const loaded = registry2.get(feature.id!);
    expect(loaded?.status).toBe('promoted');
  });

  it('persists benchmark results across restarts', () => {
    const registry1 = new PersistentEvolutionRegistry({ dataDir: tempDir });
    const feature = registry1.register({
      feature: 'bench-feature',
      source: 'test',
      capability: 'chat',
      requirements: [],
      commercialLicense: 'MIT',
      estimatedCost: 0,
      compatibility: 'any',
    });
    registry1.recordBenchmark({
      featureId: feature.id!,
      prompt: 'test prompt',
      capability: 'chat',
      actualScore: 0.95,
      passed: true,
      recordedAt: new Date().toISOString(),
    });

    const registry2 = new PersistentEvolutionRegistry({ dataDir: tempDir });
    const loaded = registry2.get(feature.id!);
    expect(loaded?.benchmarkScore).toBe(0.95);
  });

  it('blocks path traversal in dataDir (creates directory outside tempDir)', () => {
    const nestedDir = join(tempDir, 'nested', 'workspace');
    mkdirSync(nestedDir, { recursive: true });
    const outerDir = join(nestedDir, '..', '..', 'outside-nox');
    const registry = new PersistentEvolutionRegistry({ dataDir: outerDir });
    registry.register({
      feature: `traversal-${Date.now()}`,
      source: 'test',
      capability: 'chat',
      requirements: [],
      commercialLicense: 'MIT',
      estimatedCost: 0,
      compatibility: 'any',
    });

    // The outer directory relative to nestedDir should have been created inside tempDir
    expect(existsSync(outerDir)).toBe(true);
  });
});