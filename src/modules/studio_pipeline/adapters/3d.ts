import { ProviderNotConfiguredError } from '../types.js';
import type { StudioAdapter, StudioAdapterMode, StudioJob, AdapterLicenseInfo, StudioAdapterRunOptions } from '../types.js';
import { safeBinaryFetch } from '../safe_binary_fetch.js';
import { assertLoopbackWorkerUrl } from '../loopback_validator.js';

export interface ThreeDWorkerOptions {
  readonly localUrl?: string;
  readonly provider?: string;
  readonly baseUrl?: string;
  readonly model?: string;
  readonly apiKey?: string;
}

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
  private readonly explicitLocalUrl?: string;
  private readonly explicitProvider?: string;
  private readonly explicitBaseUrl?: string;
  private readonly explicitModel?: string;
  private readonly explicitApiKey?: string;

  constructor(options: ThreeDWorkerOptions = {}) {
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
    const raw = this.readEnv('NOX_3D_LOCAL_URL');
    return raw?.trim() ? assertLoopbackWorkerUrl(raw.trim(), 'NOX_3D_LOCAL_URL') : undefined;
  }

  private resolveCloudConfig(): { baseUrl?: string; model?: string; apiKey?: string } {
    const provider = this.explicitProvider || this.readEnv('NOX_STUDIO_3D_PROVIDER');
    const apiKey = this.explicitApiKey || this.readEnv('NOX_3D_API_KEY') || (provider ? this.readEnv('OPENAI_API_KEY') : undefined);
    const baseUrl = this.explicitBaseUrl || this.readEnv('NOX_3D_BASE_URL') || (provider === 'openai' ? 'https://api.openai.com' : undefined);
    const model = this.explicitModel || this.readEnv('NOX_3D_MODEL') || (provider === 'openai' ? 'shap-e' : undefined);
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
      if (options?.abortSignal?.aborted) throw new Error('3D generation aborted.');
      const fetchFn = options?.fetch ?? fetch;
      let response = await fetchFn(`${localUrl}/v1/3d/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'blender-bridge', prompt: job.prompt, format: job.parameters?.format ?? 'glb' }),
        signal: options?.abortSignal,
      });
      if (response.status === 404) {
        response = await fetchFn(`${localUrl}/v1/models/generations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'blender-bridge', prompt: job.prompt, format: job.parameters?.format ?? 'glb' }),
          signal: options?.abortSignal,
        });
      }
      if (!response.ok) {
        throw new Error(`Local Blender 3D bridge failed: ${response.status} ${await response.text()}`);
      }
      const data = (await response.json()) as { meshBase64?: string; format?: string; b64_json?: string; data?: Array<{ b64_json?: string }> };
      const b64 = data.meshBase64 ?? data.b64_json ?? data.data?.[0]?.b64_json;
      if (!b64) throw new Error('No GLB payload returned by local Blender 3D bridge.');
      const mimeType = data.format === 'stl' ? 'model/stl' : 'model/gltf-binary';
      return {
        content: new Uint8Array(Buffer.from(b64, 'base64')),
        mimeType,
        cost: 0,
        license: 'GPL-3.0 (Local Blender Bridge)',
      };
    }

    const { baseUrl, model, apiKey } = this.resolveCloudConfig();

    if (!baseUrl || !model || !apiKey) {
      throw new ProviderNotConfiguredError(
        '3d',
        'Set NOX_3D_LOCAL_URL (loopback Blender bridge) for sovereign local mode, or NOX_3D_BASE_URL, NOX_3D_MODEL, and NOX_3D_API_KEY for cloud.',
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