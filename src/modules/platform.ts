import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import {
  CoreRouter,
  NoxAiOpenAiAdapter,
  GeminiProviderAdapter,
  AnthropicProviderAdapter,
  SovereignCloudAdapter,
  type SovereignCloudStatus,
  type ProviderRegistration,
} from './core_router/index.js';
import { FileSystemSkillLoader, SkillRegistry, type LoadedSkill } from './skill_registry/index.js';
import { ToolGateway, createWebTools, McpClientManager, type WebToolsOptions } from './tool_gateway/index.js';
import { DeepResearchEngine } from './web_research/index.js';
import { ControlEngine } from './control_engine/index.js';
import { DataAnalyzer } from './data_studio/index.js';
import { PluginRegistry } from './plugins/index.js';
import { InMemoryPartitionedMemoryStore, PartitionedMemoryStore, PersistentPartitionedMemoryStore, HybridRagEngine, OpenAiCompatibleEmbeddingAdapter, type RagSearchResult, type RagDocument, type EmbeddingProviderAdapter } from './memory_system/index.js';
import { SqliteMemoryEngine } from './memory_system/sqlite_memory_engine.js';
import {
  ConversationBranchStore,
  allocateContextBudget,
  estimateTokens,
  extractArtifacts,
  type AttachmentRecord,
  type ArtifactRecord,
  type ContextBudgetAllocation,
  type MessageRecord,
} from './conversations/index.js';
import {
  HardwareProfiler,
  ModelRecommender,
  LocalRuntimeManager,
  FinOpsLedger,
  BinaryManager,
  ModelHubManager,
  SovereignEngineManager,
  NoxxinNativeAdapter,
  SovereignEmbeddingsManager,
  estimateCostUsd,
  isLocalProvider,
  type HardwareProfile,
  type ModelRecommendation,
  type DetectRuntimesResult,
  type BenchmarkResult,
  type FinOpsSummary,
  type BudgetLimits,
  type PrivacyMode,
} from './local_models/index.js';
import { NoxAgentOrchestrator, PrimeDagOrchestrator, type AgentBudgets } from './agent_orchestrator/index.js';
import { createAuditLogger, type AuditLogger, PersistentAuditLogger } from './security_guard/index.js';
import {
  InMemoryQuotaManager,
  PersistentQuotaManager,
  resolveDailyQuotaUnits,
  resolveRateLimitConfig,
  resolveCorsConfig,
  type QuotaManager,
} from './security_guard/index.js';
import {
  InMemoryEvolutionRegistry,
  EvolutionManager,
  PersistentEvolutionRegistry,
  InMemoryEvalRunStore,
  PersistentEvalRunStore,
  SkillEvalRunner,
  TrainingDatasetExporter,
} from './labs_evolution/index.js';
import type { EvolutionRegistry, EvalRunStore } from './labs_evolution/index.js';
import {
  StudioWorkerRunner,
  StudioWorkerRunnerOptions,
  RunnerJobRecord,
  StudioAssetStore,
  LocalStudioAssetStore,
  InMemoryStudioAssetStore,
  createStudioAdapterFactory,
  type StudioAdapter,
  type MediaType,
  type AdapterLicenseInfo,
  type StudioAdapterMode,
} from './studio_pipeline/index.js';

export interface NoxPlatformOptions {
  readonly skillsDirectory?: string;
  readonly modelConfig?: Record<string, unknown>;
  readonly webTools?: WebToolsOptions;
  readonly budgets?: Partial<AgentBudgets>;
  readonly auditLogger?: AuditLogger;
  readonly authMode?: string;
  readonly dataDir?: string;
  readonly enableKnowledgeRag?: boolean;
  readonly studioAdapters?: Record<MediaType, StudioAdapter>;
  readonly studioFetch?: typeof fetch;
  readonly studioPollIntervalMs?: number;
  readonly studioTimeoutMs?: number;
  readonly dailyQuotaUnits?: number;
  readonly quotaNow?: () => Date;
}

export interface PlatformStudioAdapterStatus {
  readonly mediaType: MediaType;
  readonly configured: boolean;
  readonly mode?: StudioAdapterMode;
  readonly licenseInfo?: AdapterLicenseInfo;
}

export interface PlatformStatus {
  readonly llmProvider: { configured: boolean; id: string; kind: string; capabilities: string[] };
  readonly skills: { loaded: number; total: number };
  readonly modules: { name: string; ready: boolean }[];
  readonly webSearch: { configured: boolean; provider: string | null };
  readonly authMode: 'local' | 'token';
  readonly persistenceEnabled: boolean;
  readonly embeddingConfigured: boolean;
  readonly sovereignEmbeddingsConfigured: boolean;
  readonly sovereignEngine: { running: boolean; modelId: string | null; binaryAvailable: boolean };
  readonly sovereignCloud: SovereignCloudStatus;
  readonly knowledgeRagReady: boolean;
  readonly studioReady: boolean;
  readonly studioAdapters: PlatformStudioAdapterStatus[];
  readonly rateLimitEnabled: boolean;
  readonly quotaEnabled: boolean;
  readonly corsRestricted: boolean;
  readonly labsReady: boolean;
  readonly operatorAuthConfigured: boolean;
  readonly ephemeralStorage: boolean;
}

export interface PlatformChatRequest {
  readonly message: string;
  readonly mode?: string;
  readonly skillId?: string;
  readonly userId?: string;
  readonly enableWebSearch?: boolean;
  readonly enableKnowledgeRag?: boolean;
  readonly providerId?: string;
  readonly privacyMode?: PrivacyMode;
}

export type PlatformStreamEvent =
  | { readonly type: 'status'; readonly status: string }
  | { readonly type: 'active_skill'; readonly skillId: string | null }
  | { readonly type: 'rag_citations'; readonly citations: readonly unknown[] }
  | { readonly type: 'web_citations'; readonly citations: readonly unknown[] }
  | { readonly type: 'content_delta'; readonly delta: string }
  | { readonly type: 'done'; readonly content: string; readonly providerId: string; readonly fallbackUsed: boolean }
  | { readonly type: 'error'; readonly message: string };

export interface PlatformProviderInfo {
  readonly id: string;
  readonly name: string;
  readonly configured: boolean;
  readonly model?: string;
  readonly capabilities: readonly string[];
  readonly circuitState: string;
}

export interface PlatformChatResult {
  readonly content: string;
  readonly summary: string;
  readonly ok: boolean;
  readonly activeMode: string;
  readonly activeSkill: string | null;
  readonly citations: Array<{
    url: string;
    title: string;
    retrievedAt: string;
    excerpt: string;
  }>;
  readonly traceSummary: string[];
  readonly steps: unknown[];
  readonly events: unknown[];
  readonly budgetHit?: boolean;
  readonly error?: string;
  readonly ragCitations?: Array<{
    documentId: string;
    title: string;
    startLine: number;
    endLine: number;
    heading: string;
    score: number;
  }>;
  readonly ragSearchMode: 'hybrid' | 'bm25';
}

export interface PlatformConversationStreamRequest extends PlatformChatRequest {
  readonly parentMessageId?: string | null;
  readonly attachments?: readonly AttachmentRecord[];
  readonly maxContextTokens?: number;
  readonly signal?: AbortSignal;
}

export type PlatformConversationStreamEvent =
  | { readonly type: 'context_budget'; readonly budget: ContextBudgetAllocation }
  | { readonly type: 'user_message'; readonly message: MessageRecord }
  | { readonly type: 'status'; readonly status: string }
  | { readonly type: 'active_skill'; readonly skillId: string | null }
  | { readonly type: 'rag_citations'; readonly citations: readonly unknown[] }
  | { readonly type: 'web_citations'; readonly citations: readonly unknown[] }
  | { readonly type: 'content_delta'; readonly delta: string }
  | { readonly type: 'artifacts'; readonly artifacts: readonly ArtifactRecord[] }
  | {
      readonly type: 'done';
      readonly message: MessageRecord;
      readonly content: string;
      readonly providerId: string;
      readonly model: string;
      readonly fallbackUsed: boolean;
      readonly tokensIn: number;
      readonly tokensOut: number;
      readonly costUsd: number;
    }
  | { readonly type: 'error'; readonly message: string };

export interface NoxPlatform {
  readonly coreRouter: CoreRouter;
  readonly skillRegistry: SkillRegistry;
  readonly toolGateway: ToolGateway;
  readonly memory: PartitionedMemoryStore;
  readonly memoryEngine: SqliteMemoryEngine;
  readonly conversationStore: ConversationBranchStore;
  readonly orchestrator: NoxAgentOrchestrator;
  readonly evolution: EvolutionManager;
  readonly labs: EvolutionRegistry;
  readonly auditLogger: AuditLogger;
  readonly rag: HybridRagEngine;
  readonly studioRunner: StudioWorkerRunner;
  readonly studioAssetStore: StudioAssetStore;
  readonly studioAdapters: Record<MediaType, StudioAdapter>;
  readonly quotaManager: QuotaManager;
  readonly evalStore: EvalRunStore;
  readonly evalRunner: SkillEvalRunner;
  readonly hardwareProfiler: HardwareProfiler;
  readonly modelRecommender: ModelRecommender;
  readonly localRuntimeManager: LocalRuntimeManager;
  readonly binaryManager: BinaryManager;
  readonly modelHub: ModelHubManager;
  readonly sovereignEngine: SovereignEngineManager;
  readonly sovereignEmbeddings: SovereignEmbeddingsManager;
  readonly sovereignCloud: SovereignCloudAdapter;
  readonly datasetExporter: TrainingDatasetExporter;
  readonly finopsLedger: FinOpsLedger;
  readonly mcpClient: McpClientManager;
  readonly deepResearch: DeepResearchEngine;
  readonly primeOrchestrator: PrimeDagOrchestrator;
  readonly controlEngine: ControlEngine;
  readonly dataAnalyzer: DataAnalyzer;
  readonly pluginRegistry: PluginRegistry;
  readonly status: () => PlatformStatus;
  readonly chat: (request: PlatformChatRequest) => Promise<PlatformChatResult>;
  readonly listProviders: () => PlatformProviderInfo[];
  readonly chatStream: (request: PlatformChatRequest) => AsyncGenerator<PlatformStreamEvent>;
  readonly streamConversationMessage: (
    userId: string,
    conversationId: string,
    request: PlatformConversationStreamRequest,
  ) => AsyncGenerator<PlatformConversationStreamEvent>;
  readonly close: () => void;
}

function resolveSkillsDir(explicit?: string): string {
  if (explicit) {
    return explicit;
  }
  if (process.env.NOX_SKILLS_DIR) {
    return process.env.NOX_SKILLS_DIR;
  }
  const candidates = [
    resolve(__dirname, '..', 'skills'),
    resolve(__dirname, '..', '..', 'skills'),
    resolve(process.cwd(), 'skills'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return resolve(process.cwd(), 'skills');
}

function resolveModelConfig(modelConfig?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (modelConfig) {
    return modelConfig;
  }
  const config: Record<string, unknown> = {};
  if (process.env.NOX_PROVIDER) {
    config.provider = process.env.NOX_PROVIDER;
  }
  if (process.env.NOX_BASE_URL) {
    config.baseUrl = process.env.NOX_BASE_URL;
  }
  if (process.env.NOX_MODEL) {
    config.model = process.env.NOX_MODEL;
  }
  if (process.env.NOX_API_KEY) {
    config.apiKey = process.env.NOX_API_KEY;
  }
  return Object.keys(config).length > 0 ? config : undefined;
}

function isWebSearchConfigured(): { configured: boolean; provider: string | null } {
  if (process.env.SEARXNG_BASE_URL) {
    return { configured: true, provider: 'searxng' };
  }
  if (process.env.BRAVE_SEARCH_API_KEY) {
    return { configured: true, provider: 'brave' };
  }
  if (process.env.TAVILY_API_KEY) {
    return { configured: true, provider: 'tavily' };
  }
  return { configured: false, provider: null };
}

export async function createNoxPlatform(options: NoxPlatformOptions = {}): Promise<NoxPlatform> {
const persistenceEnabled = Boolean(options.dataDir);
const effectiveDataDir = options.dataDir;
const auditLogger: AuditLogger = options.auditLogger ?? (persistenceEnabled ? new PersistentAuditLogger({ dataDir: effectiveDataDir! }) : createAuditLogger());

  const modelConfig = resolveModelConfig(options.modelConfig);
  const noxAdapter = new NoxAiOpenAiAdapter({
    modelConfig: modelConfig as Record<string, unknown> | undefined,
    interactionMode: 'normal',
  });
  const geminiAdapter = new GeminiProviderAdapter();
  const anthropicAdapter = new AnthropicProviderAdapter();
  const sovereignCloud = new SovereignCloudAdapter();

  const hardwareProfiler = new HardwareProfiler();
  const modelRecommender = new ModelRecommender();
  const localRuntimeManager = new LocalRuntimeManager();
  const binaryManager = new BinaryManager({ dataDir: persistenceEnabled ? options.dataDir! : undefined });
  const modelHub = new ModelHubManager({ dataDir: persistenceEnabled ? options.dataDir! : undefined });
  let cachedLlamaBinaryAvailable = false;
  try {
    cachedLlamaBinaryAvailable = (await binaryManager.resolveBinaryPath('llama-server')).found;
  } catch {
    cachedLlamaBinaryAvailable = false;
  }

  const memoryEngine = new SqliteMemoryEngine({
    dataDir: persistenceEnabled ? options.dataDir! : undefined,
    embeddingModel: 'noxxin-embed-nomic',
    embeddingDimensions: 384,
  });
  memoryEngine.open();

  const sovereignEngine = new SovereignEngineManager({
    dataDir: persistenceEnabled ? options.dataDir! : undefined,
    driver: persistenceEnabled ? memoryEngine.driver : undefined,
    binaryManager,
    modelHub,
    hardwareProfiler,
  });
  const sovereignEmbeddings = new SovereignEmbeddingsManager({ engine: sovereignEngine });
  memoryEngine.setEmbeddingProvider(sovereignEmbeddings);
  const noxxinNativeAdapter = new NoxxinNativeAdapter({ engine: sovereignEngine });

  const fallbackOrder = (process.env.NOX_ROUTER_FALLBACK_ORDER ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const coreRouter = new CoreRouter({
    adapters: [
      { adapter: noxxinNativeAdapter, registration: noxxinNativeAdapter.toRegistration() },
      { adapter: noxAdapter, registration: noxAdapter.toRegistration() },
      { adapter: sovereignCloud, registration: sovereignCloud.toRegistration() },
      { adapter: geminiAdapter, registration: geminiAdapter.toRegistration() },
      { adapter: anthropicAdapter, registration: anthropicAdapter.toRegistration() },
    ],
    auditLogger,
    ...(fallbackOrder.length > 0 ? { fallbackOrder } : {}),
  });

  const skillsDir = resolveSkillsDir(options.skillsDirectory);
  const loader = new FileSystemSkillLoader();
  const skillRegistry = new SkillRegistry({ loader });
  await skillRegistry.loadAllSkillPacks(skillsDir);

  const webToolConfig = createWebTools(options.webTools ?? {});
  const toolGateway = new ToolGateway({
    tools: [...webToolConfig.all],
    auditLogger,
  });

  const memory = persistenceEnabled
    ? new PersistentPartitionedMemoryStore({ dataDir: options.dataDir! })
    : new InMemoryPartitionedMemoryStore();

  const evolutionRegistry = persistenceEnabled
    ? new PersistentEvolutionRegistry({ dataDir: options.dataDir! })
    : new InMemoryEvolutionRegistry();

  const evolution = new EvolutionManager({ registry: evolutionRegistry });

  const openAiEmbedding = new OpenAiCompatibleEmbeddingAdapter({});
  const embeddingProvider: EmbeddingProviderAdapter = {
    id: 'noxxin-hybrid-embeddings',
    isConfigured: () => openAiEmbedding.isConfigured() || sovereignEmbeddings.isConfigured(),
    embed: (texts: string[]) => (openAiEmbedding.isConfigured() ? openAiEmbedding.embed(texts) : sovereignEmbeddings.embed(texts)),
  };

  const knowledgeRagEnabled = options.enableKnowledgeRag ?? persistenceEnabled;
  const ragEngine = new HybridRagEngine({
    dataDir: persistenceEnabled ? options.dataDir! : undefined,
    embeddingProvider,
    auditLogger,
  });

  const studioAdapters = options.studioAdapters ?? createStudioAdapterFactory();
  const studioAssetStore: StudioAssetStore = persistenceEnabled
    ? new LocalStudioAssetStore({ dataDir: options.dataDir!, auditLogger })
    : new InMemoryStudioAssetStore();
  const studioRunner = new StudioWorkerRunner({
    adapters: studioAdapters,
    assetStore: studioAssetStore,
    auditLogger,
    ...(options.studioFetch ? { fetch: options.studioFetch } : {}),
    ...(options.studioPollIntervalMs ? { pollIntervalMs: options.studioPollIntervalMs } : {}),
    ...(options.studioTimeoutMs ? { timeoutMs: options.studioTimeoutMs } : {}),
  });

  const dailyQuotaUnits = options.dailyQuotaUnits ?? resolveDailyQuotaUnits();
  const quotaManager: QuotaManager = persistenceEnabled
    ? new PersistentQuotaManager({ dataDir: options.dataDir!, dailyQuotaUnits, auditLogger, ...(options.quotaNow ? { now: options.quotaNow } : {}) })
    : new InMemoryQuotaManager({ dailyQuotaUnits, auditLogger, ...(options.quotaNow ? { now: options.quotaNow } : {}) });

  const rateLimitConfig = resolveRateLimitConfig();
  const corsConfig = resolveCorsConfig();

  const evalStore: EvalRunStore = persistenceEnabled
    ? new PersistentEvalRunStore({ dataDir: options.dataDir! })
    : new InMemoryEvalRunStore();
  const evalRunner = new SkillEvalRunner({
    skillRegistry,
    router: coreRouter,
    labs: evolutionRegistry,
    auditLogger,
    evalStore,
  });

  const authMode: 'local' | 'token' = (options.authMode ?? process.env.NOX_AUTH_MODE ?? 'local').toLowerCase() === 'token' ? 'token' : 'local';

  // ── M4: Hardware-aware local model intelligence ──────────────────────────
  const finopsLedger = new FinOpsLedger(persistenceEnabled ? { driver: memoryEngine.driver } : {});
  finopsLedger.open();

  // ── M5: Branching conversations & context budget ─────────────────────────
  const conversationStore = new ConversationBranchStore(persistenceEnabled ? { driver: memoryEngine.driver } : {});
  conversationStore.open();

  const datasetExporter = new TrainingDatasetExporter({
    conversationStore,
    evalStore,
  });

  // ── M6/M7: MCP client, Deep Research & NOXXIN PRIME DAG ─────────────────
  const mcpClient = new McpClientManager(persistenceEnabled ? { driver: memoryEngine.driver } : {});
  mcpClient.open();
  const deepResearch = new DeepResearchEngine({
    ...(persistenceEnabled ? { driver: memoryEngine.driver } : {}),
    toolGateway,
  });
  deepResearch.open();
  const primeOrchestrator = new PrimeDagOrchestrator(persistenceEnabled ? { driver: memoryEngine.driver } : {});
  primeOrchestrator.open();

  // ── M8/M9: NOXXIN CONTROL & Data Analyzer ───────────────────────────────
  const controlEngine = new ControlEngine(persistenceEnabled ? { driver: memoryEngine.driver } : {});
  controlEngine.open();
  const dataAnalyzer = new DataAnalyzer();

  // ── M11: Declarative Plugin SDK Registry ────────────────────────────────
  const pluginRegistry = new PluginRegistry(persistenceEnabled ? { driver: memoryEngine.driver } : {});
  pluginRegistry.open();

  const budgets: AgentBudgets = {
    maxSteps: options.budgets?.maxSteps ?? 10,
    maxParallelTasks: options.budgets?.maxParallelTasks ?? 3,
    maxToolCalls: options.budgets?.maxToolCalls ?? 10,
    timeoutSeconds: options.budgets?.timeoutSeconds ?? 60,
  };

  const orchestrator = new NoxAgentOrchestrator({
    coreRouter,
    skillRegistry,
    toolGateway,
    memory,
    budgets,
  });

  const status = (): PlatformStatus => {
    const studioAdapterStatuses: PlatformStudioAdapterStatus[] = [];
    for (const [mediaType, adapter] of Object.entries(studioAdapters)) {
      const mode = (adapter as { mode?: StudioAdapterMode }).mode ?? (adapter.configured ? 'cloud_api' : 'not_running');
      studioAdapterStatuses.push({
        mediaType: mediaType as MediaType,
        configured: adapter.configured ?? false,
        mode,
        licenseInfo: adapter.licenseInfo,
      });
    }

    const activePrimaryProvider = noxxinNativeAdapter.configured
      ? noxxinNativeAdapter
      : noxAdapter.configured
        ? noxAdapter
        : sovereignCloud.configured
          ? sovereignCloud
          : noxAdapter;

    return {
      llmProvider: {
        configured: activePrimaryProvider.configured,
        id: activePrimaryProvider.id,
        kind: activePrimaryProvider.kind,
        capabilities: [...activePrimaryProvider.capabilities],
      },
      skills: {
        loaded: skillRegistry.listSkills().length,
        total: 10,
      },
      modules: [
        { name: 'core_router', ready: noxxinNativeAdapter.configured || noxAdapter.configured || sovereignCloud.configured || geminiAdapter.configured || anthropicAdapter.configured },
        { name: 'skill_registry', ready: skillRegistry.listSkills().length > 0 },
        { name: 'tool_gateway', ready: toolGateway.listTools().length > 0 },
        { name: 'memory_system', ready: true },
        { name: 'sqlite_memory', ready: memoryEngine.initialized },
        { name: 'conversations', ready: true },
        { name: 'local_models', ready: true },
        { name: 'mcp_client', ready: true },
        { name: 'deep_research', ready: true },
        { name: 'prime_orchestrator', ready: true },
        { name: 'control_engine', ready: true },
        { name: 'data_studio', ready: true },
        { name: 'plugins', ready: true },
        { name: 'studio_pipeline', ready: true },
        { name: 'labs_evolution', ready: true },
        { name: 'agent_orchestrator', ready: true },
        { name: 'security_guard', ready: true },
      ],
      webSearch: isWebSearchConfigured(),
      authMode,
      persistenceEnabled,
      embeddingConfigured: embeddingProvider.isConfigured(),
      sovereignEmbeddingsConfigured: sovereignEmbeddings.isConfigured(),
      sovereignEngine: {
        running: sovereignEngine.isRunning(),
        modelId: sovereignEngine.getLastActiveModelId(),
        binaryAvailable: cachedLlamaBinaryAvailable,
      },
      sovereignCloud: sovereignCloud.getStatus(),
      knowledgeRagReady: knowledgeRagEnabled,
      studioReady: true,
      studioAdapters: studioAdapterStatuses,
      rateLimitEnabled: rateLimitConfig.chatPerMin > 0 || rateLimitConfig.studioPerMin > 0 || rateLimitConfig.generalPerMin > 0,
      quotaEnabled: dailyQuotaUnits > 0,
      corsRestricted: corsConfig.restricted,
      labsReady: true,
      operatorAuthConfigured: Boolean(process.env.NOX_ADMIN_TOKENS && process.env.NOX_ADMIN_TOKENS.trim().length > 0),
      ephemeralStorage: process.env.VERCEL === '1',
    };
  };

    const chat = async (request: PlatformChatRequest): Promise<PlatformChatResult> => {
    const citations: Array<{
      url: string;
      title: string;
      retrievedAt: string;
      excerpt: string;
    }> = [];

    const skills = skillRegistry.listSkills();
    let activeSkillId: string | undefined;
    if (request.skillId && request.skillId !== 'auto') {
      const skill = skillRegistry.getSkill(request.skillId);
      if (!skill) {
        throw new Error(`Unknown skill: "${request.skillId}".`);
      }
      activeSkillId = skill.manifest.id;
    } else {
      const match = skillRegistry.matchIntent(request.message);
      if (match) {
        activeSkillId = match.skill.manifest.id;
      }
    }

    if (request.enableWebSearch && toolGateway.hasTool('surface_web_search')) {
      try {
        const result = await toolGateway.execute(
          'surface_web_search',
          { query: request.message, maxResults: 5 },
          { userId: request.userId, approved: true }
        );
        if (result.success) {
          const parsed = JSON.parse(String(result.output)) as { results: Array<{ url: string; title: string }> };
          for (const item of parsed.results ?? []) {
            citations.push({
              url: item.url,
              title: item.title,
              retrievedAt: new Date().toISOString(),
              excerpt: '',
            });
          }
        }
      } catch {
        // Search provider not configured - continue without search results
      }
    }

    let ragCitations: Array<{
      documentId: string;
      title: string;
      startLine: number;
      endLine: number;
      heading: string;
      score: number;
    }> | undefined;
    let ragSearchMode: 'hybrid' | 'bm25' = 'bm25';
    let effectiveMessage = request.message;

    if (request.enableKnowledgeRag && knowledgeRagEnabled && request.userId) {
      try {
        const searchResult = await ragEngine.search(request.userId, request.message);
        ragSearchMode = searchResult.searchMode;
        if (searchResult.results.length > 0) {
          const contextParts = searchResult.results.map(r => r.safeContext);
          effectiveMessage = `[Knowledge context:\n${contextParts.join('\n')}\n---\nQuestion:\n${request.message}]`;
          ragCitations = searchResult.results.map(r => ({
            documentId: r.documentId,
            title: r.title,
            startLine: r.startLine,
            endLine: r.endLine,
            heading: r.heading,
            score: r.score,
          }));
        }
      } catch {
        ragSearchMode = 'bm25';
      }
    }

    const finopsUser = request.userId ?? 'default';
    const privacyMode: PrivacyMode = request.privacyMode ?? 'hybrid';
    let resolvedProviderId = request.providerId;
    if (!resolvedProviderId) {
      try {
        const routed = await coreRouter.route('chat', privacyMode);
        resolvedProviderId = routed.id;
      } catch (error) {
        if (error instanceof Error && error.name === 'PrivacyPolicyViolationError') throw error;
      }
    }
    const providerId = resolvedProviderId ?? 'nox-ai-core';
    try {
      finopsLedger.checkBudget(finopsUser, providerId, privacyMode);
    } catch (error) {
      if (error instanceof Error && (error.name === 'BudgetExceededError' || error.name === 'PrivacyPolicyViolationError')) throw error;
      // Non-fatal: never break chat on ledger errors.
    }

    const chatStart = Date.now();
    const result = await orchestrator.run({
      message: effectiveMessage,
      mode: request.mode ?? 'normal',
      forceComplex: false,
      userId: request.userId,
      privacyMode,
    });

    try {
      const tokensIn = Math.ceil(request.message.length / 4);
      const tokensOut = Math.ceil((result.content ?? '').length / 4);
      const latencyMs = Date.now() - chatStart;
      finopsLedger.record({
        userId: finopsUser,
        providerId,
        modelId: providerId,
        privacyMode,
        tokensIn,
        tokensOut,
        estimatedCostUsd: estimateCostUsd(providerId, tokensIn, tokensOut),
        latencyMs,
        tokensPerSec: latencyMs > 0 ? Math.round((tokensOut / latencyMs) * 1000 * 10) / 10 : 0,
      });
    } catch {
      // Non-fatal: usage recording must never break chat.
    }

    const traceSummary = (result.events ?? []).map((event: unknown) => {
      const e = event as Record<string, unknown>;
      return `${e.status ?? ''}${e.activeAgent ? `:${e.activeAgent}` : ''}${e.activeSkill ? `:${e.activeSkill}` : ''}`;
    });

    return {
      content: result.content ?? '',
      summary: result.summary ?? '',
      ok: result.ok ?? false,
      activeMode: request.mode ?? 'normal',
      activeSkill: activeSkillId ?? null,
      citations,
      ragCitations,
      ragSearchMode,
      traceSummary,
      steps: result.steps ?? [],
      events: result.events ?? [],
      budgetHit: result.budgetHit,
      error: result.error,
    };
  };

  const listProviders = (): PlatformProviderInfo[] => {
    return coreRouter.listProviders().map((r) => ({
      id: r.id,
      name: r.id,
      configured: r.configured,
      model: r.model,
      capabilities: [...r.capabilities],
      circuitState: coreRouter.circuitState(r.id),
    }));
  };

  const chatStream = async function* (request: PlatformChatRequest): AsyncGenerator<PlatformStreamEvent> {
    const streamUser = request.userId ?? 'default';
    const streamPrivacy: PrivacyMode = request.privacyMode ?? 'hybrid';
    let resolvedStreamProvider = request.providerId;
    if (!resolvedStreamProvider) {
      try {
        const routed = await coreRouter.route('chat', streamPrivacy);
        resolvedStreamProvider = routed.id;
      } catch (error) {
        if (error instanceof Error && error.name === 'PrivacyPolicyViolationError') throw error;
      }
    }
    const streamProvider = resolvedStreamProvider ?? 'nox-ai-core';
    finopsLedger.checkBudget(streamUser, streamProvider, streamPrivacy);

    yield { type: 'status', status: 'thinking' };

    let activeSkillId: string | null = null;
    if (request.skillId && request.skillId !== 'auto') {
      const skill = skillRegistry.getSkill(request.skillId);
      activeSkillId = skill ? skill.manifest.id : null;
    } else {
      const match = skillRegistry.matchIntent(request.message);
      if (match) activeSkillId = match.skill.manifest.id;
    }
    yield { type: 'active_skill', skillId: activeSkillId };

    const webCitations: Array<{ url: string; title: string }> = [];
    if (request.enableWebSearch && toolGateway.hasTool('surface_web_search')) {
      try {
        const result = await toolGateway.execute('surface_web_search', { query: request.message, maxResults: 5 }, { userId: request.userId, approved: true });
        if (result.success) {
          const parsed = JSON.parse(String(result.output)) as { results: Array<{ url: string; title: string }> };
          for (const item of parsed.results ?? []) webCitations.push({ url: item.url, title: item.title });
        }
      } catch { /* no search */ }
    }
    if (webCitations.length > 0) yield { type: 'web_citations', citations: webCitations };

    let effectiveMessage = request.message;
    const ragCitations: unknown[] = [];
    if (request.enableKnowledgeRag && knowledgeRagEnabled && request.userId) {
      try {
        const searchResult = await ragEngine.search(request.userId, request.message);
        if (searchResult.results.length > 0) {
          effectiveMessage = `[Knowledge context:\n${searchResult.results.map((r) => r.safeContext).join('\n')}\n---\nQuestion:\n${request.message}]`;
          for (const r of searchResult.results) ragCitations.push({ documentId: r.documentId, title: r.title, score: r.score });
        }
      } catch { /* no rag */ }
    }
    if (ragCitations.length > 0) yield { type: 'rag_citations', citations: ragCitations };

    const completionRequest = {
      messages: [{ role: 'user' as const, content: effectiveMessage }],
      capability: 'chat' as const,
      mode: request.mode ?? 'normal',
      privacyMode: request.privacyMode ?? 'hybrid' as PrivacyMode,
      ...(request.providerId ? { providerId: request.providerId } : {}),
    };

    const streamStart = Date.now();

    try {
      const deltas: string[] = [];
      const result = await coreRouter.stream(completionRequest, (token) => {
        if (token) deltas.push(token);
      });
      if (deltas.length > 0) {
        for (const delta of deltas) yield { type: 'content_delta', delta };
      } else if (result.content) {
        yield { type: 'content_delta', delta: result.content };
      }
      try {
        const tokensIn = Math.ceil(request.message.length / 4);
        const tokensOut = Math.ceil((result.content ?? '').length / 4);
        const latencyMs = Date.now() - streamStart;
        finopsLedger.record({
          userId: streamUser,
          providerId: result.providerId,
          modelId: result.model,
          privacyMode: streamPrivacy,
          tokensIn,
          tokensOut,
          estimatedCostUsd: estimateCostUsd(result.providerId, tokensIn, tokensOut),
          latencyMs,
          tokensPerSec: latencyMs > 0 ? Math.round((tokensOut / latencyMs) * 1000 * 10) / 10 : 0,
        });
      } catch {
        // Non-fatal usage recording.
      }
      yield { type: 'done', content: result.content, providerId: result.providerId, fallbackUsed: result.fallbackUsed };
    } catch (error) {
      yield { type: 'error', message: error instanceof Error ? error.message : 'Streaming failed.' };
    }
  };

  const streamConversationMessage = async function* (
    userId: string,
    conversationId: string,
    request: PlatformConversationStreamRequest,
  ): AsyncGenerator<PlatformConversationStreamEvent> {
    const thread = conversationStore.getConversation(userId, conversationId);
    if (!thread) {
      throw new Error(`Conversation "${conversationId}" not found.`);
    }

    const privacyMode: PrivacyMode = request.privacyMode ?? thread.conversation.privacyMode ?? 'hybrid';
    let resolvedProvider = request.providerId;
    if (!resolvedProvider) {
      try {
        const routed = await coreRouter.route('chat', privacyMode);
        resolvedProvider = routed.id;
      } catch (error) {
        if (error instanceof Error && error.name === 'PrivacyPolicyViolationError') throw error;
      }
    }
    const targetProvider = resolvedProvider ?? 'nox-ai-core';
    finopsLedger.checkBudget(userId, targetProvider, privacyMode);

    let activeSkillId: string | null = null;
    let skillSystemPrompt = '';
    if (request.skillId && request.skillId !== 'auto') {
      const skill = skillRegistry.getSkill(request.skillId);
      if (skill) {
        activeSkillId = skill.manifest.id;
        skillSystemPrompt = skill.instructions;
      }
    } else {
      const match = skillRegistry.matchIntent(request.message);
      if (match) {
        activeSkillId = match.skill.manifest.id;
        skillSystemPrompt = match.skill.instructions;
      }
    }

    const webCitations: Array<{ url: string; title: string }> = [];
    if (request.enableWebSearch && toolGateway.hasTool('surface_web_search')) {
      try {
        const result = await toolGateway.execute(
          'surface_web_search',
          { query: request.message, maxResults: 5 },
          { userId, approved: true },
        );
        if (result.success) {
          const parsed = JSON.parse(String(result.output)) as { results: Array<{ url: string; title: string }> };
          for (const item of parsed.results ?? []) webCitations.push({ url: item.url, title: item.title });
        }
      } catch { /* no search */ }
    }

    const memoryChunks: string[] = [];
    const ragCitations: unknown[] = [];
    if (request.enableKnowledgeRag) {
      try {
        const memHits = memoryEngine.search({ userId, query: request.message, limit: 5 });
        for (const m of memHits) memoryChunks.push(m.content);
      } catch { /* ignore */ }
      if (knowledgeRagEnabled) {
        try {
          const searchResult = await ragEngine.search(userId, request.message);
          for (const r of searchResult.results) {
            memoryChunks.push(r.safeContext);
            ragCitations.push({ documentId: r.documentId, title: r.title, score: r.score });
          }
        } catch { /* no rag */ }
      }
    }

    // Restrict history up to parentMessageId if supplied
    let historyMessages = thread.messages;
    if (request.parentMessageId) {
      const idx = thread.messages.findIndex((m) => m.id === request.parentMessageId);
      if (idx >= 0) historyMessages = thread.messages.slice(0, idx + 1);
    }

    const budget = allocateContextBudget({
      maxContextTokens: request.maxContextTokens ?? 8192,
      systemPrompt: skillSystemPrompt,
      attachments: request.attachments,
      memoryChunks,
      history: historyMessages.map((m) => ({ id: m.id, role: m.role, content: m.content })),
      currentMessage: request.message,
    });

    const userMsg = conversationStore.appendMessage(userId, conversationId, {
      role: 'user',
      content: request.message,
      parentMessageId: request.parentMessageId,
      attachments: request.attachments,
      tokensIn: budget.buckets.currentMessageTokens,
    });
    if (!userMsg) {
      throw new Error(`Conversation "${conversationId}" not found.`);
    }

    yield { type: 'context_budget', budget };
    yield { type: 'user_message', message: userMsg };
    yield { type: 'status', status: 'thinking' };
    yield { type: 'active_skill', skillId: activeSkillId };
    if (webCitations.length > 0) yield { type: 'web_citations', citations: webCitations };
    if (ragCitations.length > 0) yield { type: 'rag_citations', citations: ragCitations };

    // Async token queue so tokens stream incrementally as onToken fires
    const queue: string[] = [];
    let notifyNext: (() => void) | null = null;
    let streamDone = false;
    let streamResult: Awaited<ReturnType<typeof coreRouter.stream>> | null = null;
    let streamError: unknown = null;

    const streamStart = Date.now();
    const completionPromise = coreRouter.stream(
      {
        messages: budget.promptMessages,
        capability: 'chat',
        mode: request.mode ?? 'normal',
        privacyMode,
        signal: request.signal,
        ...(request.providerId ? { providerId: request.providerId } : {}),
      },
      (token) => {
        if (token) {
          queue.push(token);
          if (notifyNext) {
            const wake = notifyNext;
            notifyNext = null;
            wake();
          }
        }
      },
    ).then((res) => {
      streamResult = res;
    }).catch((err) => {
      streamError = err;
    }).finally(() => {
      streamDone = true;
      if (notifyNext) {
        const wake = notifyNext;
        notifyNext = null;
        wake();
      }
    });

    while (!streamDone || queue.length > 0) {
      if (queue.length > 0) {
        const delta = queue.shift()!;
        yield { type: 'content_delta', delta };
      } else if (!streamDone) {
        await new Promise<void>((resolveWait) => {
          notifyNext = resolveWait;
        });
      }
    }
    await completionPromise;

    if (streamError) {
      const msg = streamError instanceof Error ? streamError.message : 'Streaming failed.';
      yield { type: 'error', message: msg };
      return;
    }

    const finalResult = streamResult!;
    const content = finalResult.content ?? '';
    const artifacts = extractArtifacts(content);
    if (artifacts.length > 0) {
      yield { type: 'artifacts', artifacts };
    }

    const tokensIn = budget.usedTokens;
    const tokensOut = estimateTokens(content);
    const latencyMs = Date.now() - streamStart;
    const costUsd = estimateCostUsd(finalResult.providerId, tokensIn, tokensOut);

    try {
      finopsLedger.record({
        userId,
        workspaceId: thread.conversation.workspaceId,
        providerId: finalResult.providerId,
        modelId: finalResult.model,
        privacyMode,
        tokensIn,
        tokensOut,
        estimatedCostUsd: costUsd,
        latencyMs,
        tokensPerSec: latencyMs > 0 ? Math.round((tokensOut / latencyMs) * 1000 * 10) / 10 : 0,
      });
    } catch { /* non-fatal */ }

    const assistantMsg = conversationStore.appendMessage(userId, conversationId, {
      role: 'assistant',
      content,
      parentMessageId: userMsg.id,
      artifacts,
      modelId: finalResult.model,
      providerId: finalResult.providerId,
      tokensIn,
      tokensOut,
      costUsd,
      citations: [...webCitations, ...ragCitations],
    })!;

    yield {
      type: 'done',
      message: assistantMsg,
      content,
      providerId: finalResult.providerId,
      model: finalResult.model,
      fallbackUsed: finalResult.fallbackUsed,
      tokensIn,
      tokensOut,
      costUsd,
    };
  };

  return {
    coreRouter,
    skillRegistry,
    toolGateway,
    memory,
    memoryEngine,
    conversationStore,
    orchestrator,
    evolution,
    auditLogger,
    rag: ragEngine,
    studioRunner,
    studioAssetStore,
    studioAdapters,
    quotaManager,
    evalStore,
    evalRunner,
    hardwareProfiler,
    modelRecommender,
    localRuntimeManager,
    binaryManager,
    modelHub,
    sovereignEngine,
    sovereignEmbeddings,
    sovereignCloud,
    datasetExporter,
    finopsLedger,
    mcpClient,
    deepResearch,
    primeOrchestrator,
    controlEngine,
    dataAnalyzer,
    pluginRegistry,
    labs: evolutionRegistry,
    status,
    chat,
    listProviders,
    chatStream,
    streamConversationMessage,
    close: () => {
      void sovereignEngine.stop();
      localRuntimeManager.close();
      conversationStore.close();
      mcpClient.close();
      deepResearch.close();
      primeOrchestrator.close();
      controlEngine.close();
      pluginRegistry.close();
      finopsLedger.close();
      memoryEngine.close();
    },
  };
}