import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { CoreRouter, NoxAiOpenAiAdapter, GeminiProviderAdapter, AnthropicProviderAdapter, type ProviderRegistration } from './core_router/index.js';
import { FileSystemSkillLoader, SkillRegistry, type LoadedSkill } from './skill_registry/index.js';
import { ToolGateway, createWebTools, type WebToolsOptions } from './tool_gateway/index.js';
import { InMemoryPartitionedMemoryStore, PartitionedMemoryStore, PersistentPartitionedMemoryStore, HybridRagEngine, OpenAiCompatibleEmbeddingAdapter, type RagSearchResult, type RagDocument, type EmbeddingProviderAdapter } from './memory_system/index.js';
import { NoxAgentOrchestrator, type AgentBudgets } from './agent_orchestrator/index.js';
import { createAuditLogger, type AuditLogger, PersistentAuditLogger } from './security_guard/index.js';
import {
  InMemoryQuotaManager,
  PersistentQuotaManager,
  resolveDailyQuotaUnits,
  resolveRateLimitConfig,
  resolveCorsConfig,
  type QuotaManager,
} from './security_guard/index.js';
import { InMemoryEvolutionRegistry, EvolutionManager, PersistentEvolutionRegistry } from './labs_evolution/index.js';
import { InMemoryEvalRunStore, PersistentEvalRunStore, SkillEvalRunner } from './labs_evolution/index.js';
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

export interface NoxPlatform {
  readonly coreRouter: CoreRouter;
  readonly skillRegistry: SkillRegistry;
  readonly toolGateway: ToolGateway;
  readonly memory: PartitionedMemoryStore;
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
  readonly status: () => PlatformStatus;
  readonly chat: (request: PlatformChatRequest) => Promise<PlatformChatResult>;
  readonly listProviders: () => PlatformProviderInfo[];
  readonly chatStream: (request: PlatformChatRequest) => AsyncGenerator<PlatformStreamEvent>;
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

  const fallbackOrder = (process.env.NOX_ROUTER_FALLBACK_ORDER ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const coreRouter = new CoreRouter({
    adapters: [
      { adapter: noxAdapter, registration: noxAdapter.toRegistration() },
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

  const embeddingProvider = new OpenAiCompatibleEmbeddingAdapter({});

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
      studioAdapterStatuses.push({
        mediaType: mediaType as MediaType,
        configured: adapter.configured ?? false,
        licenseInfo: adapter.licenseInfo,
      });
    }

    return {
      llmProvider: {
        configured: noxAdapter.configured,
        id: noxAdapter.id,
        kind: noxAdapter.kind,
        capabilities: [...noxAdapter.capabilities],
      },
      skills: {
        loaded: skillRegistry.listSkills().length,
        total: 10,
      },
      modules: [
        { name: 'core_router', ready: noxAdapter.configured },
        { name: 'skill_registry', ready: skillRegistry.listSkills().length > 0 },
        { name: 'tool_gateway', ready: toolGateway.listTools().length > 0 },
        { name: 'memory_system', ready: true },
        { name: 'studio_pipeline', ready: true },
        { name: 'labs_evolution', ready: true },
        { name: 'agent_orchestrator', ready: true },
        { name: 'security_guard', ready: true },
      ],
      webSearch: isWebSearchConfigured(),
      authMode,
      persistenceEnabled,
      embeddingConfigured: embeddingProvider.isConfigured(),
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

    const result = await orchestrator.run({
      message: effectiveMessage,
      mode: request.mode ?? 'normal',
      forceComplex: false,
      userId: request.userId,
    });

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
      ...(request.providerId ? { providerId: request.providerId } : {}),
    };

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
      yield { type: 'done', content: result.content, providerId: result.providerId, fallbackUsed: result.fallbackUsed };
    } catch (error) {
      yield { type: 'error', message: error instanceof Error ? error.message : 'Streaming failed.' };
    }
  };

  return {
    coreRouter,
    skillRegistry,
    toolGateway,
    memory,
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
    labs: evolutionRegistry,
    status,
    chat,
    listProviders,
    chatStream,
  };
}