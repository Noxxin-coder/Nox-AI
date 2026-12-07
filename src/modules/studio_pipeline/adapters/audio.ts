import { ProviderNotConfiguredError } from '../types.js';
import type { StudioAdapter, StudioAdapterMode, StudioJob, AdapterLicenseInfo } from '../types.js';
import { assertLoopbackWorkerUrl } from '../loopback_validator.js';

export interface AudioWorkerOptions {
  readonly localUrl?: string;
  readonly provider?: string;
  readonly baseUrl?: string;
  readonly model?: string;
  readonly apiKey?: string;
}

export class AudioStudioAdapter implements StudioAdapter {
  readonly mediaType = 'audio' as const;
  readonly license = 'Apache-2.0';
  readonly estimatedCostPerUnit = 0.01;
  readonly licenseInfo: AdapterLicenseInfo = {
    licenseId: 'Apache-2.0',
    commercialAllowed: true,
    attributionRequired: false,
    modelName: 'audio-model',
  };
  private readonly explicitLocalUrl?: string;
  private readonly explicitProvider?: string;
  private readonly explicitBaseUrl?: string;
  private readonly explicitModel?: string;
  private readonly explicitApiKey?: string;

  constructor(options: AudioWorkerOptions = {}) {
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
    const raw = this.readEnv('NOX_AUDIO_LOCAL_URL');
    return raw?.trim() ? assertLoopbackWorkerUrl(raw.trim(), 'NOX_AUDIO_LOCAL_URL') : undefined;
  }

  private resolveCloudConfig(): { baseUrl?: string; model?: string; apiKey?: string } {
    const provider = this.explicitProvider || this.readEnv('NOX_STUDIO_AUDIO_PROVIDER');
    const apiKey = this.explicitApiKey || this.readEnv('NOX_AUDIO_API_KEY') || (provider ? this.readEnv('OPENAI_API_KEY') : undefined);
    const baseUrl = this.explicitBaseUrl || this.readEnv('NOX_AUDIO_BASE_URL') || (provider === 'openai' ? 'https://api.openai.com' : undefined);
    const model = this.explicitModel || this.readEnv('NOX_AUDIO_MODEL') || (provider === 'openai' ? 'gpt-4o-mini-tts' : undefined);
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
    options?: { abortSignal?: AbortSignal; assetStore?: import('../asset_store.js').StudioAssetStore; fetch?: typeof fetch },
  ): Promise<{ content: string | Uint8Array; mimeType?: string; cost?: number; license?: string }> {
    const localUrl = this.localWorkerUrl;
    if (localUrl) {
      assertLoopbackWorkerUrl(localUrl);
      if (options?.abortSignal?.aborted) throw new Error('Audio generation aborted.');
      const task = (job.parameters?.task as 'tts' | 'asr') ?? 'tts';
      const fetchFn = options?.fetch ?? fetch;
      const endpoint = task === 'asr' ? `${localUrl}/v1/audio/transcriptions` : `${localUrl}/v1/audio/speech`;
      const response = await fetchFn(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          task === 'tts'
            ? { model: 'piper', input: job.prompt, voice: job.parameters?.voice ?? 'en_US-lessac-medium' }
            : { model: 'whisper-cli', audio: String(job.parameters?.audioContent ?? ''), language: job.parameters?.language },
        ),
        signal: options?.abortSignal,
      });
      if (!response.ok) {
        throw new Error(`Local audio worker failed: ${response.status} ${await response.text()}`);
      }
      if (task === 'asr') {
        const json = (await response.json()) as { text?: string; transcript?: string };
        const text = json.text ?? json.transcript;
        if (typeof text !== 'string') throw new Error('No transcript from local whisper-cli worker.');
        return { content: text, mimeType: 'text/plain', cost: 0, license: 'MIT (Sovereign Local)' };
      }
      const contentType = response.headers.get('content-type') ?? '';
      if (contentType.includes('application/json')) {
        const json = (await response.json()) as { audio_base64?: string };
        if (!json.audio_base64) throw new Error('No audio data from local piper worker.');
        return { content: new Uint8Array(Buffer.from(json.audio_base64, 'base64')), mimeType: 'audio/wav', cost: 0, license: 'MIT (Sovereign Local)' };
      }
      return { content: new Uint8Array(await response.arrayBuffer()), mimeType: 'audio/wav', cost: 0, license: 'MIT (Sovereign Local)' };
    }

    const { baseUrl, model, apiKey } = this.resolveCloudConfig();

    if (!baseUrl || !model || !apiKey) {
      throw new ProviderNotConfiguredError(
        'audio',
        'Set NOX_AUDIO_LOCAL_URL (loopback whisper-cli/piper) for sovereign local mode, or NOX_AUDIO_BASE_URL, NOX_AUDIO_MODEL, and NOX_AUDIO_API_KEY for cloud.',
      );
    }

    if (options?.abortSignal?.aborted) {
      throw new Error('Audio generation aborted.');
    }

    const task = (job.parameters?.task as 'tts' | 'asr') ?? 'tts';
    const payload: Record<string, unknown> = {
      model,
      ...(task === 'tts'
        ? { input: job.prompt, voice: job.parameters?.voice ?? 'alloy' }
        : { audio: String(job.parameters?.audioContent ?? ''), language: job.parameters?.language }),
    };

    const fetchFn = options?.fetch ?? fetch;
    const response = await fetchFn(`${baseUrl}/v1/audio/generations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
    });

    if (options?.abortSignal?.aborted) {
      throw new Error('Audio generation aborted.');
    }

    if (!response.ok) {
      const errBody = await response.text();
      throw new Error(`Audio generation failed: ${response.status} ${errBody}`);
    }

    const data = (await response.json()) as any;

    if (task === 'tts') {
      const audioBase64 = data.audio_base64 ?? data.output_audio?.base64;
      if (!audioBase64) {
        throw new Error('No audio data in response.');
      }
      const binaryStr = Buffer.from(String(audioBase64), 'base64').toString('binary');
      const bytes = new Uint8Array(binaryStr.length);
      for (let i = 0; i < binaryStr.length; i++) {
        bytes[i] = binaryStr.charCodeAt(i);
      }
      return { content: bytes, mimeType: 'audio/mpeg', cost: this.estimatedCostPerUnit, license: this.license };
    }

    if (task === 'asr') {
      const text = data['transcript'] ?? data['text'] ?? data['output']?.['text'];
      if (typeof text !== 'string') {
        throw new Error('No transcript in response.');
      }
      return { content: text, mimeType: 'text/plain', cost: this.estimatedCostPerUnit, license: this.license };
    }

    throw new Error(`Unsupported audio task: ${task}`);
  }
}

export const defaultAudioStudioAdapter = new AudioStudioAdapter();