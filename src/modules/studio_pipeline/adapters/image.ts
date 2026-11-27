import { ProviderNotConfiguredError } from '../types.js';
import type { StudioAdapter, StudioJob, AdapterLicenseInfo, StudioAdapterRunOptions } from '../types.js';
import { safeBinaryFetch } from '../safe_binary_fetch.js';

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

  private readEnv(key: string): string | undefined {
    return typeof process === 'object' && process.env ? process.env[key] : undefined;
  }

  get configured(): boolean {
    const baseUrl = this.readEnv('NOX_IMAGE_BASE_URL') || this.readEnv('OPENIMAGERY_BASE_URL');
    const model = this.readEnv('NOX_IMAGE_MODEL') || this.readEnv('IMAGE_MODEL');
    const apiKey = this.readEnv('NOX_IMAGE_API_KEY') || this.readEnv('IMAGE_API_KEY');
    return !!(baseUrl && model && apiKey);
  }

  async generate(
    job: StudioJob,
    options?: StudioAdapterRunOptions,
  ): Promise<{ content: string | Uint8Array; mimeType?: string; cost?: number; license?: string }> {
    const baseUrl = this.readEnv('NOX_IMAGE_BASE_URL') || this.readEnv('OPENIMAGERY_BASE_URL');
    const model = this.readEnv('NOX_IMAGE_MODEL') || this.readEnv('IMAGE_MODEL');
    const apiKey = this.readEnv('NOX_IMAGE_API_KEY') || this.readEnv('IMAGE_API_KEY');

    if (!this.configured || !baseUrl || !model || !apiKey) {
      throw new ProviderNotConfiguredError(
        'image',
        'Set environment variables NOX_IMAGE_BASE_URL, NOX_IMAGE_MODEL, and NOX_IMAGE_API_KEY to enable image generation.'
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
