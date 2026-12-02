import type { HardwareProfile } from './hardware_profiler.js';

export type ModelRole = 'general' | 'coding' | 'reasoning' | 'embedding';
export type ModelFit = 'optimal_gpu' | 'partial_offload' | 'cpu_only' | 'incompatible';
export type SuggestedRuntime = 'ollama' | 'llama.cpp';
export type Quantization = 'Q4_K_M' | 'Q5_K_M' | 'Q8_0' | 'FP16';

export interface ModelCatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly paramsBillions: number;
  readonly roles: readonly ModelRole[];
  readonly suggestedRuntime: SuggestedRuntime;
  readonly minRamMb: number;
}

export interface ModelRecommendation {
  readonly modelId: string;
  readonly name: string;
  readonly paramsBillions: number;
  readonly roles: readonly ModelRole[];
  readonly fit: ModelFit;
  readonly recommendedQuantization: Quantization;
  readonly estimatedVramMb: number;
  readonly estimatedRamMb: number;
  readonly reason: string;
  readonly suggestedRuntime: SuggestedRuntime;
}

export interface RecommenderOptions {
  readonly contextLength?: number;
}

// Bytes per parameter for each quantization tier (approximate, includes overhead).
const BYTES_PER_PARAM: Record<Quantization, number> = {
  FP16: 2.0,
  Q8_0: 1.06,
  Q5_K_M: 0.68,
  Q4_K_M: 0.59,
};

// Order from highest quality to smallest footprint.
const QUANT_ORDER: readonly Quantization[] = ['FP16', 'Q8_0', 'Q5_K_M', 'Q4_K_M'];

const BYTES_PER_MB = 1024 * 1024;
const PARAMS_PER_BILLION = 1_000_000_000;

export const MODEL_CATALOG: readonly ModelCatalogEntry[] = [
  { id: 'llama-3.2-3b', name: 'Llama 3.2 3B', paramsBillions: 3.2, roles: ['general'], suggestedRuntime: 'ollama', minRamMb: 2048 },
  { id: 'qwen2.5-7b', name: 'Qwen 2.5 7B', paramsBillions: 7.6, roles: ['general', 'coding'], suggestedRuntime: 'ollama', minRamMb: 4096 },
  { id: 'llama-3.1-8b', name: 'Llama 3.1 8B', paramsBillions: 8.0, roles: ['general'], suggestedRuntime: 'ollama', minRamMb: 4096 },
  { id: 'deepseek-coder-6.7b', name: 'DeepSeek Coder 6.7B', paramsBillions: 6.7, roles: ['coding'], suggestedRuntime: 'llama.cpp', minRamMb: 4096 },
  { id: 'qwen2.5-coder-7b', name: 'Qwen 2.5 Coder 7B', paramsBillions: 7.6, roles: ['coding'], suggestedRuntime: 'ollama', minRamMb: 4096 },
  { id: 'phi-4-14b', name: 'Phi 4 14B', paramsBillions: 14.7, roles: ['reasoning', 'general'], suggestedRuntime: 'llama.cpp', minRamMb: 8192 },
  { id: 'qwen2.5-14b', name: 'Qwen 2.5 14B', paramsBillions: 14.7, roles: ['reasoning', 'coding'], suggestedRuntime: 'llama.cpp', minRamMb: 8192 },
  { id: 'qwen2.5-32b', name: 'Qwen 2.5 32B', paramsBillions: 32.5, roles: ['reasoning', 'coding'], suggestedRuntime: 'llama.cpp', minRamMb: 16384 },
  { id: 'llama-3.3-70b', name: 'Llama 3.3 70B', paramsBillions: 70.6, roles: ['reasoning', 'general'], suggestedRuntime: 'llama.cpp', minRamMb: 32768 },
  { id: 'nomic-embed-text', name: 'Nomic Embed Text', paramsBillions: 0.137, roles: ['embedding'], suggestedRuntime: 'ollama', minRamMb: 512 },
];

export class ModelRecommender {
  async recommend(profile: HardwareProfile, options: RecommenderOptions = {}): Promise<ModelRecommendation[]> {
    const contextLength = options.contextLength ?? 8192;
    return MODEL_CATALOG.map((entry) => this.classify(entry, profile, contextLength));
  }

  classify(entry: ModelCatalogEntry, profile: HardwareProfile, contextLength: number): ModelRecommendation {
    const totalVramMb = profile.gpus.reduce((sum, g) => sum + g.totalVramMb, 0);
    const freeVramMb = profile.gpus.reduce((sum, g) => sum + g.freeVramMb, 0);
    const hasGpu = profile.gpus.length > 0 && totalVramMb > 0;

    let recommendedQuantization: Quantization = 'Q4_K_M';
    let estimatedVramMb = 0;
    let estimatedRamMb = 0;

    if (!hasGpu) {
      // CPU-only: always use the smallest footprint quantization.
      const estimate = this.estimate(entry, 'Q4_K_M', contextLength);
      recommendedQuantization = 'Q4_K_M';
      estimatedVramMb = estimate.estimatedVramMb;
      estimatedRamMb = estimate.estimatedRamMb;
    } else {
      for (const quant of QUANT_ORDER) {
        const estimate = this.estimate(entry, quant, contextLength);
        recommendedQuantization = quant;
        estimatedVramMb = estimate.estimatedVramMb;
        estimatedRamMb = estimate.estimatedRamMb;
        if (estimate.estimatedVramMb <= freeVramMb * 0.9) break;
      }
    }

    const { fit, reason } = this.classifyFit({
      hasGpu,
      totalVramMb,
      freeVramMb,
      totalRamMb: profile.totalRamMb,
      estimatedVramMb,
      estimatedRamMb,
      minRamMb: entry.minRamMb,
    });

    return {
      modelId: entry.id,
      name: entry.name,
      paramsBillions: entry.paramsBillions,
      roles: entry.roles,
      fit,
      recommendedQuantization,
      estimatedVramMb,
      estimatedRamMb,
      reason,
      suggestedRuntime: entry.suggestedRuntime,
    };
  }

  private estimate(entry: ModelCatalogEntry, quant: Quantization, contextLength: number): { estimatedVramMb: number; estimatedRamMb: number } {
    const weightsMb = (entry.paramsBillions * PARAMS_PER_BILLION * BYTES_PER_PARAM[quant]) / BYTES_PER_MB;
    const kvCacheMb = entry.paramsBillions * (contextLength / 1024) * 24;
    const subtotal = weightsMb + kvCacheMb;
    const headroom = subtotal * 0.15;
    const total = Math.round(subtotal + headroom);
    return { estimatedVramMb: total, estimatedRamMb: total };
  }

  private classifyFit(input: {
    hasGpu: boolean;
    totalVramMb: number;
    freeVramMb: number;
    totalRamMb: number;
    estimatedVramMb: number;
    estimatedRamMb: number;
    minRamMb: number;
  }): { fit: ModelFit; reason: string } {
    const { hasGpu, totalVramMb, freeVramMb, totalRamMb, estimatedVramMb, estimatedRamMb, minRamMb } = input;

    if (!hasGpu) {
      if (estimatedRamMb <= totalRamMb * 0.8 && totalRamMb >= minRamMb) {
        return { fit: 'cpu_only', reason: `No GPU detected; fits in ${totalRamMb} MB system RAM.` };
      }
      return { fit: 'incompatible', reason: `No GPU and insufficient RAM (${totalRamMb} MB < ${minRamMb} MB minimum).` };
    }

    if (estimatedVramMb <= freeVramMb * 0.9) {
      return { fit: 'optimal_gpu', reason: `Fits entirely in ${freeVramMb} MB free VRAM.` };
    }
    if (estimatedVramMb <= totalVramMb) {
      return { fit: 'partial_offload', reason: `Requires partial CPU offload (${estimatedVramMb} MB > ${freeVramMb} MB free of ${totalVramMb} MB VRAM).` };
    }
    if (estimatedRamMb <= totalRamMb * 0.8 && totalRamMb >= minRamMb) {
      return { fit: 'cpu_only', reason: `Exceeds VRAM (${totalVramMb} MB); runs on CPU with ${totalRamMb} MB RAM.` };
    }
    return { fit: 'incompatible', reason: `Exceeds both VRAM (${totalVramMb} MB) and usable RAM.` };
  }
}