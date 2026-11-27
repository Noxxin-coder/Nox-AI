import { ProviderNotConfiguredError } from '../types.js';
import type { StudioAdapter, StudioJob, AdapterLicenseInfo } from '../types.js';

export class AudioStudioAdapter implements StudioAdapter {
  readonly mediaType = 'audio' as const;
  readonly license = 'Apache-2.0';
  readonly estimatedCostPerUnit = 0.01;
  readonly licenseInfo: import('../types.js').AdapterLicenseInfo = {
    licenseId: 'Apache-2.0',
    commercialAllowed: true,
    attributionRequired: false,
    modelName: 'audio-model',
  };

  private readEnv(key: string): string | undefined {
    return typeof process === 'object' && process.env ? process.env[key] : undefined;
  }

  get configured(): boolean {
    return !!(this.readEnv('NOX_AUDIO_BASE_URL') && this.readEnv('NOX_AUDIO_MODEL') && this.readEnv('NOX_AUDIO_API_KEY'));
  }

  async generate(
    job: StudioJob,
    options?: { abortSignal?: AbortSignal; assetStore?: import('../asset_store.js').StudioAssetStore; fetch?: typeof fetch },
  ): Promise<{ content: string | Uint8Array; mimeType?: string; cost?: number; license?: string }> {
    const baseUrl = this.readEnv('NOX_AUDIO_BASE_URL');
    const model = this.readEnv('NOX_AUDIO_MODEL');
    const apiKey = this.readEnv('NOX_AUDIO_API_KEY');

    if (!this.configured) {
      throw new ProviderNotConfiguredError(
        'audio',
        'Set environment variables NOX_AUDIO_BASE_URL, NOX_AUDIO_MODEL, and NOX_AUDIO_API_KEY to enable audio generation.'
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