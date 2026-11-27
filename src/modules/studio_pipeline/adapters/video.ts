import { ProviderNotConfiguredError } from '../types.js';
import type { StudioAdapter, StudioJob, AdapterLicenseInfo, StudioAdapterRunOptions } from '../types.js';
import { safeBinaryFetch } from '../safe_binary_fetch.js';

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

  private readEnv(key: string): string | undefined {
    return typeof process === 'object' && process.env ? process.env[key] : undefined;
  }

  get configured(): boolean {
    return !!(this.readEnv('NOX_VIDEO_BASE_URL') && this.readEnv('NOX_VIDEO_MODEL') && this.readEnv('NOX_VIDEO_API_KEY'));
  }

  async generate(
    job: StudioJob,
    options?: StudioAdapterRunOptions,
  ): Promise<{ content: string | Uint8Array; mimeType?: string; cost?: number; license?: string }> {
    const baseUrl = this.readEnv('NOX_VIDEO_BASE_URL');
    const model = this.readEnv('NOX_VIDEO_MODEL');
    const apiKey = this.readEnv('NOX_VIDEO_API_KEY');

    if (!this.configured || !baseUrl || !model || !apiKey) {
      throw new ProviderNotConfiguredError(
        'video',
        'Set environment variables NOX_VIDEO_BASE_URL, NOX_VIDEO_MODEL, and NOX_VIDEO_API_KEY to enable video generation.'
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