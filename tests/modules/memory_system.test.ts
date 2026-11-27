import { describe, expect, it } from 'vitest';
import { InMemoryPartitionedMemoryStore } from '../../src/modules/memory_system/store.js';
import { MemoryPrivacyError } from '../../src/modules/memory_system/types.js';

describe('memory_system', () => {
  it('stores and retrieves per-user records', async () => {
    const store = new InMemoryPartitionedMemoryStore();
    store.upsert({
      id: 'm1', scope: 'short_term', userId: 'u1', content: 'hello', createdAt: new Date().toISOString(),
    });
    const user1Records = store.listForUser('u1');
    expect(user1Records.length).toBe(1);

    const user2Records = store.listForUser('u2');
    expect(user2Records.length).toBe(0);

    const got = store.get('u1', 'short_term', 'm1');
    expect(got?.content).toBe('hello');

    // Getting another user's record by ID returns undefined (keys are user-scoped)
    const gotWrongUser = store.get('u2', 'short_term', 'm1');
    expect(gotWrongUser).toBeUndefined();
  });

  it('edits and deletes within user scope', async () => {
    const store = new InMemoryPartitionedMemoryStore();
    store.upsert({
      id: 'm2', scope: 'project', userId: 'u1', content: 'data', createdAt: new Date().toISOString(),
    });
    const edited = store.edit('u1', 'project', 'm2', 'new data');
    expect(edited.content).toBe('new data');

    const deleted = store.delete('u1', 'project', 'm2');
    expect(deleted).toBe(true);
    expect(store.listForUser('u1').length).toBe(0);
  });

  it('blocks cross-user edit and throws MemoryPrivacyError', async () => {
    const store = new InMemoryPartitionedMemoryStore();
    store.upsert({
      id: 'm5', scope: 'project', userId: 'u1', content: 'secret', createdAt: new Date().toISOString(),
    });
    expect(() => store.edit('u2', 'project', 'm5', 'hacked')).toThrow(MemoryPrivacyError);
  });

  it('blocks cross-user delete and throws MemoryPrivacyError', async () => {
    const store = new InMemoryPartitionedMemoryStore();
    store.upsert({
      id: 'm6', scope: 'working', userId: 'u1', content: 'protected', createdAt: new Date().toISOString(),
    });
    expect(() => store.delete('u2', 'working', 'm6')).toThrow(MemoryPrivacyError);
  });

  it('blocks cross-user export and returns only requested user data', async () => {
    const store = new InMemoryPartitionedMemoryStore();
    store.upsert({
      id: 'm7', scope: 'knowledge_rag', userId: 'u1', content: 'u1-data', createdAt: new Date().toISOString(),
    });
    store.upsert({
      id: 'm8', scope: 'knowledge_rag', userId: 'u2', content: 'u2-data', createdAt: new Date().toISOString(),
    });
    const u1Export = store.exportUserData('u1');
    expect(u1Export.length).toBe(1);
    expect(u1Export[0].content).toBe('u1-data');
    const u2Export = store.exportUserData('u2');
    expect(u2Export.length).toBe(1);
    expect(u2Export[0].content).toBe('u2-data');
  });

  it('exports only the requested user data', async () => {
    const store = new InMemoryPartitionedMemoryStore();
    store.upsert({
      id: 'm3', scope: 'working', userId: 'u1', content: 'mine', createdAt: new Date().toISOString(),
    });
    const exported = store.exportUserData('u1');
    expect(exported.length).toBe(1);
    expect(exported[0].userId).toBe('u1');
    expect(store.exportUserData('u2').length).toBe(0);
  });

  it('disables memory for a user', async () => {
    const store = new InMemoryPartitionedMemoryStore();
    store.upsert({
      id: 'm4', scope: 'long_term_opt_in', userId: 'u1', content: 'opt-in', createdAt: new Date().toISOString(),
    });
    expect(store.disableUserMemory('u1')).toBe(true);
    expect(store.listForUser('u1').length).toBe(0);
  });
});
