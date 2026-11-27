import { describe, expect, it } from 'vitest';
import { StudioJobQueue, createStudioJobQueue } from '../../src/modules/studio_pipeline/queue.js';
import { ImageStudioAdapter, VideoStudioAdapter, AudioStudioAdapter, Studio3DAdapter, DocumentStudioAdapter } from '../../src/modules/studio_pipeline/adapters/index.js';

describe('studio_pipeline', () => {
  const queue = createStudioJobQueue({
    adapters: {
      image: new ImageStudioAdapter(),
      video: new VideoStudioAdapter(),
      audio: new AudioStudioAdapter(),
      '3d': new Studio3DAdapter(),
      document: new DocumentStudioAdapter(),
    },
  });

  it('creates a job in queued state', async () => {
    const job = await queue.createJob({ prompt: 'a cat', mediaType: 'image' });
    expect(job.status).toBe('queued');
    expect(job.mediaType).toBe('image');
    expect(job.progress).toBe(0);
  });

  it('transitions through valid states', async () => {
    const job = await queue.createJob({ prompt: 'a cat', mediaType: 'image' });
    await queue.transition(job.id, 'running');
    const running = queue.getJob(job.id);
    expect(running?.status).toBe('running');
    await queue.transition(job.id, 'completed');
    expect(queue.getJob(job.id)?.status).toBe('completed');
  });

  it('rejects invalid transitions (completed -> running)', async () => {
    const job = await queue.createJob({ prompt: 'a cat', mediaType: 'image' });
    await queue.transition(job.id, 'running');
    await queue.transition(job.id, 'completed');
    await expect(queue.transition(job.id, 'running')).rejects.toThrow();
  });

  it('supports cancellation', async () => {
    const job = await queue.createJob({ prompt: 'a cat', mediaType: 'image' });
    await queue.transition(job.id, 'queued');
    const cancelled = await queue.cancelJob(job.id);
    expect(cancelled.status).toBe('cancelled');
  });

  it('fails and records error for adapter failures', async () => {
    const failQueue = createStudioJobQueue({
      adapters: {
        image: {
          mediaType: 'image' as const,
          license: 'MIT',
          generate: async () => { throw new Error('adapter down'); },
        },
        video: new VideoStudioAdapter(),
        audio: new AudioStudioAdapter(),
        '3d': new Studio3DAdapter(),
        document: new DocumentStudioAdapter(),
      },
    });
    const job = await failQueue.createJob({ prompt: 'a cat', mediaType: 'image' });
    const failed = await failQueue.runJob(job.id);
    expect(failed.status).toBe('failed');
    expect(failed.error).toBe('adapter down');
  });

  it('creates jobs scoped per user', async () => {
    const job = await queue.createJob({ prompt: 'a cat', mediaType: 'image', userId: 'u1' });
    expect(queue.listJobsForUser('u1').length).toBe(1);
    expect(queue.listJobsForUser('u2').length).toBe(0);
  });
});
