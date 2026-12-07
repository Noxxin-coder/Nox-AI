import { ProviderNotConfiguredError } from '../types.js';
import type { StudioAdapter, StudioAdapterMode, StudioJob, AdapterLicenseInfo, StudioAdapterRunOptions } from '../types.js';
import { safeBinaryFetch } from '../safe_binary_fetch.js';
import { assertLoopbackWorkerUrl } from '../loopback_validator.js';

export interface ImageWorkerOptions {
  readonly localUrl?: string;
  readonly provider?: string;
  readonly baseUrl?: string;
  readonly model?: string;
  readonly apiKey?: string;
}

export class ImageStudioAdapter implements StudioAdapter {
  readonly mediaType = 'image' as const;
  readonly license = 'Commercial-Capped';
  readonly estimatedCostPerUnit = 0.05;
  readonly licenseInfo: AdapterLicenseInfo = {
    licenseId: 'Commercial-Capped',
    commercialAllowed: true,
    revenueCapUsd: 10000,
    attributionRequired: true,
    modelName: 'image-model',
  };
  private readonly explicitLocalUrl?: string;
  private readonly explicitProvider?: string;
  private readonly explicitBaseUrl?: string;
  private readonly explicitModel?: string;
  private readonly explicitApiKey?: string;

  constructor(options: ImageWorkerOptions = {}) {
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
    const raw = this.readEnv('NOX_IMAGE_LOCAL_URL') || this.readEnv('NOX_SD_SERVER_URL');
    return raw?.trim() ? assertLoopbackWorkerUrl(raw.trim(), 'NOX_IMAGE_LOCAL_URL') : undefined;
  }

  private resolveCloudConfig(): { baseUrl?: string; model?: string; apiKey?: string } {
    const provider = this.explicitProvider || this.readEnv('NOX_STUDIO_IMAGE_PROVIDER');
    const apiKey =
      this.explicitApiKey
      || this.readEnv('NOX_IMAGE_API_KEY')
      || this.readEnv('IMAGE_API_KEY')
      || (provider ? this.readEnv('OPENAI_API_KEY') : undefined);
    const baseUrl =
      this.explicitBaseUrl
      || this.readEnv('NOX_IMAGE_BASE_URL')
      || this.readEnv('OPENIMAGERY_BASE_URL')
      || (provider === 'openai' ? 'https://api.openai.com' : undefined);
    const model =
      this.explicitModel
      || this.readEnv('NOX_IMAGE_MODEL')
      || this.readEnv('IMAGE_MODEL')
      || (provider === 'openai' ? 'dall-e-3' : undefined);
    return { baseUrl, model, apiKey };
  }

  get mode(): StudioAdapterMode {
    if (this.localWorkerUrl) {
      return 'sovereign_local';
    }
    const cloud = this.resolveCloudConfig();
    if (cloud.baseUrl && cloud.model && cloud.apiKey) return 'cloud_api';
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
      if (options?.abortSignal?.aborted) throw new Error('Image generation aborted.');
      const fetchFn = options?.fetch ?? fetch;
      const parameters = job.parameters ?? {};
      let response = await fetchFn(`${localUrl}/sdapi/v1/txt2img`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: job.prompt,
          width: parameters.width ?? 512,
          height: parameters.height ?? 512,
        }),
        signal: options?.abortSignal,
      });
      if (response.status === 404) {
        response = await fetchFn(`${localUrl}/v1/images/generations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: this.readEnv('NOX_IMAGE_LOCAL_MODEL') ?? 'sd-server',
            prompt: job.prompt,
            size: parameters.size ?? '512x512',
            response_format: 'b64_json',
          }),
          signal: options?.abortSignal,
        });
      }
      if (!response.ok) {
        throw new Error(`Local sd-server image generation failed: ${response.status} ${await response.text()}`);
      }
      const data = (await response.json()) as { images?: string[]; data?: Array<{ b64_json?: string }> };
      const base64 = data?.images?.[0] ?? data?.data?.[0]?.b64_json;
      if (!base64) throw new Error('No base64 image data returned by local sd-server.');
      return {
        content: new Uint8Array(Buffer.from(base64, 'base64')),
        mimeType: 'image/png',
        cost: 0,
        license: 'MIT (Sovereign Local)',
      };
    }

    const { baseUrl, model, apiKey } = this.resolveCloudConfig();

    if (!baseUrl || !model || !apiKey) {
      throw new ProviderNotConfiguredError(
        'image',
        'Set NOX_IMAGE_LOCAL_URL (loopback sd-server) for sovereign local mode, or NOX_IMAGE_BASE_URL, NOX_IMAGE_MODEL, and NOX_IMAGE_API_KEY for cloud.',
      );
    }

    if (options?.abortSignal?.aborted) {
      throw new Error('Image generation aborted.');
    }

    const prompt = job.prompt;
    const parameters = job.parameters ?? {};
    const responseFormat = parameters.format ?? 'b64_json';

    const fetchFn = options?.fetch ?? fetch;
    const response = await fetchFn(`${baseUrl}/v1/images/generations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        prompt,
        size: parameters.size ?? '1024x1024',
        response_format: responseFormat,
        ...(responseFormat === 'url' ? {} : { n: 1 }),
      }),
      signal: options?.abortSignal,
    });

    if (options?.abortSignal?.aborted) {
      throw new Error('Image generation aborted.');
    }

    if (!response.ok) {
      const errBody = await response.text();
      throw new Error(`Image generation failed: ${response.status} ${errBody}`);
    }

    const data = (await response.json()) as any;

    if (responseFormat === 'b64_json') {
      const base64 = data?.data?.[0]?.b64_json as string | undefined;
      if (!base64) {
        throw new Error('No base64 image data in response.');
      }
      const binaryStr = atob(base64);
      const bytes = new Uint8Array(binaryStr.length);
      for (let i = 0; i < binaryStr.length; i++) {
        bytes[i] = binaryStr.charCodeAt(i);
      }
      return { content: bytes, mimeType: 'image/png', cost: this.estimatedCostPerUnit, license: this.license };
    }

    if (responseFormat === 'url') {
      const imageUrl = data?.data?.[0]?.url as string | undefined;
      if (!imageUrl) {
        throw new Error('No image URL in response.');
      }
      const result = await safeBinaryFetch(imageUrl, { signal: options?.abortSignal });
      return {
        content: result.data,
        mimeType: result.contentType.split(';')[0]?.trim() || 'image/png',
        cost: this.estimatedCostPerUnit,
        license: this.license,
      };
    }

    throw new Error(`Unsupported response_format: ${responseFormat}`);
  }
}

export const defaultImageStudioAdapter = new ImageStudioAdapter();
