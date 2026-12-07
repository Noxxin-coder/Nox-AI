export {
  HardwareProfiler,
  isLoopbackHostname,
  parseNvidiaSmiCsv,
  type HardwareProfile,
  type GpuInfo,
  type AccelerationBackend,
  type HardwareProbeDeps,
} from './hardware_profiler.js';

export {
  ModelRecommender,
  MODEL_CATALOG,
  type ModelCatalogEntry,
  type ModelRecommendation,
  type ModelFit,
  type ModelRole,
  type Quantization,
  type SuggestedRuntime,
  type RecommenderOptions,
} from './model_recommender.js';

export {
  LocalRuntimeManager,
  type LocalRuntimeKind,
  type RuntimeModelInfo,
  type RuntimeStatus,
  type DetectRuntimesResult,
  type BenchmarkResult,
  type LocalRuntimeManagerOptions,
} from './local_runtime_manager.js';

export {
  FinOpsLedger,
  BudgetExceededError,
  estimateCostUsd,
  isLocalProvider,
  type UsageEntry,
  type BudgetLimits,
  type FinOpsSummary,
  type ProviderBreakdown,
  type FinOpsLedgerOptions,
  type PrivacyMode,
} from './finops_ledger.js';

export {
  BinaryManager,
  BinaryNotFoundError,
  BinaryChecksumError,
  BINARY_CATALOG,
  verifyFileSha256,
  type BinaryKind,
  type BinaryCatalogEntry,
  type BinaryStatus,
  type BinaryDownloadOptions,
  type BinaryDownloadResult,
  type BinaryManagerOptions,
} from './binary_manager.js';

export {
  ModelHubManager,
  ModelHubError,
  SOVEREIGN_MODEL_CATALOG,
  isGgufMagicValid,
  type SovereignModelRole,
  type SovereignCatalogEntry,
  type InstalledModelRecord,
  type ModelDownloadOptions,
  type ModelHubOptions,
} from './model_hub.js';

export {
  SovereignEngineManager,
  SovereignEngineError,
  NoxxinNativeAdapter,
  type SovereignEngineStatus,
  type SovereignOnboardingState,
  type SovereignEngineOptions,
  type NoxxinNativeAdapterOptions,
} from './sovereign_engine.js';

export {
  SovereignEmbeddingsManager,
  type SovereignEmbeddingsOptions,
} from './sovereign_embeddings.js';