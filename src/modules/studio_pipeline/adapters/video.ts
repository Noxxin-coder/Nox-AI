import { ProviderNotConfiguredError } from '../types.js';
import type { StudioAdapter, StudioAdapterMode, StudioJob, AdapterLicenseInfo, StudioAdapterRunOptions } from '../types.js';
import { safeBinaryFetch } from '../safe_binary_fetch.js';
import { assertLoopbackWorkerUrl } from '../loopback_validator.js';

export interface VideoWorkerOptions {
  readonly localUrl?: string;
  readonly provider?: string;
  readonly baseUrl?: string;
  readonly model?: string;
  readonly apiKey?: string;
}

export class OpenAiCompatibleVideoAdapter implements StudioAdapter {
  readonly mediaType = 'video' as const;
  readonly license = 'Commercial-Capped';
  readonly estimatedCostPerUnit = 0.4;
  readonly licenseInfo: AdapterLicenseInfo = {
    licenseId: 'Commercial-Capped',
    commercialAllowed: true,
    revenueCapUsd: 50000,
    attributionRequired: true,
    modelName: 'video-model',
  };
  private readonly explicitLocalUrl?: string;
  private readonly explicitProvider?: string;
  private readonly explicitBaseUrl?: string;
  private readonly explicitModel?: string;
  private readonly explicitApiKey?: string;

  constructor(options: VideoWorkerOptions = {}) {
    if (options.localUrl?.trim()) {
      this.explicitLocalUrl = assertLoopbackWorkerUrl(options.localUrl.trim(), 'localUrl');
    }
    this.explicitProvider = options.provider?.trim();
    this.explicitBaseUrl = options.baseUrl?.trim();
    this.explicitModel = options.model?.trim();
    this.explicitApiKey = options.apiKey?.trim();
  }

  private readEnv(key: string): string | undefined {
    return typeof process === 'object' && process.env ? process.env[key] : undefined;
  }

  private get localWorkerUrl(): string | undefined {
    if (this.explicitLocalUrl) return this.explicitLocalUrl;
    const raw = this.readEnv('NOX_VIDEO_LOCAL_URL');
    return raw?.trim() ? assertLoopbackWorkerUrl(raw.trim(), 'NOX_VIDEO_LOCAL_URL') : undefined;
  }

  private resolveCloudConfig(): { baseUrl?: string; model?: string; apiKey?: string } {
    const provider = this.explicitProvider || this.readEnv('NOX_STUDIO_VIDEO_PROVIDER');
    const apiKey = this.explicitApiKey || this.readEnv('NOX_VIDEO_API_KEY') || (provider ? this.readEnv('OPENAI_API_KEY') : undefined);
    const baseUrl = this.explicitBaseUrl || this.readEnv('NOX_VIDEO_BASE_URL') || (provider === 'openai' ? 'https://api.openai.com' : undefined);
    const model = this.explicitModel || this.readEnv('NOX_VIDEO_MODEL') || (provider === 'openai' ? 'sora-1' : undefined);
    return { baseUrl, model, apiKey };
  }

  get mode(): StudioAdapterMode {
    if (this.localWorkerUrl) {
      return 'sovereign_local';
    }
    const cloud = this.resolveCloudConfig();
    if (cloud.baseUrl && cloud.model && cloud.apiKey) {
      return 'cloud_api';
    }
    return 'not_running';
  }

  get configured(): boolean {
    return this.mode !== 'not_running';
  }

  async generate(
    job: StudioJob,
    options?: StudioAdapterRunOptions,
  ): Promise<{ content: string | Uint8Array; mimeType?: string; cost?: number; license?: string }> {
    const localUrl = this.localWorkerUrl;
    if (localUrl) {
      assertLoopbackWorkerUrl(localUrl);
      if (options?.abortSignal?.aborted) throw new Error('Video generation aborted.');
      const fetchFn = options?.fetch ?? fetch;
      const response = await fetchFn(`${localUrl}/v1/videos/generations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'sd-server-video', prompt: job.prompt, duration: job.parameters?.duration ?? 4 }),
        signal: options?.abortSignal,
      });
      if (!response.ok) {
        throw new Error(`Local sd-server video worker failed: ${response.status} ${await response.text()}`);
      }
      const data = (await response.json()) as { b64_json?: string; data?: Array<{ b64_json?: string }> };
      const b64 = data.b64_json ?? data.data?.[0]?.b64_json;
      if (!b64) throw new Error('No base64 video data returned by local sd-server worker.');
      return {
        content: new Uint8Array(Buffer.from(b64, 'base64')),
        mimeType: 'video/mp4',
        cost: 0,
        license: 'MIT (Sovereign Local)',
      };
    }

    const { baseUrl, model, apiKey } = this.resolveCloudConfig();

    if (!baseUrl || !model || !apiKey) {
      throw new ProviderNotConfiguredError(
        'video',
        'Set NOX_VIDEO_LOCAL_URL (loopback sd-server) for sovereign local mode, or NOX_VIDEO_BASE_URL, NOX_VIDEO_MODEL, and NOX_VIDEO_API_KEY for cloud.',
      );
    }

    if (options?.abortSignal?.aborted) {
      throw new Error('Video generation aborted.');
    }

    const prompt = job.prompt;
    const parameters = job.parameters ?? {};

    const fetchFn = options?.fetch ?? fetch;
    const pollIntervalMs = options?.pollIntervalMs ?? 2000;
    const timeoutMs = options?.timeoutMs ?? 300000;
    const startTime = Date.now();

    const submitResponse = await fetchFn(`${baseUrl}/v1/videos/generations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        prompt,
        duration: parameters.duration ?? 5,
        size: parameters.size ?? '720p',
        fps: parameters.fps ?? 24,
        response_format: 'url',
      }),
      signal: options?.abortSignal,
    });

    if (options?.abortSignal?.aborted) {
      throw new Error('Video generation aborted.');
    }

    if (!submitResponse.ok) {
      const errBody = await submitResponse.text();
      throw new Error(`Video submission failed: ${submitResponse.status} ${errBody}`);
    }

    const submitData = (await submitResponse.json()) as any;
    const jobId = submitData?.id ?? submitData?.job_id ?? submitData?.data?.[0]?.id;
    if (!jobId) {
      throw new Error('No job ID in video submission response.');
    }

    options?.onProgress?.(10);

    const pollUrl = `${baseUrl}/v1/videos/${jobId}`;
    let completed = false;
    let videoUrl: string | undefined;
    let videoBase64: string | undefined;

    while (!completed && Date.now() - startTime < timeoutMs) {
      if (options?.abortSignal?.aborted) {
        throw new Error('Video generation aborted.');
      }

      const pollResponse = await fetchFn(pollUrl, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
        },
        signal: options?.abortSignal,
      });

      if (!pollResponse.ok) {
        const errBody = await pollResponse.text();
        throw new Error(`Video poll failed: ${pollResponse.status} ${errBody}`);
      }

      const pollData = (await pollResponse.json()) as any;
      const status = pollData?.status ?? pollData?.state ?? pollData?.data?.[0]?.status;

      if (status === 'completed' || status === 'succeeded' || status === 'success') {
        videoUrl = pollData?.url ?? pollData?.data?.[0]?.url ?? pollData?.output_url;
        videoBase64 = pollData?.b64_json ?? pollData?.data?.[0]?.b64_json;
        completed = true;
        break;
      }

      if (status === 'failed' || status === 'error') {
        throw new Error(`Video generation failed: ${pollData?.error ?? 'unknown error'}`);
      }

      options?.onProgress?.(Math.min(10 + Math.floor((Date.now() - startTime) / (timeoutMs / 80)), 85));
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }

    if (!completed) {
      throw new Error('Video generation timed out.');
    }

    options?.onProgress?.(90);

    if (videoBase64) {
      const binaryStr = atob(videoBase64);
      const bytes = new Uint8Array(binaryStr.length);
      for (let i = 0; i < binaryStr.length; i++) {
        bytes[i] = binaryStr.charCodeAt(i);
      }
      return {
        content: bytes,
        mimeType: 'video/mp4',
        cost: this.estimatedCostPerUnit,
        license: this.license,
      };
    }

    if (!videoUrl) {
      throw new Error('Video generation completed but no URL or data provided.');
    }

    const result = await safeBinaryFetch(videoUrl, {
      signal: options?.abortSignal,
      httpTransport: options?.fetch
        ? (url, init) => options.fetch!(url, init)
        : undefined,
    });

    return {
      content: result.data,
      mimeType: result.contentType.split(';')[0]?.trim() || 'video/mp4',
      cost: this.estimatedCostPerUnit,
      license: this.license,
    };
  }
}

export const VideoStudioAdapter = OpenAiCompatibleVideoAdapter;
export const defaultVideoStudioAdapter = new OpenAiCompatibleVideoAdapter();