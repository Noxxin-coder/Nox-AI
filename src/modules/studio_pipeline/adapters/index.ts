import type { StudioAdapter, MediaType } from '../types.js';
import { ImageStudioAdapter } from './image.js';
import { VideoStudioAdapter } from './video.js';
import { AudioStudioAdapter } from './audio.js';
import { Studio3DAdapter } from './3d.js';
import { DocumentStudioAdapter } from './document.js';

export interface AdapterFactoryOptions {
  readonly configuredAdapters?: Record<MediaType, StudioAdapter>;
}

export function createStudioAdapterFactory(options: AdapterFactoryOptions = {}): {
  readonly [M in MediaType]: StudioAdapter;
} {
  const c = options.configuredAdapters ?? ({} as Record<MediaType, StudioAdapter>);
  const adapters: Record<MediaType, StudioAdapter> = {
    image: c.image ?? new ImageStudioAdapter(),
    video: c.video ?? new VideoStudioAdapter(),
    audio: c.audio ?? new AudioStudioAdapter(),
    '3d': c['3d'] ?? new Studio3DAdapter(),
    document: c.document ?? new DocumentStudioAdapter(),
  };
  return adapters;
}

export function isAdapterConfigured(adapters: Record<MediaType, StudioAdapter>, mediaType: MediaType): boolean {
  const adapter = adapters[mediaType];
  return adapter !== undefined && adapter.license !== undefined && adapter.license !== 'UNCONFIGURED';
}

export { ImageStudioAdapter, VideoStudioAdapter, AudioStudioAdapter, Studio3DAdapter, DocumentStudioAdapter };
export { OpenAiCompatibleVideoAdapter, defaultVideoStudioAdapter } from './video.js';
export { OpenAiCompatible3DAdapter, defaultStudio3DAdapter } from './3d.js';
