import { ProviderNotConfiguredError } from '../types.js';
import type { StudioAdapter, StudioJob, AdapterLicenseInfo, StudioAdapterRunOptions } from '../types.js';
import { safeBinaryFetch } from '../safe_binary_fetch.js';

export class OpenAiCompatible3DAdapter implements StudioAdapter {
  readonly mediaType = '3d' as const;
  readonly license = 'MIT';
  readonly estimatedCostPerUnit = 0.2;
  readonly licenseInfo: AdapterLicenseInfo = {
    licenseId: 'MIT',
    commercialAllowed: true,
    attributionRequired: false,
    modelName: '3d-model',
  };

  private readEnv(key: string): string | undefined {
    return typeof process === 'object' && process.env ? process.env[key] : undefined;
  }

  get configured(): boolean {
    return !!(this.readEnv('NOX_3D_BASE_URL') && this.readEnv('NOX_3D_MODEL') && this.readEnv('NOX_3D_API_KEY'));
  }

  async generate(
    job: StudioJob,
    options?: StudioAdapterRunOptions,
  ): Promise<{ content: string | Uint8Array; mimeType?: string; cost?: number; license?: string }> {
    const baseUrl = this.readEnv('NOX_3D_BASE_URL');
    const model = this.readEnv('NOX_3D_MODEL');
    const apiKey = this.readEnv('NOX_3D_API_KEY');

    if (!this.configured || !baseUrl || !model || !apiKey) {
      throw new ProviderNotConfiguredError(
        '3d',
        'Set environment variables NOX_3D_BASE_URL, NOX_3D_MODEL, and NOX_3D_API_KEY to enable 3D asset generation.'
      );
    }

    if (options?.abortSignal?.aborted) {
      throw new Error('3D generation aborted.');
    }

    const prompt = job.prompt;
    const parameters = job.parameters ?? {};

    const fetchFn = options?.fetch ?? fetch;
    const pollIntervalMs = options?.pollIntervalMs ?? 2000;
    const timeoutMs = options?.timeoutMs ?? 300000;
    const startTime = Date.now();

    const submitResponse = await fetchFn(`${baseUrl}/v1/models/generations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        prompt,
        format: parameters.format ?? 'glb',
        ...(parameters.scale !== undefined ? { scale: parameters.scale } : {}),
      }),
      signal: options?.abortSignal,
    });

    if (options?.abortSignal?.aborted) {
      throw new Error('3D generation aborted.');
    }

    if (!submitResponse.ok) {
      const errBody = await submitResponse.text();
      throw new Error(`3D submission failed: ${submitResponse.status} ${errBody}`);
    }

    const submitData = (await submitResponse.json()) as any;
    const jobId = submitData?.id ?? submitData?.job_id ?? submitData?.data?.[0]?.id;
    if (!jobId) {
      throw new Error('No job ID in 3D submission response.');
    }

    options?.onProgress?.(10);

    const pollUrl = `${baseUrl}/v1/models/${jobId}`;
    let completed = false;
    let modelUrl: string | undefined;
    let modelBase64: string | undefined;

    while (!completed && Date.now() - startTime < timeoutMs) {
      if (options?.abortSignal?.aborted) {
        throw new Error('3D generation aborted.');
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
        throw new Error(`3D poll failed: ${pollResponse.status} ${errBody}`);
      }

      const pollData = (await pollResponse.json()) as any;
      const status = pollData?.status ?? pollData?.state ?? pollData?.data?.[0]?.status;

      if (status === 'completed' || status === 'succeeded' || status === 'success') {
        modelUrl = pollData?.url ?? pollData?.data?.[0]?.url ?? pollData?.download_url;
        modelBase64 = pollData?.b64_json ?? pollData?.data?.[0]?.b64_json;
        completed = true;
        break;
      }

      if (status === 'failed' || status === 'error') {
        throw new Error(`3D generation failed: ${pollData?.error ?? 'unknown error'}`);
      }

      options?.onProgress?.(Math.min(10 + Math.floor((Date.now() - startTime) / (timeoutMs / 80)), 85));
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }

    if (!completed) {
      throw new Error('3D generation timed out.');
    }

    options?.onProgress?.(90);

    if (modelBase64) {
      const binaryStr = atob(modelBase64);
      const bytes = new Uint8Array(binaryStr.length);
      for (let i = 0; i < binaryStr.length; i++) {
        bytes[i] = binaryStr.charCodeAt(i);
      }
      return {
        content: bytes,
        mimeType: 'model/gltf-binary',
        cost: this.estimatedCostPerUnit,
        license: this.license,
      };
    }

    if (!modelUrl) {
      throw new Error('3D generation completed but no URL or data provided.');
    }

    const result = await safeBinaryFetch(modelUrl, {
      signal: options?.abortSignal,
      httpTransport: options?.fetch
        ? (url, init) => options.fetch!(url, init)
        : undefined,
    });

    return {
      content: result.data,
      mimeType: result.contentType.split(';')[0]?.trim() || 'model/gltf-binary',
      cost: this.estimatedCostPerUnit,
      license: this.license,
    };
  }
}

export const Studio3DAdapter = OpenAiCompatible3DAdapter;
export const defaultStudio3DAdapter = new OpenAiCompatible3DAdapter();