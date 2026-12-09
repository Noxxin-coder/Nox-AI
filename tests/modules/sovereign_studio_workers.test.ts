import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AudioWorkerAdapter,
  DocumentWorkerAdapter,
  ImageWorkerAdapter,
  InMemoryStudioAssetStore,
  StudioWorkerRunner,
  ThreeDWorkerAdapter,
  VideoWorkerAdapter,
  assertLoopbackWorkerUrl,
  createStudioAdapterFactory,
  isLoopbackHost,
  validateLoopbackWorkerUrl,
} from '../../src/modules/studio_pipeline/index.js';
import { NoxServer } from '../../src/server.js';
import { SecurityError } from '../../src/modules/security_guard/errors.js';

const servers: Server[] = [];
const noxServers: NoxServer[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (noxServers.length > 0) {
    await noxServers.pop()!.stop();
  }
  while (servers.length > 0) {
    await new Promise<void>((r) => servers.pop()!.close(() => r()));
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Sovereign Studio Loopback Validator', () => {
  it('accepts strictly loopback hosts and rejects remote/private/file URLs', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('::1')).toBe(true);
    expect(isLoopbackHost('[::1]')).toBe(true);
    expect(isLoopbackHost('192.168.1.20')).toBe(false);
    expect(isLoopbackHost('169.254.169.254')).toBe(false);

    expect(validateLoopbackWorkerUrl('http://127.0.0.1:7860', 'NOX_IMAGE_LOCAL_URL').hostname).toBe('127.0.0.1');
    expect(assertLoopbackWorkerUrl('http://localhost:8000')).toBe('http://localhost:8000');

    expect(() => validateLoopbackWorkerUrl('https://api.example.com', 'ENV')).toThrow(SecurityError);
    expect(() => validateLoopbackWorkerUrl('http://10.0.0.5:8080', 'ENV')).toThrow(SecurityError);
    expect(() => validateLoopbackWorkerUrl('file:///etc/passwd', 'ENV')).toThrow(SecurityError);
    expect(() => validateLoopbackWorkerUrl('http://user:pass@127.0.0.1:8080', 'ENV')).toThrow(SecurityError);
  });
});

describe('Sovereign Multimodal Studio Adapters & Privacy Enforcement', () => {
  it('reports offline_native for Document and not_running when media workers are absent', () => {
    const prevEnv = {
      img: process.env.NOX_IMAGE_LOCAL_URL,
      sd: process.env.NOX_SD_SERVER_URL,
      aud: process.env.NOX_AUDIO_LOCAL_URL,
      vid: process.env.NOX_VIDEO_LOCAL_URL,
      threed: process.env.NOX_3D_LOCAL_URL,
      reImg: process.env.NOX_STUDIO_IMAGE_PROVIDER,
      reAud: process.env.NOX_STUDIO_AUDIO_PROVIDER,
      reVid: process.env.NOX_STUDIO_VIDEO_PROVIDER,
      re3d: process.env.NOX_STUDIO_3D_PROVIDER,
    };
    delete process.env.NOX_IMAGE_LOCAL_URL;
    delete process.env.NOX_SD_SERVER_URL;
    delete process.env.NOX_AUDIO_LOCAL_URL;
    delete process.env.NOX_VIDEO_LOCAL_URL;
    delete process.env.NOX_3D_LOCAL_URL;
    delete process.env.NOX_STUDIO_IMAGE_PROVIDER;
    delete process.env.NOX_STUDIO_AUDIO_PROVIDER;
    delete process.env.NOX_STUDIO_VIDEO_PROVIDER;
    delete process.env.NOX_STUDIO_3D_PROVIDER;

    try {
      const adapters = createStudioAdapterFactory();
      expect(adapters.document.mode).toBe('offline_native');
      expect(adapters.document.configured).toBe(true);
      expect(adapters.image.mode).toBe('not_running');
      expect(adapters.audio.mode).toBe('not_running');
      expect(adapters.video.mode).toBe('not_running');
      expect(adapters['3d'].mode).toBe('not_running');
      expect(adapters.image.configured).toBe(false);
    } finally {
      if (prevEnv.img !== undefined) process.env.NOX_IMAGE_LOCAL_URL = prevEnv.img;
      if (prevEnv.sd !== undefined) process.env.NOX_SD_SERVER_URL = prevEnv.sd;
      if (prevEnv.aud !== undefined) process.env.NOX_AUDIO_LOCAL_URL = prevEnv.aud;
      if (prevEnv.vid !== undefined) process.env.NOX_VIDEO_LOCAL_URL = prevEnv.vid;
      if (prevEnv.threed !== undefined) process.env.NOX_3D_LOCAL_URL = prevEnv.threed;
      if (prevEnv.reImg !== undefined) process.env.NOX_STUDIO_IMAGE_PROVIDER = prevEnv.reImg;
      if (prevEnv.reAud !== undefined) process.env.NOX_STUDIO_AUDIO_PROVIDER = prevEnv.reAud;
      if (prevEnv.reVid !== undefined) process.env.NOX_STUDIO_VIDEO_PROVIDER = prevEnv.reVid;
      if (prevEnv.re3d !== undefined) process.env.NOX_STUDIO_3D_PROVIDER = prevEnv.re3d;
    }
  });

  it('activates sovereign_local mode when loopback worker URLs are provided and completes local image job', async () => {
    const pngStub = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]).toString('base64');
    const mockWorker = createServer((req, res) => {
      if (req.url?.includes('/sdapi/v1/txt2img') && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ images: [pngStub] }));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => mockWorker.listen(0, '127.0.0.1', () => r()));
    servers.push(mockWorker);
    const addr = mockWorker.address() as { port: number };
    const localUrl = `http://127.0.0.1:${addr.port}`;

    const image = new ImageWorkerAdapter({ localUrl });
    expect(image.mode).toBe('sovereign_local');
    expect(image.configured).toBe(true);

    const runner = new StudioWorkerRunner({
      adapters: {
        image,
        audio: new AudioWorkerAdapter({ localUrl }),
        video: new VideoWorkerAdapter({ localUrl }),
        '3d': new ThreeDWorkerAdapter({ localUrl }),
        document: new DocumentWorkerAdapter(),
      },
      assetStore: new InMemoryStudioAssetStore(),
    });

    const job = await runner.submit('u1', 'Arctic landscape', 'image', undefined, { privacyMode: 'local' });
    const settled = await runner.waitForJob('u1', job.id, 5000);
    expect(settled?.status).toBe('completed');
    expect(settled?.assetId).toBeDefined();
  });

  it('hard-blocks cloud_api Studio workers in privacyMode "local" before queueing or HTTP calls', async () => {
    const fetchCalls: string[] = [];
    const cloudImage = new ImageWorkerAdapter({ provider: 'openai', apiKey: 'sk-test-1234567890abcdef' });
    expect(cloudImage.mode).toBe('cloud_api');

    const runner = new StudioWorkerRunner({
      adapters: {
        image: cloudImage,
        audio: new AudioWorkerAdapter({}),
        video: new VideoWorkerAdapter({}),
        '3d': new ThreeDWorkerAdapter({}),
        document: new DocumentWorkerAdapter(),
      },
      assetStore: new InMemoryStudioAssetStore(),
      fetch: async (url) => {
        fetchCalls.push(String(url));
        return new Response('{}', { status: 200 });
      },
    });

    await expect(
      runner.submit('u1', 'blocked prompt', 'image', undefined, { privacyMode: 'local' }),
    ).rejects.toThrow(/privacyMode "local"/i);
    expect(fetchCalls).toHaveLength(0);

    // Offline native Document still succeeds in privacyMode "local"
    const docJob = await runner.submit('u1', 'Offline Architecture', 'document', { format: 'markdown' }, { privacyMode: 'local' });
    const settled = await runner.waitForJob('u1', docJob.id, 5000);
    expect(settled?.status).toBe('completed');
  });

  it('HTTP /api/v1/studio/adapters exposes mode and /api/v1/studio/jobs enforces 403 PRIVACY_POLICY_VIOLATION on cloud in local mode', async () => {
    const prevKey = process.env.OPENAI_API_KEY;
    const prevProvider = process.env.NOX_STUDIO_IMAGE_PROVIDER;
    process.env.OPENAI_API_KEY = 'sk-test-cloud-block-123456';
    process.env.NOX_STUDIO_IMAGE_PROVIDER = 'openai';

    try {
      const dataDirectory = mkdtempSync(join(tmpdir(), 'nox-studio-workers-'));
      tempDirs.push(dataDirectory);
      const server = new NoxServer({ dataDirectory, port: 0, host: '127.0.0.1' });
      noxServers.push(server);
      const info = await server.start();

      const adaptersRes = await fetch(`http://127.0.0.1:${info.port}/api/v1/studio/adapters`, {
        headers: { Authorization: `Bearer ${info.token}` },
      });
      expect(adaptersRes.status).toBe(200);
      const adaptersJson = (await adaptersRes.json()) as { adapters: Array<{ mediaType: string; mode: string }> };
      const img = adaptersJson.adapters.find((a) => a.mediaType === 'image');
      const doc = adaptersJson.adapters.find((a) => a.mediaType === 'document');
      expect(img?.mode).toBe('cloud_api');
      expect(doc?.mode).toBe('offline_native');

      const blockedRes = await fetch(`http://127.0.0.1:${info.port}/api/v1/studio/jobs`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'Cloud image attempt', mediaType: 'image', privacyMode: 'local' }),
      });
      expect(blockedRes.status).toBe(403);
      const blockedJson = (await blockedRes.json()) as { error?: { code?: string } };
      expect(blockedJson.error?.code).toBe('PRIVACY_POLICY_VIOLATION');
    } finally {
      if (prevKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevKey;
      if (prevProvider === undefined) delete process.env.NOX_STUDIO_IMAGE_PROVIDER;
      else process.env.NOX_STUDIO_IMAGE_PROVIDER = prevProvider;
    }
  });

  it.each([
    ['http://127.0.0.1:7860', true],
    ['http://localhost:8188', true],
    ['http://[::1]:7860', true],
    ['https://cloud.example.com', false],
    ['http://192.168.0.10:7860', false],
    ['http://10.0.0.1:7860', false],
    ['http://169.254.169.254/latest', false],
    ['file:///tmp/worker', false],
  ])('loopback_validator checks %s -> valid=%s', (url, valid) => {
    if (valid) {
      expect(() => validateLoopbackWorkerUrl(url, 'TEST')).not.toThrow();
    } else {
      expect(() => validateLoopbackWorkerUrl(url, 'TEST')).toThrow(SecurityError);
    }
  });

  it.each(['markdown', 'html', 'txt'] as const)(
    'DocumentWorkerAdapter executes 100%% offline native for format "%s"',
    async (format) => {
      const doc = new DocumentWorkerAdapter();
      expect(doc.mode).toBe('offline_native');
      const runner = new StudioWorkerRunner({
        adapters: {
          document: doc,
          image: new ImageWorkerAdapter({}),
          audio: new AudioWorkerAdapter({}),
          video: new VideoWorkerAdapter({}),
          '3d': new ThreeDWorkerAdapter({}),
        },
        assetStore: new InMemoryStudioAssetStore(),
      });
      const job = await runner.submit('u1', `Render ${format}`, 'document', { format }, { privacyMode: 'local' });
      const settled = await runner.waitForJob('u1', job.id, 3000);
      expect(settled?.status).toBe('completed');
    },
  );

  it('rejects non-loopback local worker URLs on Audio, Video, Image, and 3D adapters', () => {
    expect(() => new ImageWorkerAdapter({ localUrl: 'http://192.168.1.2:7860' })).toThrow(SecurityError);
    expect(() => new AudioWorkerAdapter({ localUrl: 'http://10.0.0.2:8081' })).toThrow(SecurityError);
    expect(() => new VideoWorkerAdapter({ localUrl: 'https://remote.gpu/v1' })).toThrow(SecurityError);
    expect(() => new ThreeDWorkerAdapter({ localUrl: 'http://172.16.0.9:8090' })).toThrow(SecurityError);
  });

  it('completes sovereign_local Audio (TTS/STT) and 3D jobs over loopback in privacyMode "local"', async () => {
    const wavHeader = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'binary');
    const mockWorker = createServer((req, res) => {
      if (req.url?.includes('/v1/audio/speech')) {
        res.writeHead(200, { 'Content-Type': 'audio/wav' });
        res.end(wavHeader);
        return;
      }
      if (req.url?.includes('/v1/3d/generate')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ meshBase64: Buffer.from('solid nox\nendsolid nox').toString('base64'), format: 'stl' }));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => mockWorker.listen(0, '127.0.0.1', () => r()));
    servers.push(mockWorker);
    const port = (mockWorker.address() as { port: number }).port;
    const localUrl = `http://127.0.0.1:${port}`;

    const runner = new StudioWorkerRunner({
      adapters: {
        image: new ImageWorkerAdapter({}),
        audio: new AudioWorkerAdapter({ localUrl }),
        video: new VideoWorkerAdapter({}),
        '3d': new ThreeDWorkerAdapter({ localUrl }),
        document: new DocumentWorkerAdapter(),
      },
      assetStore: new InMemoryStudioAssetStore(),
    });

    const audioJob = await runner.submit('u1', 'Read status report', 'audio', undefined, { privacyMode: 'local' });
    const settledAudio = await runner.waitForJob('u1', audioJob.id, 3000);
    expect(settledAudio?.status).toBe('completed');

    const meshJob = await runner.submit('u1', 'Steel cube bracket', '3d', undefined, { privacyMode: 'local' });
    const settledMesh = await runner.waitForJob('u1', meshJob.id, 3000);
    expect(settledMesh?.status).toBe('completed');
  });
});
