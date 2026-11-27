import { describe, expect, it } from 'vitest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync, existsSync, mkdirSync } from 'node:fs';

import { StudioAccessError, StudioAssetError } from '../../src/modules/studio_pipeline/errors.js';
import {
  StudioAssetStore,
  LocalStudioAssetStore,
  InMemoryStudioAssetStore,
  StudioAsset,
  StudioAssetMetadata,
} from '../../src/modules/studio_pipeline/asset_store.js';
import {
  PersistentStudioJobStore,
  PersistentStudioJobStoreOptions,
} from '../../src/modules/studio_pipeline/persistent_job_store.js';
import {
  StudioWorkerRunner,
  StudioWorkerRunnerOptions,
  RunnerJobRecord,
  AdapterLicenseInfo,
  StudioAdapterExtended,
} from '../../src/modules/studio_pipeline/runner.js';
import {
  DocumentStudioAdapter,
  ImageStudioAdapter,
  AudioStudioAdapter,
  VideoStudioAdapter,
  Studio3DAdapter,
} from '../../src/modules/studio_pipeline/adapters/index.js';
import type {
  StudioAdapter,
  StudioJob,
  MediaType,
  JobStatus,
} from '../../src/modules/studio_pipeline/types.js';

// ── helpers ─────────────────────────────────────────────────────────────────

function makeDir(): string {
  return mkdtempSync(join(tmpdir(), 'nox-studio-test-'));
}

function makeAdapters(): Record<MediaType, StudioAdapter> {
  return {
    image: new ImageStudioAdapter(),
    video: new VideoStudioAdapter(),
    audio: new AudioStudioAdapter(),
    '3d': new Studio3DAdapter(),
    document: new DocumentStudioAdapter(),
  };
}

// ── InMemoryStudioAssetStore ────────────────────────────────────────────────

describe('InMemoryStudioAssetStore', () => {
  it('saves and retrieves asset with correct userId', async () => {
    const store = new InMemoryStudioAssetStore();
    const asset = await store.saveAsset('alice', 'text/markdown', '# Hello');
    const result = await store.getAsset('alice', asset.id);
    expect(result.asset.userId).toBe('alice');
    expect(result.data).toEqual(new TextEncoder().encode('# Hello'));
  });

  it('rejects cross-user asset read', async () => {
    const store = new InMemoryStudioAssetStore();
    const asset = await store.saveAsset('alice', 'text/markdown', '# Hello');
    await expect(store.getAsset('bob', asset.id)).rejects.toThrow(StudioAccessError);
  });

  it('rejects cross-user asset delete', async () => {
    const store = new InMemoryStudioAssetStore();
    const asset = await store.saveAsset('alice', 'text/markdown', '# Hello');
    await expect(store.deleteAsset('bob', asset.id)).rejects.toThrow(StudioAccessError);
  });

  it('lists assets scoped per user', async () => {
    const store = new InMemoryStudioAssetStore();
    await store.saveAsset('alice', 'text/markdown', 'doc1');
    await store.saveAsset('alice', 'text/markdown', 'doc2');
    await store.saveAsset('bob', 'text/markdown', 'doc3');
    const aliceAssets = await store.listAssets('alice');
    const bobAssets = await store.listAssets('bob');
    expect(aliceAssets.length).toBe(2);
    expect(bobAssets.length).toBe(1);
  });

  it('rejects invalid MIME type', async () => {
    const store = new InMemoryStudioAssetStore();
    await expect(store.saveAsset('alice', 'application/x-custom', 'data'))
      .rejects.toThrow(StudioAssetError);
  });

  it('rejects oversized binary asset', async () => {
    const store = new InMemoryStudioAssetStore();
    const huge = new Uint8Array(26 * 1024 * 1024);
    await expect(store.saveAsset('alice', 'image/png', huge))
      .rejects.toThrow(StudioAssetError);
  });

  it('rejects oversized document asset', async () => {
    const store = new InMemoryStudioAssetStore();
    const huge = new TextEncoder().encode('x'.repeat(6 * 1024 * 1024));
    await expect(store.saveAsset('alice', 'text/markdown', huge))
      .rejects.toThrow(StudioAssetError);
  });

  it('returns false for non-existent delete', async () => {
    const store = new InMemoryStudioAssetStore();
    const deleted = await store.deleteAsset('alice', 'nonexistent');
    expect(deleted).toBe(false);
  });

  it('rejects invalid userId with path traversal', async () => {
    const store = new InMemoryStudioAssetStore();
    await expect(store.saveAsset('../evil', 'text/markdown', 'data'))
      .rejects.toThrow(StudioAssetError);
  });

  it('rejects invalid assetId with path traversal', async () => {
    const store = new InMemoryStudioAssetStore();
    await expect(store.getAsset('alice', '../etc/passwd'))
      .rejects.toThrow(StudioAssetError);
  });
});

// ── LocalStudioAssetStore ───────────────────────────────────────────────────

describe('LocalStudioAssetStore', () => {
  it('saves asset to filesystem and retrieves', async () => {
    const dataDir = makeDir();
    try {
      const store = new LocalStudioAssetStore({ dataDir });
      const asset = await store.saveAsset('alice', 'text/markdown', '# Hello');
      expect(asset.filePath).toContain('studio_assets');

      const result = await store.getAsset('alice', asset.id);
      expect(result.asset.userId).toBe('alice');
      expect(new TextDecoder().decode(result.data)).toBe('# Hello');

      // verify file exists on disk
      expect(existsSync(asset.filePath)).toBe(true);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('supports multiple users with separate directories', async () => {
    const dataDir = makeDir();
    try {
      const store = new LocalStudioAssetStore({ dataDir });
      const a1 = await store.saveAsset('alice', 'text/markdown', 'alice doc 1');
      const a2 = await store.saveAsset('alice', 'text/markdown', 'alice doc 2');
      const b1 = await store.saveAsset('bob', 'text/markdown', 'bob doc 1');

      const aliceAssets = await store.listAssets('alice');
      const bobAssets = await store.listAssets('bob');
      expect(aliceAssets.length).toBe(2);
      expect(bobAssets.length).toBe(1);

      // cross-user access blocked
      await expect(store.getAsset('bob', a1.id)).rejects.toThrow(StudioAccessError);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('rejects invalid mime types', async () => {
    const dataDir = makeDir();
    try {
      const store = new LocalStudioAssetStore({ dataDir });
      await expect(store.saveAsset('alice', 'application/x-custom', 'data'))
        .rejects.toThrow(StudioAssetError);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('handles oversized binary assets', async () => {
    const dataDir = makeDir();
    try {
      const store = new LocalStudioAssetStore({ dataDir });
      const huge = new Uint8Array(26 * 1024 * 1024);
      await expect(store.saveAsset('alice', 'image/png', huge))
        .rejects.toThrow(StudioAssetError);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('supports custom caps', async () => {
    const dataDir = makeDir();
    try {
      const store = new LocalStudioAssetStore({ dataDir, binaryCap: 100 });
      const content = new Uint8Array(101);
      await expect(store.saveAsset('alice', 'image/png', content))
        .rejects.toThrow(StudioAssetError);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

// ── PersistentStudioJobStore ─────────────────────────────────────────────────

describe('PersistentStudioJobStore', () => {
  it('creates jobs with queued status', async () => {
    const dataDir = makeDir();
    try {
      const store = new PersistentStudioJobStore({ dataDir });
      const job = await store.createJob('alice', { mediaType: 'document', prompt: 'hello' });
      expect(job.status).toBe('queued');
      expect(job.userId).toBe('alice');
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('persists jobs across restarts (running -> failed recovery)', async () => {
    const dataDir = makeDir();
    try {
      const store1 = new PersistentStudioJobStore({ dataDir });
      const job = await store1.createJob('alice', { mediaType: 'document', prompt: 'hello' });
      await store1.transition('alice', job.id, 'running');

      // simulate crash / restart
      const store2 = new PersistentStudioJobStore({ dataDir });
      const recovered = await store2.getJob('alice', job.id);
      expect(recovered.status).toBe('failed');
      expect(recovered.error).toContain('Interrupted by server restart');
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('preserves completed jobs across restarts', async () => {
    const dataDir = makeDir();
    try {
      const store1 = new PersistentStudioJobStore({ dataDir });
      const job = await store1.createJob('alice', { mediaType: 'document', prompt: 'hello' });
      await store1.transition('alice', job.id, 'running');
      await store1.transition('alice', job.id, 'completed', { cost: 0.005 });

      const store2 = new PersistentStudioJobStore({ dataDir });
      const recovered = await store2.getJob('alice', job.id);
      expect(recovered.status).toBe('completed');
      expect(recovered.cost).toBe(0.005);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('rejects cross-user job access', async () => {
    const dataDir = makeDir();
    try {
      const store = new PersistentStudioJobStore({ dataDir });
      const job = await store.createJob('alice', { mediaType: 'document', prompt: 'hello' });

      await expect(store.getJob('bob', job.id)).rejects.toThrow(StudioAccessError);
      await expect(store.cancelJob('bob', job.id)).rejects.toThrow(StudioAccessError);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('rejects invalid job state transitions', async () => {
    const dataDir = makeDir();
    try {
      const store = new PersistentStudioJobStore({ dataDir });
      const job = await store.createJob('alice', { mediaType: 'document', prompt: 'hello' });
      // queued -> running is valid
      await store.transition('alice', job.id, 'running');
      // running -> queued is invalid
      await expect(store.transition('alice', job.id, 'queued')).rejects.toThrow();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('lists jobs scoped per user', async () => {
    const dataDir = makeDir();
    try {
      const store = new PersistentStudioJobStore({ dataDir });
      await store.createJob('alice', { mediaType: 'document', prompt: 'doc1' });
      await store.createJob('alice', { mediaType: 'document', prompt: 'doc2' });
      await store.createJob('bob', { mediaType: 'document', prompt: 'doc3' });

      const aliceJobs = await store.listJobs('alice');
      const bobJobs = await store.listJobs('bob');
      expect(aliceJobs.length).toBe(2);
      expect(bobJobs.length).toBe(1);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('deletes jobs for owner only', async () => {
    const dataDir = makeDir();
    try {
      const store = new PersistentStudioJobStore({ dataDir });
      const job = await store.createJob('alice', { mediaType: 'document', prompt: 'hello' });

      // bob cannot delete alice's job
      await expect(store.deleteJob('bob', job.id)).rejects.toThrow(StudioAccessError);

      // alice can delete her own job
      const deleted = await store.deleteJob('alice', job.id);
      expect(deleted).toBe(true);

      // subsequent get should fail
      await expect(store.getJob('alice', job.id)).rejects.toThrow(StudioAccessError);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('cancels jobs for owner only', async () => {
    const dataDir = makeDir();
    try {
      const store = new PersistentStudioJobStore({ dataDir });
      const job = await store.createJob('alice', { mediaType: 'document', prompt: 'hello' });

      const cancelled = await store.cancelJob('alice', job.id);
      expect(cancelled.status).toBe('cancelled');
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

// ── StudioWorkerRunner ───────────────────────────────────────────────────────

describe('StudioWorkerRunner', () => {
  it('executes document generation offline', async () => {
    const dataDir = makeDir();
    try {
      const assetStore = new LocalStudioAssetStore({ dataDir });
      const adapters = makeAdapters();
      const runner = new StudioWorkerRunner({ adapters, assetStore });

      const job = await runner.submit('alice', 'A test document', 'document', { format: 'markdown', title: 'Test' });
      await new Promise(r => setTimeout(r, 100));

      const status = await runner.getJobStatus('alice', job.id);
      expect(status?.status).toBe('completed');
      expect(status?.assetId).toBeTruthy();
      expect(status?.cost).toBeGreaterThan(0);

      // verify asset was saved
      const assets = await assetStore.listAssets('alice');
      expect(assets.length).toBeGreaterThan(0);
      const { data } = await assetStore.getAsset('alice', status!.assetId!);
      expect(new TextDecoder().decode(data)).toContain('# Test');
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('generates different document formats', async () => {
    const dataDir = makeDir();
    try {
      const assetStore = new LocalStudioAssetStore({ dataDir });
      const adapters = makeAdapters();
      const runner = new StudioWorkerRunner({ adapters, assetStore });

      // JSON format
      const jsonJob = await runner.submit('alice', 'doc', 'document', { format: 'json' });
      await new Promise(r => setTimeout(r, 50));
      const jsonStatus = await runner.getJobStatus('alice', jsonJob.id);
      expect(jsonStatus?.status).toBe('completed');

      // CSV format
      const csvJob = await runner.submit('alice', 'doc', 'document', { format: 'csv' });
      await new Promise(r => setTimeout(r, 50));
      const csvStatus = await runner.getJobStatus('alice', csvJob.id);
      expect(csvStatus?.status).toBe('completed');

      // HTML format
      const htmlJob = await runner.submit('alice', 'doc', 'document', { format: 'html' });
      await new Promise(r => setTimeout(r, 50));
      const htmlStatus = await runner.getJobStatus('alice', htmlJob.id);
      expect(htmlStatus?.status).toBe('completed');

      const assets = await assetStore.listAssets('alice');
      expect(assets.length).toBe(3);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('handles unconfigured adapters gracefully', async () => {
    const dataDir = makeDir();
    try {
      const assetStore = new LocalStudioAssetStore({ dataDir });
      const adapters = makeAdapters();
      const runner = new StudioWorkerRunner({ adapters, assetStore });

      // Image adapter should throw ProviderNotConfiguredError (no env vars set)
      const job = await runner.submit('alice', 'a cat', 'image');
      await new Promise(r => setTimeout(r, 50));

      const status = await runner.getJobStatus('alice', job.id);
      expect(status?.status).toBe('failed');
      expect(status?.error).toContain('not configured');
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('cancels jobs via AbortController', async () => {
    const dataDir = makeDir();
    try {
      const assetStore = new LocalStudioAssetStore({ dataDir });
      const adapters: Record<MediaType, StudioAdapter> = {
        image: {
          mediaType: 'image' as const,
          license: 'MIT',
          generate: async (_job, opts) => {
            if (opts?.abortSignal?.aborted) {
              throw new Error('aborted');
            }
            await new Promise<void>((resolve, reject) => {
              const timer = setTimeout(resolve, 1000);
              opts?.abortSignal?.addEventListener('abort', () => {
                clearTimeout(timer);
                reject(new Error('aborted'));
              }, { once: true });
            });
            return { content: 'done' };
          },
        },
        video: { mediaType: 'video' as const, license: 'MIT', generate: async () => { throw new Error('stub'); } },
        audio: { mediaType: 'audio' as const, license: 'MIT', generate: async () => { throw new Error('stub'); } },
        '3d': { mediaType: '3d' as const, license: 'MIT', generate: async () => { throw new Error('stub'); } },
        document: new DocumentStudioAdapter(),
      };
      const runner = new StudioWorkerRunner({ adapters, assetStore });

      const job = await runner.submit('alice', 'test', 'image');
      await runner.cancelJob('alice', job.id);

      await new Promise(r => setTimeout(r, 200));
      const status = await runner.getJobStatus('alice', job.id);
      expect(status?.status).toBe('failed');
      expect(status?.error).toContain('aborted');
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('progress callbacks fire during execution', async () => {
    const dataDir = makeDir();
    try {
      const assetStore = new LocalStudioAssetStore({ dataDir });
      const adapters = makeAdapters();
      const runner = new StudioWorkerRunner({ adapters, assetStore });
      const progressCalls: number[] = [];
      const job = await runner.submit('alice', 'test', 'document', { format: 'markdown' });
      runner.setProgressCallback(job.id, (p) => progressCalls.push(p));

      await new Promise(r => setTimeout(r, 200));

      const status = await runner.getJobStatus('alice', job.id);
      expect(status?.status).toBe('completed');
      // Progress updates fire during execution (10 may fire before callback is registered);
      // 90 and 100 are guaranteed to fire after registration.
      expect(progressCalls.length).toBeGreaterThanOrEqual(2);
      expect(progressCalls).toContain(90);
      expect(progressCalls).toContain(100);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('rejects cross-user job status access', async () => {
    const dataDir = makeDir();
    try {
      const assetStore = new LocalStudioAssetStore({ dataDir });
      const adapters = makeAdapters();
      const runner = new StudioWorkerRunner({ adapters, assetStore });
      const job = await runner.submit('alice', 'test', 'document');

      await expect(runner.getJobStatus('bob', job.id)).rejects.toThrow(StudioAccessError);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('logs audit events for job lifecycle', async () => {
    const dataDir = makeDir();
    try {
      const auditLog: any[] = [];
      const mockAuditLogger = {
        async log(entry: any) { auditLog.push(entry); },
      };
      const assetStore = new LocalStudioAssetStore({ dataDir });
      const adapters = makeAdapters();
      const runner = new StudioWorkerRunner({ adapters, assetStore, auditLogger: mockAuditLogger });

      const job = await runner.submit('alice', 'test', 'document');
      await new Promise(r => setTimeout(r, 100));

      expect(auditLog.some((e: any) => e.action === 'studio_job.submit')).toBe(true);
      expect(auditLog.some((e: any) => e.action === 'studio_job.start')).toBe(true);
      expect(auditLog.some((e: any) => e.action === 'studio_job.complete')).toBe(true);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

// ── Adapters with licenseInfo ────────────────────────────────────────────────

describe('AdapterLicenseInfo', () => {
  it('document adapter has correct license info', () => {
    const adapter = new DocumentStudioAdapter();
    expect(adapter.licenseInfo).toBeDefined();
    expect(adapter.licenseInfo?.licenseId).toBe('MIT');
    expect(adapter.licenseInfo?.commercialAllowed).toBe(true);
    expect(adapter.licenseInfo?.attributionRequired).toBe(false);
    expect(adapter.licenseInfo?.modelName).toBe('offline-document');
  });

  it('image adapter has commercial-capped license info', () => {
    const adapter = new ImageStudioAdapter();
    expect(adapter.licenseInfo).toBeDefined();
    expect(adapter.licenseInfo?.licenseId).toBe('Commercial-Capped');
    expect(adapter.licenseInfo?.commercialAllowed).toBe(true);
    expect(adapter.licenseInfo?.revenueCapUsd).toBeGreaterThan(0);
    expect(adapter.licenseInfo?.attributionRequired).toBe(true);
    expect(adapter.licenseInfo?.modelName).toBe('image-model');
  });

  it('audio adapter has apache license info', () => {
    const adapter = new AudioStudioAdapter();
    expect(adapter.licenseInfo).toBeDefined();
    expect(adapter.licenseInfo?.licenseId).toBe('Apache-2.0');
    expect(adapter.licenseInfo?.commercialAllowed).toBe(true);
    expect(adapter.licenseInfo?.attributionRequired).toBe(false);
    expect(adapter.licenseInfo?.modelName).toBe('audio-model');
  });
});