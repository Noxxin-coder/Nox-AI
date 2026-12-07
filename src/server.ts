import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { appendFile, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import {
  DEFAULT_MODEL_CONFIG,
  parseStoredModelSettings,
  validateModelConfig,
  type ModelConfig,
  type ProviderType,
  type StoredModelSettings,
} from './config.js';
import { ConversationStore } from './conversations.js';
import { describeEndpoint, isLocalEndpoint, requiresRemoteOptIn } from './runtime.js';
import {
  listProviderModels,
  isModelIdentifierAvailable,
  ProviderRequestError,
  streamChatCompletion,
  type ChatMessage,
} from './providers/openaiCompatible.js';
import { createNoxPlatform, type NoxPlatform, type PlatformChatRequest } from './modules/platform.js';
import { PrivacyPolicyViolationError } from './modules/core_router/index.js';
import {
  BudgetExceededError,
  BinaryNotFoundError,
  BinaryChecksumError,
  ModelHubError,
  SovereignEngineError,
  BINARY_CATALOG,
  type BinaryKind,
  type PrivacyMode,
  type SovereignModelRole,
} from './modules/local_models/index.js';
import { PermissionRequiredError } from './modules/tool_gateway/index.js';
import { PRIME_MODES, type PrimeMode } from './modules/agent_orchestrator/index.js';
import { ApprovalRequiredError, SAFE_COMMAND_PRESETS, type SafeCommandPreset } from './modules/control_engine/index.js';
import type { DataFormat } from './modules/data_studio/index.js';
import { PLUGIN_KINDS, type PluginKind } from './modules/plugins/index.js';
import {
  UnauthorizedIdentityError,
  SecurityError,
  resolveRequestIdentity,
} from './modules/security_guard/index.js';
import {
  StudioWorkerRunner,
  StudioAssetStore,
  ProviderNotConfiguredError,
  type MediaType,
} from './modules/studio_pipeline/index.js';
import {
  SlidingWindowRateLimiter,
  extractClientIp,
  resolveRateLimitConfig,
  resolveCorsConfig,
  applySecurityHeaders,
  applyCorsHeaders,
  isOriginAllowed,
  DEFAULT_CSP,
  type RateLimitConfig,
  type CorsConfig,
  type QuotaAction,
  resolveOperatorIdentity,
  OperatorAccessDeniedError,
  assertStartupConfig,
} from './modules/security_guard/index.js';
import type { Feature, BenchmarkResult, FeatureStatus } from './modules/labs_evolution/index.js';
import { FolderIndexer } from './modules/memory_system/folder_indexer.js';
import {
  SkillEvalValidationError,
  SkillEvalFeatureNotFoundError,
  SkillEvalProviderNotConfiguredError,
  DatasetConsentError,
  type SkillEvalRunRequest,
} from './modules/labs_evolution/index.js';

export interface NoxServerOptions {
  dataDirectory?: string;
  port?: number;
  host?: string;
  modelConfig?: Partial<ModelConfig>;
  remoteAllowed?: boolean;
  platform?: NoxPlatform;
  rateLimitConfig?: Partial<RateLimitConfig>;
  corsOrigins?: string;
  trustProxy?: boolean;
  serverlessSync?: boolean;
  skipBrowserGuard?: boolean;
}

interface InstanceInfo {
  pid: number;
  port: number;
  token: string;
}

export function resolveNoxDataDirectory(): string {
  const base = process.env.LOCALAPPDATA || process.env.APPDATA;
  return base ? join(base, 'Nox AI') : join(homedir(), '.nox-ai');
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(body));
}

function sendError(response: ServerResponse, status: number, code: string, message: string): void {
  sendJson(response, status, { error: { code, message } });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readJson(request: IncomingMessage, maximumBytes = 64 * 1024): Promise<unknown> {
  let contents = '';
  for await (const chunk of request) {
    contents += chunk.toString();
    if (Buffer.byteLength(contents) > maximumBytes) {
      throw new Error('Request body is too large.');
    }
  }
  try {
    return JSON.parse(contents || '{}') as unknown;
  } catch {
    throw new SyntaxError('Request body must be valid JSON.');
  }
}

export class NoxServer {
  private readonly server: Server;
  private readonly store: ConversationStore;
  private readonly dataDirectory: string;
  private readonly instanceFile: string;
  private readonly token: string;
  private readonly activeChatRequests = new Set<AbortController>();
  private readonly port: number;
  private readonly host: string;
  private readonly modelConfigOverrides: Partial<ModelConfig>;
  private config: ModelConfig;
  private remoteAllowed: boolean;
  private listening = false;
  private platform: NoxPlatform | undefined;
  private platformInitialized = false;
  private readonly rateLimitConfig: RateLimitConfig;
  private readonly corsConfig: CorsConfig;
  private readonly trustProxy: boolean;
  private readonly skipBrowserGuard: boolean;
  private readonly serverlessSync: boolean;
  private readonly chatLimiter: SlidingWindowRateLimiter;
  private readonly studioLimiter: SlidingWindowRateLimiter;
  private readonly generalLimiter: SlidingWindowRateLimiter;
  private shuttingDown = false;
  private shutdownPromise: Promise<{ drainedJobs: number; abortedJobs: number; timedOut: boolean }> | undefined;

  constructor(options: NoxServerOptions = {}) {
    this.dataDirectory = options.dataDirectory ?? process.env.NOX_DATA_DIR ?? resolveNoxDataDirectory();
    this.instanceFile = join(this.dataDirectory, 'backend-instance.json');
    this.store = new ConversationStore(this.dataDirectory);
    this.port = options.port ?? Number(process.env.NOX_PORT ?? 4317);
    this.host = options.host ?? process.env.NOX_HOST ?? '127.0.0.1';
    this.modelConfigOverrides = options.modelConfig ?? this.readEnvironmentConfig();
    this.config = validateModelConfig({ ...DEFAULT_MODEL_CONFIG, ...this.modelConfigOverrides });
    this.remoteAllowed = options.remoteAllowed ?? false;
    this.token = randomBytes(32).toString('hex');
    this.platform = options.platform;
    const baseRateConfig = resolveRateLimitConfig();
    this.rateLimitConfig = { ...baseRateConfig, ...options.rateLimitConfig };
    this.trustProxy = options.trustProxy ?? baseRateConfig.trustProxy;
    this.serverlessSync = options.serverlessSync ?? process.env.VERCEL === '1';
    this.skipBrowserGuard = options.skipBrowserGuard ?? false;
    const baseCors = options.corsOrigins !== undefined
      ? resolveCorsConfig({ NOX_CORS_ORIGINS: options.corsOrigins })
      : resolveCorsConfig();

    // In loopback sidecar mode (skipBrowserGuard: true), allow the trusted
    // Tauri/Vite desktop origins for WebView2 CORS preflight. Public/Docker/
    // Vercel deployments keep their own NOX_CORS_ORIGINS and never get these
    // desktop origins added — no wildcard '*' is ever used.
    let allowedOrigins = new Set(baseCors.allowedOrigins);
    if (options.skipBrowserGuard) {
      const DESKTOP_ORIGINS = [
        'http://tauri.localhost',
        'https://tauri.localhost',
        'tauri://localhost',
        'http://localhost:1420',
        'http://127.0.0.1:1420',
      ];
      for (const origin of DESKTOP_ORIGINS) {
        allowedOrigins.add(origin);
      }
    }
    this.corsConfig = { allowedOrigins, restricted: true };
    this.chatLimiter = new SlidingWindowRateLimiter({ limit: this.rateLimitConfig.chatPerMin, windowMs: 60_000 });
    this.studioLimiter = new SlidingWindowRateLimiter({ limit: this.rateLimitConfig.studioPerMin, windowMs: 60_000 });
    this.generalLimiter = new SlidingWindowRateLimiter({ limit: this.rateLimitConfig.generalPerMin, windowMs: 60_000 });
    this.server = createServer((request, response) => {
      void this.handle(request, response, { skipBrowserGuard: this.skipBrowserGuard }).catch((error: unknown) => {
        void appendFile(
          join(this.dataDirectory, 'backend.log'),
          `${JSON.stringify({ time: new Date().toISOString(), message: error instanceof Error ? error.message : 'Unexpected backend error.' })}\n`,
          { encoding: 'utf8', mode: 0o600 }
        ).catch((logError: unknown) => {
          console.error(`Nox AI could not write backend diagnostics: ${logError instanceof Error ? logError.message : String(logError)}`);
        });
        if (!response.headersSent) {
          if (error instanceof SyntaxError) {
            sendError(response, 400, 'invalid_json', 'Request body must be valid JSON.');
          } else if (error instanceof UnauthorizedIdentityError) {
            sendError(response, 401, 'unauthorized', error.message);
          } else if (error instanceof OperatorAccessDeniedError) {
            sendError(response, 403, 'forbidden', error.message);
          } else if (error instanceof PrivacyPolicyViolationError) {
            sendError(response, 403, 'PRIVACY_POLICY_BLOCKED', error.message);
          } else if (error instanceof BudgetExceededError) {
            sendError(response, 402, 'FINOPS_BUDGET_EXCEEDED', error.message);
          } else if (error instanceof Error && error.message === 'Request body is too large.') {
            sendError(response, 413, 'request_too_large', error.message);
          } else {
            sendError(response, 500, 'internal_error', error instanceof Error ? error.message : 'Unexpected backend error.');
          }
        } else {
          response.end();
        }
      });
    });
  }

  get address(): { host: string; port: number } {
    const address = this.server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Backend is not listening on a TCP port.');
    }
    return { host: this.host, port: address.port };
  }

  async start(): Promise<{ port: number; token: string }> {
    await mkdir(this.dataDirectory, { recursive: true });
    await this.store.initialize();
    await this.readStoredSettings();
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        this.server.removeListener('listening', onListening);
        reject(error);
      };
      const onListening = (): void => {
        this.server.removeListener('error', onError);
        resolve();
      };
      this.server.once('error', onError);
      this.server.once('listening', onListening);
      this.server.listen(this.port, this.host);
    });
    this.listening = true;
    const platform = await this.ensurePlatform();
    try {
      await platform.sovereignEngine.autoResumeLastModel();
    } catch {
      // Non-fatal: server starts cleanly even if auto-resume of a previous .gguf model fails.
    }
    const instance: InstanceInfo = { pid: process.pid, port: this.address.port, token: this.token };
    const temporaryInstancePath = `${this.instanceFile}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      await writeFile(temporaryInstancePath, JSON.stringify(instance), { encoding: 'utf8', mode: 0o600 });
      await rename(temporaryInstancePath, this.instanceFile);
      await appendFile(join(this.dataDirectory, 'backend.log'), `${JSON.stringify({ time: new Date().toISOString(), message: 'Backend started at 127.0.0.1:${instance.port}.' })}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
    } catch (error) {
      await unlink(temporaryInstancePath).catch(() => undefined);
      await new Promise<void>((resolve) => this.server.close(() => resolve()));
      this.listening = false;
      await unlink(this.instanceFile).catch((cleanupError: unknown) => {
        if ((cleanupError as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.error(`Nox AI could not remove backend instance metadata: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`);
        }
      });
      throw error;
    }
    return { port: this.address.port, token: this.token };
  }

  async stop(): Promise<void> {
    if (!this.listening) {
      return;
    }
    for (const controller of this.activeChatRequests) {
      controller.abort(new Error('Backend is shutting down.'));
    }
    await new Promise<void>((resolve, reject) => {
      const forceCloseTimer = setTimeout(() => {
        this.server.closeAllConnections?.();
      }, 50);
      forceCloseTimer.unref?.();
      this.server.close((error) => {
        clearTimeout(forceCloseTimer);
        if (error) reject(error);
        else resolve();
      });
      this.server.closeIdleConnections?.();
    });
    this.listening = false;
    // Close the platform (and its SQLite memory engine) to release file locks
    // before temp directories are cleaned up. Prevents Windows EBUSY errors.
    if (this.platformInitialized && this.platform) {
      await this.platform.sovereignEngine.stop();
      this.platform.close();
    }
    let cleanupError: unknown;
    try {
      const saved = JSON.parse(await readFile(this.instanceFile, 'utf8')) as Partial<InstanceInfo>;
      if (saved.pid === process.pid) {
        await unlink(this.instanceFile);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        cleanupError = error;
      }
    }
    await appendFile(join(this.dataDirectory, 'backend.log'), `${JSON.stringify({ time: new Date().toISOString(), message: 'Backend stopped.' })}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    if (cleanupError) {
      throw cleanupError;
    }
  }

  async gracefulShutdown(timeoutMs?: number): Promise<{ drainedJobs: number; abortedJobs: number; timedOut: boolean }> {
    if (this.shutdownPromise) {
      return this.shutdownPromise;
    }
    this.shuttingDown = true;
    const effectiveTimeout = timeoutMs ?? Number(process.env.NOX_SHUTDOWN_TIMEOUT_MS ?? 15000);
    this.shutdownPromise = (async () => {
      // Drain Studio jobs. The HTTP server stays up so /readyz can report 503
      // and in-flight requests complete; the signal handler calls stop() after.
      const platform = await this.ensurePlatform();
      const report = await platform.studioRunner.shutdown(effectiveTimeout);
      return report;
    })();
    return this.shutdownPromise;
  }

  get isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  /**
   * Non-listening request handler for serverless hosts (e.g. Vercel).
   * Forwards to the same internal handler without binding a TCP port and
   * without the loopback Host guard (the platform terminates TLS upstream).
   */
  async handleNodeRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      await this.handle(request, response, { skipBrowserGuard: true });
    } catch (error: unknown) {
      if (!response.headersSent) {
        if (error instanceof SyntaxError) {
          sendError(response, 400, 'invalid_json', 'Request body must be valid JSON.');
        } else if (error instanceof UnauthorizedIdentityError) {
          sendError(response, 401, 'unauthorized', error.message);
        } else if (error instanceof OperatorAccessDeniedError) {
          sendError(response, 403, 'forbidden', error.message);
        } else if (error instanceof PrivacyPolicyViolationError) {
          sendError(response, 403, 'PRIVACY_POLICY_BLOCKED', error.message);
        } else if (error instanceof BudgetExceededError) {
          sendError(response, 402, 'FINOPS_BUDGET_EXCEEDED', error.message);
        } else if (error instanceof Error && error.message === 'Request body is too large.') {
          sendError(response, 413, 'request_too_large', error.message);
        } else {
          sendError(response, 500, 'internal_error', error instanceof Error ? error.message : 'Unexpected backend error.');
        }
      } else {
        response.end();
      }
    }
  }

  private readEnvironmentConfig(): Partial<ModelConfig> {
    const config: Partial<ModelConfig> = {};
    if (process.env.NOX_PROVIDER) {
      config.provider = process.env.NOX_PROVIDER as ProviderType;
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
    return config;
  }

  private async readStoredSettings(): Promise<void> {
    try {
      const settings = parseStoredModelSettings(
        JSON.parse(await readFile(join(this.dataDirectory, 'settings.json'), 'utf8')) as unknown
      );
      this.config = validateModelConfig({
        ...settings,
        ...this.modelConfigOverrides,
        ...(process.env.NOX_API_KEY ? { apiKey: process.env.NOX_API_KEY } : {}),
      });
      this.remoteAllowed = settings.remoteAllowed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new Error(`Could not load Nox settings: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  private async saveSettings(): Promise<void> {
    const settings: StoredModelSettings = {
      version: 1,
      provider: this.config.provider,
      baseUrl: this.config.baseUrl,
      model: this.config.model,
      remoteAllowed: this.remoteAllowed,
    };
    const path = join(this.dataDirectory, 'settings.json');
    const temporaryPath = `${path}.${randomBytes(8).toString('hex')}.tmp`;
    await writeFile(temporaryPath, JSON.stringify(settings), { encoding: 'utf8', mode: 0o600 });
    await rename(temporaryPath, path);
  }

  private validateBrowserRequest(request: IncomingMessage, response: ServerResponse): boolean {
    const hostHeader = request.headers.host;
    if (!hostHeader) {
      sendError(response, 400, 'invalid_host', 'A local Host header is required.');
      return false;
    }
    let hostname: string;
    try {
      hostname = new URL(`http://${hostHeader}`).hostname.toLowerCase();
    } catch {
      sendError(response, 400, 'invalid_host', 'Invalid Host header.');
      return false;
    }
    if (!['127.0.0.1', 'localhost'].includes(hostname)) {
      sendError(response, 403, 'host_forbidden', 'Nox AI accepts requests only through a loopback host.');
      return false;
    }
    const origin = request.headers.origin;
    if (origin && origin !== `http://${hostHeader}`) {
      sendError(response, 403, 'origin_forbidden', 'Cross-origin requests are not allowed.');
      return false;
    }
    if (request.method === 'OPTIONS') {
      sendError(response, 405, 'method_not_allowed', 'Cross-origin preflight requests are not supported.');
      return false;
    }
    return true;
  }

  private getAuthMode(): 'local' | 'token' {
    return (process.env.NOX_AUTH_MODE ?? 'local').toLowerCase() === 'token' ? 'token' : 'local';
  }

  private resolveMemoryIdentity(
    request: IncomingMessage,
    url: URL,
    response: ServerResponse
  ): { userId: string } | null {
    const authMode = this.getAuthMode();
    const input = {
      authorizationHeader: request.headers.authorization ?? null,
      userIdHeader: request.headers['x-nox-user-id'] as string | null,
      queryUserId: url.searchParams.get('userId'),
    };

    if (
      authMode === 'local'
      && !input.userIdHeader
      && !input.queryUserId
      && (url.pathname.startsWith('/api/v1/sovereign/') || url.pathname.startsWith('/api/v1/studio/'))
      && input.authorizationHeader?.startsWith('Bearer ')
    ) {
      const candidate = input.authorizationHeader.slice('Bearer '.length).trim();
      const candBuf = Buffer.from(candidate, 'utf8');
      const tokBuf = Buffer.from(this.token, 'utf8');
      if (candBuf.length > 0 && candBuf.length === tokBuf.length && timingSafeEqual(candBuf, tokBuf)) {
        return { userId: 'local-user' };
      }
    }

    try {
      const identity = resolveRequestIdentity(input, {
        authMode,
        apiTokens: process.env.NOX_API_TOKENS,
      });
      return { userId: identity.userId };
    } catch (error) {
      if (error instanceof UnauthorizedIdentityError) {
        if (authMode === 'token') {
          sendError(response, 401, 'unauthorized', error.message);
        } else {
          sendError(response, 400, 'invalid_request', 'A userId is required.');
        }
        return null;
      }
      throw error;
    }
  }

  private resolveOperator(
    request: IncomingMessage,
    url: URL,
    response: ServerResponse,
  ): { operatorId: string } | null {
    const authMode = this.getAuthMode();
    const input = {
      authorizationHeader: request.headers.authorization ?? null,
      userIdHeader: request.headers['x-nox-user-id'] as string | null,
      queryUserId: url.searchParams.get('userId'),
    };
    try {
      const identity = resolveOperatorIdentity(input, {
        authMode,
        apiTokens: process.env.NOX_API_TOKENS,
        adminTokens: process.env.NOX_ADMIN_TOKENS,
      });
      return { operatorId: identity.operatorId };
    } catch (error) {
      if (error instanceof UnauthorizedIdentityError) {
        sendError(response, 401, 'unauthorized', error.message);
        return null;
      }
      if (error instanceof OperatorAccessDeniedError) {
        void this.ensurePlatform().then((platform) =>
          platform.auditLogger.log({
            actor: 'unknown',
            action: 'labs.operator.denied',
            target: url.pathname,
            outcome: 'denied',
            metadata: { reason: error.message },
          }),
        ).catch(() => undefined);
        sendError(response, 403, 'forbidden', error.message);
        return null;
      }
      throw error;
    }
  }

  public async ensurePlatform(): Promise<NoxPlatform> {
    let platform = this.platform;
    if (!platform) {
      platform = await createNoxPlatform({
        modelConfig: this.modelConfigOverrides as Record<string, unknown> | undefined,
        dataDir: this.dataDirectory,
      });
      this.platform = platform;
      this.platformInitialized = true;
    }
    return platform;
  }

  private clientKey(request: IncomingMessage): string {
    const ip = extractClientIp(request.socket.remoteAddress, request.headers['x-forwarded-for'] as string | undefined, this.trustProxy);
    return ip;
  }

  private limiterForPath(pathname: string): SlidingWindowRateLimiter | null {
    if (pathname === '/api/v1/platform/chat' || pathname === '/api/v1/platform/chat/stream' || /^\/api\/v1\/conversations\/[^/]+\/messages\/stream$/i.test(pathname) || pathname === '/v1/chat/completions' || pathname === '/api/chat') {
      return this.chatLimiter;
    }
    if (pathname === '/api/v1/studio/jobs' || pathname.startsWith('/v1/images') || pathname.startsWith('/v1/audio') || pathname.startsWith('/v1/videos')) {
      return this.studioLimiter;
    }
    if (pathname.startsWith('/api/v1/knowledge/') || pathname.startsWith('/api/v1/studio/') || pathname.startsWith('/api/v1/memory') || pathname.startsWith('/api/v1/conversations') || pathname.startsWith('/api/v1/mcp/') || pathname.startsWith('/api/v1/research/') || pathname.startsWith('/api/v1/workspaces') || pathname.startsWith('/api/v1/prime/') || pathname.startsWith('/api/v1/control/') || pathname.startsWith('/api/v1/dev/') || pathname.startsWith('/api/v1/data/') || pathname.startsWith('/api/v1/plugins') || pathname.startsWith('/api/v1/labs/evals') || pathname.startsWith('/api/v1/labs/dataset/') || pathname.startsWith('/api/v1/hardware/') || pathname.startsWith('/api/v1/models/') || pathname.startsWith('/api/v1/sovereign/') || pathname.startsWith('/api/v1/finops/') || pathname.startsWith('/v1/')) {
      return this.generalLimiter;
    }
    return null;
  }

  private isRateLimited(pathname: string, request: IncomingMessage, response?: ServerResponse): boolean {
    const limiter = this.limiterForPath(pathname);
    if (!limiter) return false;
    const result = limiter.check(this.clientKey(request));
    if (result.allowed) return false;
    if (response) {
      const headers = limiter.toHeaders(result);
      for (const [name, value] of Object.entries(headers)) {
        response.setHeader(name, value);
      }
      sendError(response, 429, 'RATE_LIMIT_EXCEEDED', 'Rate limit exceeded. Retry later.');
    }
    return true;
  }

  private async consumeQuota(userId: string, action: QuotaAction, response: ServerResponse): Promise<boolean> {
    const platform = await this.ensurePlatform();
    const { allowed, status } = await platform.quotaManager.consume(userId, action);
    if (!allowed) {
      sendJson(response, 429, {
        error: { code: 'QUOTA_EXCEEDED', message: 'Daily quota exceeded.' },
        remaining: status.remaining,
        limit: status.limit,
        resetAt: status.resetAt,
      });
      return false;
    }
    return true;
  }

  private async refundOnFailure(platform: NoxPlatform, userId: string, jobId: string, amount: number): Promise<void> {
    const check = setInterval(() => {
      void platform.studioRunner.getJobStatus(userId, jobId).then((job) => {
        if (job && (job.status === 'failed' || job.status === 'cancelled')) {
          clearInterval(check);
          void platform.quotaManager.refund(userId, amount, `studio:${jobId}:${job.status}`);
        }
      }).catch(() => undefined);
    }, 2000);
    setTimeout(() => clearInterval(check), 10 * 60_000).unref?.();
  }

  private async handle(request: IncomingMessage, response: ServerResponse, options: { skipBrowserGuard?: boolean } = {}): Promise<void> {
    applySecurityHeaders(response);

    const url = new URL(request.url ?? '/', `http://${request.headers.host}`);

    // Vercel rewrites replace req.url with the destination (/api/index.js), so the
    // original request path is forwarded via the __nox_path query parameter.
    // Restore it before routing/auth/rate-limiting, rejecting malformed values
    // (open-redirect / protocol-relative) and preserving all other query params.
    const originalPath = url.searchParams.get('__nox_path');
    if (originalPath !== null) {
      if (!/^\/(?!\/)/.test(originalPath)) {
        sendError(response, 400, 'invalid_request', 'Invalid __nox_path value.');
        return;
      }
      url.searchParams.delete('__nox_path');
      url.pathname = originalPath;
    }

    if (request.method === 'OPTIONS') {
      const allowed = applyCorsHeaders(request, response, this.corsConfig);
      if (!allowed) {
        sendError(response, 403, 'origin_forbidden', 'Origin is not allowed.');
        return;
      }
      response.writeHead(204);
      response.end();
      return;
    }
    applyCorsHeaders(request, response, this.corsConfig);

    if (url.pathname === '/healthz' && request.method === 'GET') {
      sendJson(response, 200, { status: 'ok', timestamp: new Date().toISOString() });
      return;
    }

    if (url.pathname === '/readyz' && request.method === 'GET') {
      if (this.shuttingDown) {
        sendJson(response, 503, { ready: false, shuttingDown: true });
        return;
      }
      const platform = await this.ensurePlatform();
      const status = platform.status();
      sendJson(response, 200, {
        ready: true,
        skillsLoaded: status.skills.loaded,
        modulesReady: status.modules.filter((m) => m.ready).length,
      });
      return;
    }

    if (!options.skipBrowserGuard && !this.validateBrowserRequest(request, response)) {
      return;
    }

    if (this.isRateLimited(url.pathname, request, response)) {
      return;
    }

    // Platform status
    if (url.pathname === '/api/v1/platform/status' && request.method === 'GET') {
      const platform = await this.ensurePlatform();
      sendJson(response, 200, platform.status());
      return;
    }

    if (url.pathname === '/api/v1/platform/providers' && request.method === 'GET') {
      const platform = await this.ensurePlatform();
      const fallbackOrder = (process.env.NOX_ROUTER_FALLBACK_ORDER ?? '').split(',').map((s) => s.trim()).filter((s) => s.length > 0);
      sendJson(response, 200, { providers: platform.listProviders(), fallbackOrder });
      return;
    }

    if (url.pathname === '/api/v1/quota' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, url, response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const status = await platform.quotaManager.getStatus(identity.userId);
      sendJson(response, 200, status);
      return;
    }

    if (url.pathname === '/api/v1/skills' && request.method === 'GET') {
      const platform = await this.ensurePlatform();
      const skills = platform.skillRegistry.listSkills().map((skill) => ({
        id: skill.manifest.id,
        name: skill.manifest.name,
        domain: skill.manifest.domain,
        description: skill.manifest.description,
        triggers: [...skill.manifest.triggers],
        permissionLevel: skill.manifest.permissionLevel,
      }));
      sendJson(response, 200, { skills });
      return;
    }

    if (url.pathname === '/api/v1/platform/chat' && request.method === 'POST') {
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.message !== 'string' || !body.message.trim()) {
        sendError(response, 400, 'invalid_chat_request', 'A non-empty message is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      const chatUser = typeof body.userId === 'string' && body.userId.trim() ? body.userId.trim() : 'default';
      const quotaOk = await this.consumeQuota(chatUser, 'chat', response);
      if (!quotaOk) return;
      const chatRequest: PlatformChatRequest = {
        message: body.message.trim(),
        mode: typeof body.mode === 'string' ? body.mode : undefined,
        skillId: typeof body.skillId === 'string' ? body.skillId : undefined,
        userId: typeof body.userId === 'string' ? body.userId : undefined,
        enableWebSearch: typeof body.enableWebSearch === 'boolean' ? body.enableWebSearch : undefined,
        enableKnowledgeRag: typeof body.enableKnowledgeRag === 'boolean' ? body.enableKnowledgeRag : undefined,
        providerId: typeof body.providerId === 'string' ? body.providerId : undefined,
        privacyMode: (body.privacyMode === 'local' || body.privacyMode === 'hybrid' || body.privacyMode === 'cloud') ? body.privacyMode : undefined,
      };
      try {
        const result = await platform.chat(chatRequest);
        sendJson(response, 200, result);
      } catch (error) {
        if (error instanceof PrivacyPolicyViolationError) {
          sendError(response, 403, 'PRIVACY_POLICY_BLOCKED', error.message);
        } else if (error instanceof BudgetExceededError) {
          sendError(response, 402, 'FINOPS_BUDGET_EXCEEDED', error.message);
        } else {
          const message = error instanceof Error ? error.message : 'Chat request failed.';
          if (message.includes('Unknown skill') || message.includes('invalid mode')) {
            sendError(response, 400, 'invalid_request', message);
          } else {
            sendError(response, 500, 'internal_error', message);
          }
        }
      }
      return;
    }

    if (url.pathname === '/api/v1/platform/chat/stream' && request.method === 'POST') {
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.message !== 'string' || !body.message.trim()) {
        sendError(response, 400, 'invalid_chat_request', 'A non-empty message is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      const chatUser = typeof body.userId === 'string' && body.userId.trim() ? body.userId.trim() : 'default';
      const providerId = typeof body.providerId === 'string' ? body.providerId : undefined;
      if (providerId && !platform.listProviders().some((p) => p.id === providerId)) {
        sendError(response, 400, 'invalid_request', `Unknown provider: "${providerId}".`);
        return;
      }
      const quotaOk = await this.consumeQuota(chatUser, 'chat', response);
      if (!quotaOk) return;

      const chatRequest: PlatformChatRequest = {
        message: body.message.trim(),
        mode: typeof body.mode === 'string' ? body.mode : undefined,
        skillId: typeof body.skillId === 'string' ? body.skillId : undefined,
        userId: typeof body.userId === 'string' ? body.userId : undefined,
        enableWebSearch: typeof body.enableWebSearch === 'boolean' ? body.enableWebSearch : undefined,
        enableKnowledgeRag: typeof body.enableKnowledgeRag === 'boolean' ? body.enableKnowledgeRag : undefined,
        ...(providerId ? { providerId } : {}),
        privacyMode: (body.privacyMode === 'local' || body.privacyMode === 'hybrid' || body.privacyMode === 'cloud') ? body.privacyMode : undefined,
      };

      const iterator = platform.chatStream(chatRequest);
      let firstEvent: IteratorResult<unknown>;
      try {
        firstEvent = await iterator.next();
      } catch (error) {
        await platform.quotaManager.refund(chatUser, 1, 'stream_pre_flight_blocked');
        if (error instanceof PrivacyPolicyViolationError) {
          sendError(response, 403, 'PRIVACY_POLICY_BLOCKED', error.message);
        } else if (error instanceof BudgetExceededError) {
          sendError(response, 402, 'FINOPS_BUDGET_EXCEEDED', error.message);
        } else {
          sendError(response, 500, 'internal_error', error instanceof Error ? error.message : 'Streaming failed.');
        }
        return;
      }

      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });

      const abortController = new AbortController();
      const onClose = (): void => abortController.abort();
      request.on('close', onClose);
      let emittedContent = false;
      try {
        if (!firstEvent.done) {
          const event = firstEvent.value as { type: string };
          if (event.type === 'content_delta') emittedContent = true;
          response.write(`data: ${JSON.stringify(event)}\n\n`);
        }
        for (;;) {
          const next = await iterator.next();
          if (next.done) break;
          const event = next.value;
          if (event.type === 'content_delta') emittedContent = true;
          if (event.type === 'error' && !emittedContent) {
            // Pre-token failure: refund quota.
            await platform.quotaManager.refund(chatUser, 1, 'stream_pre_token_failure');
          }
          response.write(`data: ${JSON.stringify(event)}\n\n`);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Streaming failed.';
        if (!emittedContent) {
          await platform.quotaManager.refund(chatUser, 1, 'stream_error');
        }
        response.write(`data: ${JSON.stringify({ type: 'error', message })}\n\n`);
      } finally {
        request.removeListener('close', onClose);
        response.end();
      }
      return;
    }

    if (url.pathname === '/v1/chat/completions' && request.method === 'POST') {
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.messages !== 'object' || !Array.isArray(body.messages)) {
        sendError(response, 400, 'invalid_request', 'A "messages" array is required.');
        return;
      }
      const messages = body.messages as Array<Record<string, unknown>>;
      const userMessages = messages
        .filter((m) => typeof m === 'object' && m !== null && m.role === 'user' && typeof m.content === 'string')
        .map((m) => ({ role: 'user' as const, content: String(m.content) }));
      if (userMessages.length === 0) {
        sendError(response, 400, 'invalid_request', 'At least one user message is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      const quotaOk = await this.consumeQuota('default', 'chat', response);
      if (!quotaOk) return;
      const lastUser = userMessages[userMessages.length - 1]!;
      const chatRequest: PlatformChatRequest = {
        message: lastUser.content,
        mode: typeof body.mode === 'string' ? body.mode : undefined,
        skillId: typeof body.skillId === 'string' ? body.skillId : undefined,
      };
      try {
        const result = await platform.chat(chatRequest);
        sendJson(response, 200, {
          id: `chatcmpl-${randomBytes(8).toString('hex')}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: 'nox-ai-core',
          choices: [{
            index: 0,
            message: { role: 'assistant', content: result.content },
            finish_reason: 'stop',
          }],
          usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        });
      } catch (error) {
        sendError(response, 500, 'internal_error', error instanceof Error ? error.message : 'Chat completion failed.');
      }
      return;
    }

    // ── M5: Branching Conversations & Context Budget routes ────────────────

    if (url.pathname === '/api/v1/conversations' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const conversations = platform.conversationStore.listConversations(identity.userId);
      sendJson(response, 200, { conversations });
      return;
    }

    if (url.pathname === '/api/v1/conversations' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body)) {
        sendError(response, 400, 'invalid_request', 'A JSON object body is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      const privacyMode = (body.privacyMode === 'local' || body.privacyMode === 'hybrid' || body.privacyMode === 'cloud')
        ? body.privacyMode
        : 'hybrid';
      const conversation = platform.conversationStore.createConversation(identity.userId, {
        title: typeof body.title === 'string' ? body.title : undefined,
        workspaceId: typeof body.workspaceId === 'string' ? body.workspaceId : null,
        privacyMode,
      });
      sendJson(response, 201, { conversation });
      return;
    }

    const v1ConvForkRoute = url.pathname.match(/^\/api\/v1\/conversations\/([^/]+)\/fork$/i);
    if (v1ConvForkRoute && request.method === 'POST') {
      const convId = decodeURIComponent(v1ConvForkRoute[1] ?? '');
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.forkFromMessageId !== 'string' || !body.forkFromMessageId.trim()) {
        sendError(response, 400, 'invalid_request', 'forkFromMessageId is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      const forked = platform.conversationStore.forkConversation(identity.userId, convId, body.forkFromMessageId.trim(), {
        title: typeof body.title === 'string' ? body.title : undefined,
      });
      if (!forked) {
        sendError(response, 404, 'conversation_not_found', 'Conversation or fork message not found.');
        return;
      }
      sendJson(response, 201, forked);
      return;
    }

    const v1ConvStreamRoute = url.pathname.match(/^\/api\/v1\/conversations\/([^/]+)\/messages\/stream$/i);
    if (v1ConvStreamRoute && request.method === 'POST') {
      const convId = decodeURIComponent(v1ConvStreamRoute[1] ?? '');
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request, 2 * 1024 * 1024);
      if (!isRecord(body) || typeof body.message !== 'string' || !body.message.trim()) {
        sendError(response, 400, 'invalid_chat_request', 'A non-empty message is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      if (!platform.conversationStore.getConversation(identity.userId, convId)) {
        sendError(response, 404, 'conversation_not_found', 'Conversation not found.');
        return;
      }
      const providerId = typeof body.providerId === 'string' ? body.providerId : undefined;
      if (providerId && !platform.listProviders().some((p) => p.id === providerId)) {
        sendError(response, 400, 'invalid_request', `Unknown provider: "${providerId}".`);
        return;
      }
      const quotaOk = await this.consumeQuota(identity.userId, 'chat', response);
      if (!quotaOk) return;

      const attachments = Array.isArray(body.attachments)
        ? body.attachments
            .filter((a): a is Record<string, unknown> => isRecord(a) && typeof a.name === 'string' && typeof a.content === 'string')
            .map((a, idx) => ({
              id: typeof a.id === 'string' ? a.id : `att-${idx}`,
              name: a.name as string,
              mimeType: typeof a.mimeType === 'string' ? a.mimeType : 'text/plain',
              content: (a.content as string).slice(0, 200_000),
            }))
        : undefined;

      const abortController = new AbortController();
      const onClose = (): void => abortController.abort();
      request.on('close', onClose);

      const iterator = platform.streamConversationMessage(identity.userId, convId, {
        message: body.message.trim(),
        parentMessageId: typeof body.parentMessageId === 'string' ? body.parentMessageId : null,
        mode: typeof body.mode === 'string' ? body.mode : undefined,
        skillId: typeof body.skillId === 'string' ? body.skillId : undefined,
        enableWebSearch: typeof body.enableWebSearch === 'boolean' ? body.enableWebSearch : undefined,
        enableKnowledgeRag: typeof body.enableKnowledgeRag === 'boolean' ? body.enableKnowledgeRag : undefined,
        ...(providerId ? { providerId } : {}),
        privacyMode: (body.privacyMode === 'local' || body.privacyMode === 'hybrid' || body.privacyMode === 'cloud') ? body.privacyMode : undefined,
        attachments,
        maxContextTokens: typeof body.maxContextTokens === 'number' && Number.isFinite(body.maxContextTokens) ? body.maxContextTokens : undefined,
        signal: abortController.signal,
      });

      let firstEvent: IteratorResult<unknown>;
      try {
        firstEvent = await iterator.next();
      } catch (error) {
        request.removeListener('close', onClose);
        await platform.quotaManager.refund(identity.userId, 1, 'conv_stream_pre_flight_blocked');
        if (error instanceof PrivacyPolicyViolationError) {
          sendError(response, 403, 'PRIVACY_POLICY_BLOCKED', error.message);
        } else if (error instanceof BudgetExceededError) {
          sendError(response, 402, 'FINOPS_BUDGET_EXCEEDED', error.message);
        } else {
          sendError(response, 500, 'internal_error', error instanceof Error ? error.message : 'Streaming failed.');
        }
        return;
      }

      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });

      let emittedContent = false;
      try {
        if (!firstEvent.done) {
          const event = firstEvent.value as { type: string };
          if (event.type === 'content_delta') emittedContent = true;
          response.write(`data: ${JSON.stringify(event)}\n\n`);
        }
        for (;;) {
          const next = await iterator.next();
          if (next.done) break;
          const event = next.value;
          if (event.type === 'content_delta') emittedContent = true;
          if (event.type === 'error' && !emittedContent) {
            await platform.quotaManager.refund(identity.userId, 1, 'conv_stream_pre_token_failure');
          }
          response.write(`data: ${JSON.stringify(event)}\n\n`);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Streaming failed.';
        if (!emittedContent) {
          await platform.quotaManager.refund(identity.userId, 1, 'conv_stream_error');
        }
        response.write(`data: ${JSON.stringify({ type: 'error', message })}\n\n`);
      } finally {
        request.removeListener('close', onClose);
        response.end();
      }
      return;
    }

    const v1ConvRoute = url.pathname.match(/^\/api\/v1\/conversations\/([^/]+)$/i);
    if (v1ConvRoute && request.method === 'GET') {
      const convId = decodeURIComponent(v1ConvRoute[1] ?? '');
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const thread = platform.conversationStore.getConversation(identity.userId, convId);
      if (!thread) {
        sendError(response, 404, 'conversation_not_found', 'Conversation not found.');
        return;
      }
      sendJson(response, 200, thread);
      return;
    }

    if (v1ConvRoute && request.method === 'DELETE') {
      const convId = decodeURIComponent(v1ConvRoute[1] ?? '');
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const deleted = platform.conversationStore.deleteConversation(identity.userId, convId);
      if (!deleted) {
        sendError(response, 404, 'conversation_not_found', 'Conversation not found.');
        return;
      }
      sendJson(response, 200, { deleted: true });
      return;
    }

    // POST /api/v1/memory - Create a new memory record for the authenticated user
    if (url.pathname === '/api/v1/memory' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.content !== 'string' || !body.content.trim()) {
        sendError(response, 400, 'invalid_request', 'Memory content is required.');
        return;
      }
      if (typeof body.scope !== 'string' || !['short_term', 'long_term_opt_in', 'project', 'working', 'knowledge_rag'].includes(body.scope)) {
        sendError(response, 400, 'invalid_scope', 'Invalid memory scope.');
        return;
      }
      const platform = await this.ensurePlatform();
      const recordId = `${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`;
      const record = {
        id: recordId,
        userId: identity.userId,
        scope: body.scope as 'short_term' | 'long_term_opt_in' | 'project' | 'working' | 'knowledge_rag',
        content: body.content.trim(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      try {
        platform.memory.upsert(record);
        await platform.auditLogger.log({
          actor: identity.userId,
          action: 'memory.create',
          target: recordId,
          outcome: 'success',
          metadata: { scope: body.scope },
        });
      } catch (error) {
        if (error instanceof Error && error.name === 'MemoryPrivacyError') {
          sendError(response, 400, 'memory_disabled', 'User memory is disabled.');
          return;
        }
        await platform.auditLogger.log({
          actor: identity.userId,
          action: 'memory.create',
          target: recordId,
          outcome: 'denied',
          metadata: { scope: body.scope, error: error instanceof Error ? error.message : 'unknown' },
        });
        sendError(response, 500, 'internal_error', 'Failed to save memory record.');
        return;
      }
      sendJson(response, 201, { record });
      return;
    }

    if (url.pathname === '/api/v1/memory' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const records = platform.memory.listForUser(identity.userId);
      sendJson(response, 200, { records });
      return;
    }

    if (url.pathname === '/api/v1/memory/export' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const records = platform.memory.exportUserData(identity.userId);
      sendJson(response, 200, { records });
      return;
    }

    const memoryDeleteRoute = url.pathname.match(/^\/api\/v1\/memory\/([^/]+)$/i);
    if (memoryDeleteRoute && request.method === 'DELETE') {
      const recordId = decodeURIComponent(memoryDeleteRoute[1] ?? '');
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      try {
        const deleted = platform.memory.delete(identity.userId, 'working', recordId);
        if (!deleted) {
          sendError(response, 404, 'memory_not_found', 'Memory record not found.');
          return;
        }
        sendJson(response, 200, { deleted: true });
      } catch (error) {
        if (error instanceof Error && error.name === 'MemoryPrivacyError') {
          sendError(response, 404, 'memory_not_found', 'Memory record not found.');
        } else {
          sendError(response, 500, 'internal_error', 'Memory delete failed.');
        }
      }
      return;
    }

    // ── /api/v1/memory/v2/* — M3 SQLite Memory Engine ──────────────────────

    if (url.pathname === '/api/v1/memory/v2/items' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const searchParams = url.searchParams;
      const q = searchParams.get('q') ?? '';
      const limit = Math.min(Number(searchParams.get('limit') ?? '20'), 100);
      const offset = Math.max(Number(searchParams.get('offset') ?? '0'), 0);
      const results = platform.memoryEngine.search({
        userId: identity.userId,
        query: q,
        workspaceId: searchParams.get('workspaceId') ?? undefined,
        kind: searchParams.get('kind') ?? undefined,
        provenance: searchParams.get('provenance') ?? undefined,
        status: searchParams.get('status') ?? undefined,
        limit,
        offset,
        includeVector: false,
      });
      sendJson(response, 200, { items: results, count: results.length });
      return;
    }

    if (url.pathname === '/api/v1/memory/v2/items' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.content !== 'string' || !body.content.trim()) {
        sendError(response, 400, 'invalid_request', 'Memory content is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      const { memory, deduplicated, contradictions } = platform.memoryEngine.addMemory({
        userId: identity.userId,
        workspaceId: (body.workspaceId as string | null | undefined) ?? null,
        kind: (body.kind as string | undefined) ?? 'semantic',
        provenance: (body.provenance as string | undefined) ?? 'extracted',
        content: body.content.trim(),
        confidence: typeof body.confidence === 'number' ? body.confidence : 1,
        sourceRef: (body.sourceRef as string | null | undefined) ?? null,
        contentHash: (body.contentHash as string | null | undefined) ?? null,
        contradictsId: (body.contradictsId as string | null | undefined) ?? null,
        expiresAt: (body.expiresAt as string | null | undefined) ?? null,
      });
      await platform.auditLogger.log({
        actor: identity.userId,
        action: 'memory.create',
        target: memory.id,
        outcome: 'success',
        metadata: { kind: memory.kind, provenance: memory.provenance, deduplicated },
      });
      sendJson(response, 201, { memory, deduplicated, contradictions });
      return;
    }

    const memoryItemRoute = url.pathname.match(/^\/api\/v1\/memory\/v2\/items\/([^/]+)$/i);
    if (memoryItemRoute && request.method === 'PATCH') {
      const recordId = decodeURIComponent(memoryItemRoute[1] ?? '');
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body)) {
        sendError(response, 400, 'invalid_request', 'Request body must be valid JSON.');
        return;
      }
      const platform = await this.ensurePlatform();
      const updated = platform.memoryEngine.updateMemory(identity.userId, recordId, {
        kind: (body.kind as string | null | undefined),
        provenance: (body.provenance as string | null | undefined),
        content: (body.content as string | undefined),
        confidence: (body.confidence as number | undefined),
        status: (body.status as string | null | undefined),
        sourceRef: (body.sourceRef as string | null | undefined),
        contentHash: (body.contentHash as string | null | undefined),
        contradictsId: (body.contradictsId as string | null | undefined),
        expiresAt: (body.expiresAt as string | null | undefined),
      });
      if (!updated) {
        sendError(response, 404, 'memory_not_found', 'Memory record not found.');
        return;
      }
      await platform.auditLogger.log({
        actor: identity.userId,
        action: 'memory.edit',
        target: recordId,
        outcome: 'success',
      });
      sendJson(response, 200, { memory: updated });
      return;
    }

    if (memoryItemRoute && request.method === 'DELETE') {
      const recordId = decodeURIComponent(memoryItemRoute[1] ?? '');
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const deleted = platform.memoryEngine.deleteMemory(identity.userId, recordId);
      if (!deleted) {
        sendError(response, 404, 'memory_not_found', 'Memory record not found.');
        return;
      }
      await platform.auditLogger.log({
        actor: identity.userId,
        action: 'memory.delete',
        target: recordId,
        outcome: 'success',
      });
      sendJson(response, 200, { deleted: true });
      return;
    }

    if (url.pathname === '/api/v1/memory/v2/graph' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const nodes = platform.memoryEngine.listKnowledgeNodes(identity.userId);
      const edges = platform.memoryEngine.listKnowledgeEdges(identity.userId);
      sendJson(response, 200, { nodes, edges });
      return;
    }

    if (url.pathname === '/api/v1/memory/v2/graph' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body)) {
        sendError(response, 400, 'invalid_request', 'Request body must be valid JSON.');
        return;
      }
      const platform = await this.ensurePlatform();
      const action = String(body.action ?? '');
      if (action === 'add_node') {
        if (typeof body.entityType !== 'string' || typeof body.name !== 'string') {
          sendError(response, 400, 'invalid_request', 'entityType and name are required.');
          return;
        }
        const node = platform.memoryEngine.addKnowledgeNode(
          identity.userId,
          (body.workspaceId as string | null | undefined) ?? null,
          body.entityType,
          body.name,
          (body.propertiesJson as string | null | undefined) ?? null
        );
        await platform.auditLogger.log({ actor: identity.userId, action: 'graph.add_node', target: node.id, outcome: 'success' });
        sendJson(response, 201, { node });
        return;
      }
      if (action === 'add_edge') {
        if (typeof body.sourceNodeId !== 'string' || typeof body.targetNodeId !== 'string' || typeof body.relation !== 'string') {
          sendError(response, 400, 'invalid_request', 'sourceNodeId, targetNodeId and relation are required.');
          return;
        }
        const edge = platform.memoryEngine.addKnowledgeEdge(
          identity.userId,
          body.sourceNodeId,
          body.targetNodeId,
          body.relation,
          typeof body.weight === 'number' ? body.weight : 1,
          (body.evidenceMemoryId as string | null | undefined) ?? null
        );
        await platform.auditLogger.log({ actor: identity.userId, action: 'graph.add_edge', target: edge.id, outcome: 'success' });
        sendJson(response, 201, { edge });
        return;
      }
      sendError(response, 400, 'invalid_request', 'Unknown graph action.');
      return;
    }

    if (url.pathname === '/api/v1/memory/v2/folders' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const folders = platform.memoryEngine.listFolders(identity.userId);
      sendJson(response, 200, { folders });
      return;
    }

    if (url.pathname === '/api/v1/memory/v2/folders' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.rootPath !== 'string') {
        sendError(response, 400, 'invalid_request', 'rootPath is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      const result = platform.memoryEngine.createFolder(identity.userId, (body.workspaceId as string | null | undefined) ?? null, body.rootPath);
      // Note: createFolder does not validate; validation done in FolderIndexer.authorizeFolder.
      // For the v2 API we persist then expect the client to call /folders/:id/reindex to actually index.
      await platform.auditLogger.log({ actor: identity.userId, action: 'folder.add', target: result.id, outcome: 'success' });
      sendJson(response, 201, { folder: result });
      return;
    }

    const folderRoute = url.pathname.match(/^\/api\/v1\/memory\/v2\/folders\/([^/]+)\/reindex$/i);
    if (folderRoute && request.method === 'POST') {
      const folderId = decodeURIComponent(folderRoute[1] ?? '');
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const folder = platform.memoryEngine.getFolder(identity.userId, folderId);
      if (!folder) {
        sendError(response, 404, 'folder_not_found', 'Folder not found.');
        return;
      }
      const indexer = new FolderIndexer(platform.memoryEngine);
      const result = await indexer.indexFolder({
        userId: identity.userId,
        folderId,
        workspaceId: folder.workspaceId,
        rootPath: folder.rootPath,
        engine: platform.memoryEngine,
      });
      if (!result.ok) {
        sendError(response, 400, result.code, result.message);
        return;
      }
      sendJson(response, 200, { folderId, stats: result.stats });
      return;
    }

    const folderDeleteRoute = url.pathname.match(/^\/api\/v1\/memory\/v2\/folders\/([^/]+)$/i);
    if (folderDeleteRoute && request.method === 'DELETE') {
      const folderId = decodeURIComponent(folderDeleteRoute[1] ?? '');
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const deleted = platform.memoryEngine.deleteFolder(identity.userId, folderId);
      if (!deleted) {
        sendError(response, 404, 'folder_not_found', 'Folder not found.');
        return;
      }
      await platform.auditLogger.log({ actor: identity.userId, action: 'folder.delete', target: folderId, outcome: 'success' });
      sendJson(response, 200, { deleted: true });
      return;
    }

    if (url.pathname === '/api/v1/memory/v2/export' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const snapshot = platform.memoryEngine.exportSnapshot(identity.userId);
      await platform.auditLogger.log({ actor: identity.userId, action: 'memory.export', target: identity.userId, outcome: 'success' });
      sendJson(response, 200, snapshot);
      return;
    }

    if (url.pathname === '/api/v1/memory/v2/import' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request, 4 * 1024 * 1024);
      const platform = await this.ensurePlatform();
      try {
        const { imported } = platform.memoryEngine.importSnapshot(identity.userId, body);
        await platform.auditLogger.log({ actor: identity.userId, action: 'memory.import', target: identity.userId, outcome: 'success' });
        sendJson(response, 200, { imported });
        return;
      } catch (error) {
        await platform.auditLogger.log({ actor: identity.userId, action: 'memory.import', target: identity.userId, outcome: 'denied' });
        sendError(response, 400, 'invalid_import', error instanceof Error ? error.message : 'Import failed.');
        return;
      }
    }

    // POST /api/v1/knowledge/documents - ingest a knowledge document
    if (url.pathname === '/api/v1/knowledge/documents' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request, 2 * 1024 * 1024);
      if (!isRecord(body) || typeof body.title !== 'string' || !body.title.trim()) {
        sendError(response, 400, 'invalid_request', 'A non-empty title is required.');
        return;
      }
      if (typeof body.content !== 'string' || !body.content.trim()) {
        sendError(response, 400, 'invalid_request', 'A non-empty content is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      try {
        const doc = await platform.rag.ingestDocument(identity.userId, {
          title: body.title.trim(),
          content: body.content.trim(),
        });
        await platform.auditLogger.log({
          actor: identity.userId,
          action: 'knowledge.ingest',
          target: doc.id,
          outcome: 'success',
          metadata: { title: body.title.trim() },
        });
        sendJson(response, 201, { document: doc });
      } catch (error) {
        await platform.auditLogger.log({
          actor: identity.userId,
          action: 'knowledge.ingest',
          target: 'unknown',
          outcome: 'denied',
          metadata: { error: error instanceof Error ? error.message : 'unknown' },
        });
        sendError(response, 500, 'internal_error', 'Failed to ingest knowledge document.');
      }
      return;
    }

    // GET /api/v1/knowledge/documents - list knowledge documents for the authenticated user
    if (url.pathname === '/api/v1/knowledge/documents' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const documents = platform.rag.listDocuments(identity.userId);
      sendJson(response, 200, { documents });
      return;
    }

    // DELETE /api/v1/knowledge/documents/:id - delete a knowledge document
    const knowledgeDeleteRoute = url.pathname.match(/^\/api\/v1\/knowledge\/documents\/([^/]+)$/i);
    if (knowledgeDeleteRoute && request.method === 'DELETE') {
      const documentId = decodeURIComponent(knowledgeDeleteRoute[1] ?? '');
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      try {
        const deleted = await platform.rag.deleteDocument(identity.userId, documentId);
        if (!deleted) {
          sendError(response, 404, 'knowledge_document_not_found', 'Knowledge document not found.');
          return;
        }
        sendJson(response, 200, { deleted: true });
      } catch (error) {
        if (error instanceof Error && error.name === 'MemoryPrivacyError') {
          sendError(response, 404, 'knowledge_document_not_found', 'Knowledge document not found.');
          return;
        }
        sendError(response, 500, 'internal_error', 'Knowledge document delete failed.');
      }
      return;
    }

    // POST /api/v1/knowledge/search - search knowledge documents
    if (url.pathname === '/api/v1/knowledge/search' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.query !== 'string' || !body.query.trim()) {
        sendError(response, 400, 'invalid_request', 'A non-empty query is required.');
        return;
      }
      const topK = typeof body.topK === 'number' && Number.isFinite(body.topK) && body.topK > 0 ? body.topK : 10;
      const searchMode = (typeof body.searchMode === 'string' && ['hybrid', 'bm25'].includes(body.searchMode)) ? (body.searchMode as 'hybrid' | 'bm25') : undefined;
      const platform = await this.ensurePlatform();
      const result = await platform.rag.search(identity.userId, body.query.trim(), { topK, searchMode });
      sendJson(response, 200, result);
      return;
    }

    // ── M4: Hardware, Models & FinOps routes ──────────────────────────────

    if (url.pathname === '/api/v1/hardware/profile' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const refresh = url.searchParams.get('refresh') === '1';
      const profile = await platform.hardwareProfiler.getProfile(refresh);
      sendJson(response, 200, { profile });
      return;
    }

    if (url.pathname === '/api/v1/models/recommendations' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const contextLengthRaw = Number(url.searchParams.get('contextLength') ?? '8192');
      const contextLength = Number.isFinite(contextLengthRaw) && contextLengthRaw > 0 ? contextLengthRaw : 8192;
      const profile = await platform.hardwareProfiler.getProfile(false);
      const recommendations = await platform.modelRecommender.recommend(profile, { contextLength });
      sendJson(response, 200, { profile, contextLength, recommendations });
      return;
    }

    if (url.pathname === '/api/v1/models/local' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const runtimes = await platform.localRuntimeManager.detectRuntimes();
      sendJson(response, 200, runtimes);
      return;
    }

    if (url.pathname === '/api/v1/models/local/unload' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.runtime !== 'string' || typeof body.model !== 'string') {
        sendError(response, 400, 'invalid_request', 'runtime and model are required.');
        return;
      }
      const runtime = body.runtime === 'ollama' || body.runtime === 'llama.cpp' ? body.runtime : null;
      if (!runtime) {
        sendError(response, 400, 'invalid_request', 'runtime must be "ollama" or "llama.cpp".');
        return;
      }
      const platform = await this.ensurePlatform();
      const result = await platform.localRuntimeManager.unloadModel(runtime, body.model);
      await platform.auditLogger.log({ actor: identity.userId, action: 'models.unload', target: body.model, outcome: result.ok ? 'success' : 'error' });
      sendJson(response, 200, result);
      return;
    }

    if (url.pathname === '/api/v1/models/local/benchmark' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.runtime !== 'string' || typeof body.model !== 'string') {
        sendError(response, 400, 'invalid_request', 'runtime and model are required.');
        return;
      }
      const runtime = body.runtime === 'ollama' || body.runtime === 'llama.cpp' ? body.runtime : null;
      if (!runtime) {
        sendError(response, 400, 'invalid_request', 'runtime must be "ollama" or "llama.cpp".');
        return;
      }
      const platform = await this.ensurePlatform();
      try {
        const result = await platform.localRuntimeManager.benchmarkModel(runtime, body.model);
        sendJson(response, 200, { benchmark: result });
      } catch (error) {
        sendError(response, 502, 'benchmark_failed', error instanceof Error ? error.message : 'Benchmark failed.');
      }
      return;
    }

    if (url.pathname === '/api/v1/finops/summary' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const summary = platform.finopsLedger.summary(identity.userId);
      sendJson(response, 200, summary);
      return;
    }

    if (url.pathname === '/api/v1/finops/budget' && request.method === 'PUT') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.dailyUsdLimit !== 'number' || typeof body.monthlyUsdLimit !== 'number') {
        sendError(response, 400, 'invalid_request', 'dailyUsdLimit and monthlyUsdLimit numbers are required.');
        return;
      }
      const platform = await this.ensurePlatform();
      platform.finopsLedger.setBudget(identity.userId, { dailyUsdLimit: body.dailyUsdLimit, monthlyUsdLimit: body.monthlyUsdLimit });
      await platform.auditLogger.log({ actor: identity.userId, action: 'finops.budget.set', target: identity.userId, outcome: 'success' });
      sendJson(response, 200, { budget: platform.finopsLedger.getBudget(identity.userId) });
      return;
    }

    // ── M13–M16: Sovereign Local AI & Model Hub routes ─────────────────────

    if (url.pathname === '/api/v1/sovereign/status' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const [engine, binaries] = await Promise.all([
        platform.sovereignEngine.getStatus(),
        platform.binaryManager.getStatus(),
      ]);
      sendJson(response, 200, {
        engine,
        binaries,
        embeddings: {
          id: platform.sovereignEmbeddings.id,
          model: platform.sovereignEmbeddings.model,
          configured: platform.sovereignEmbeddings.isConfigured(),
        },
        cloud: platform.sovereignCloud.getStatus(),
        installedModels: platform.modelHub.listInstalled(),
      });
      return;
    }

    if (url.pathname === '/api/v1/sovereign/onboarding' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const onboarding = await platform.sovereignEngine.getOnboardingState();
      sendJson(response, 200, onboarding);
      return;
    }

    if (url.pathname === '/api/v1/sovereign/setup' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      const catalogId = isRecord(body) && typeof body.catalogId === 'string' && body.catalogId.trim()
        ? body.catalogId.trim()
        : undefined;
      const allowBinaryDownload = isRecord(body) && typeof body.allowBinaryDownload === 'boolean'
        ? body.allowBinaryDownload
        : undefined;
      const platform = await this.ensurePlatform();
      const result = await platform.sovereignEngine.setupRecommended({ catalogId, allowBinaryDownload });
      await platform.auditLogger.log({
        actor: identity.userId,
        action: 'sovereign.setup',
        target: result.modelId ?? catalogId ?? 'recommended',
        outcome: result.ok ? 'success' : 'error',
        ...(result.errorCode ? { metadata: { errorCode: result.errorCode } } : {}),
      });
      if (!result.ok) {
        const status = result.errorCode === 'BINARY_NOT_FOUND' ? 424 : 502;
        sendJson(response, status, { error: { code: result.errorCode ?? 'SETUP_FAILED', message: result.message }, ...result });
        return;
      }
      sendJson(response, 200, result);
      return;
    }

    if (url.pathname === '/api/v1/sovereign/catalog' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const profile = await platform.hardwareProfiler.getProfile(false);
      sendJson(response, 200, {
        models: platform.modelHub.listCatalog(),
        recommendationId: platform.modelHub.recommendCatalogId(profile),
      });
      return;
    }

    if (url.pathname === '/api/v1/sovereign/models' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      sendJson(response, 200, {
        models: platform.modelHub.listInstalled(),
        activeModelId: platform.sovereignEngine.getLastActiveModelId(),
      });
      return;
    }

    if (url.pathname === '/api/v1/sovereign/models/download' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.catalogId !== 'string' || !body.catalogId.trim()) {
        sendError(response, 400, 'invalid_request', 'catalogId string is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      try {
        const model = await platform.modelHub.downloadModel(body.catalogId.trim(), {
          ...(typeof body.expectedSha256 === 'string' ? { expectedSha256: body.expectedSha256 } : {}),
        });
        await platform.auditLogger.log({ actor: identity.userId, action: 'sovereign.model.download', target: model.id, outcome: 'success' });
        sendJson(response, 201, { model });
      } catch (err) {
        if (err instanceof ModelHubError) {
          sendError(response, err.code === 'UNKNOWN_CATALOG_MODEL' ? 404 : 400, err.code, err.message);
          return;
        }
        sendError(response, 502, 'MODEL_DOWNLOAD_FAILED', err instanceof Error ? err.message : 'Download failed.');
      }
      return;
    }

    if (url.pathname === '/api/v1/sovereign/models/import' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.path !== 'string' || !body.path.trim()) {
        sendError(response, 400, 'invalid_request', 'A valid local .gguf file path is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      try {
        const validRoles: SovereignModelRole[] = ['chat', 'coding', 'reasoning', 'embedding', 'audio', 'image'];
        const role = typeof body.role === 'string' && validRoles.includes(body.role as SovereignModelRole)
          ? (body.role as SovereignModelRole)
          : undefined;
        const model = await platform.modelHub.importLocalModel(body.path.trim(), {
          ...(typeof body.name === 'string' ? { name: body.name } : {}),
          ...(role ? { role } : {}),
          ...(typeof body.id === 'string' ? { id: body.id } : {}),
          ...(typeof body.copyFile === 'boolean' ? { copyFile: body.copyFile } : {}),
        });
        await platform.auditLogger.log({ actor: identity.userId, action: 'sovereign.model.import', target: model.id, outcome: 'success' });
        sendJson(response, 201, { model });
      } catch (err) {
        if (err instanceof ModelHubError) {
          sendError(response, 400, err.code, err.message);
          return;
        }
        sendError(response, 500, 'MODEL_IMPORT_FAILED', err instanceof Error ? err.message : 'Import failed.');
      }
      return;
    }

    if (url.pathname === '/api/v1/sovereign/models/start' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.modelId !== 'string' || !body.modelId.trim()) {
        sendError(response, 400, 'invalid_request', 'modelId string is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      try {
        const status = await platform.sovereignEngine.startModel(body.modelId.trim(), {
          ...(typeof body.contextSize === 'number' ? { contextSize: body.contextSize } : {}),
          ...(typeof body.gpuLayers === 'number' ? { gpuLayers: body.gpuLayers } : {}),
        });
        await platform.auditLogger.log({ actor: identity.userId, action: 'sovereign.engine.start', target: body.modelId.trim(), outcome: 'success' });
        sendJson(response, 200, { status });
      } catch (err) {
        if (err instanceof SovereignEngineError) {
          const httpCode = err.code === 'MODEL_NOT_FOUND' ? 404 : err.code === 'BINARY_NOT_FOUND' ? 424 : 500;
          sendError(response, httpCode, err.code, err.message);
          return;
        }
        sendError(response, 500, 'ENGINE_START_FAILED', err instanceof Error ? err.message : 'Failed to start Sovereign Engine.');
      }
      return;
    }

    if (url.pathname === '/api/v1/sovereign/models/stop' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      await platform.sovereignEngine.stop();
      await platform.auditLogger.log({ actor: identity.userId, action: 'sovereign.engine.stop', target: 'llama-server', outcome: 'success' });
      sendJson(response, 200, { status: await platform.sovereignEngine.getStatus() });
      return;
    }

    const sovereignModelDeleteMatch = /^\/api\/v1\/sovereign\/models\/([^/]+)$/.exec(url.pathname);
    if (sovereignModelDeleteMatch && request.method === 'DELETE') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const modelId = decodeURIComponent(sovereignModelDeleteMatch[1]);
      const platform = await this.ensurePlatform();
      const status = await platform.sovereignEngine.getStatus();
      if (status.running && status.modelId === modelId) {
        await platform.sovereignEngine.stop();
      }
      if (platform.sovereignEngine.getLastActiveModelId() === modelId) {
        platform.sovereignEngine.setLastActiveModelId(null);
      }
      const deleted = platform.modelHub.deleteModel(modelId);
      if (!deleted) {
        sendError(response, 404, 'MODEL_NOT_FOUND', `Installed model "${modelId}" was not found.`);
        return;
      }
      await platform.auditLogger.log({ actor: identity.userId, action: 'sovereign.model.delete', target: modelId, outcome: 'success' });
      sendJson(response, 200, { deleted: true, modelId });
      return;
    }

    if (url.pathname === '/api/v1/sovereign/binaries/download' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.kind !== 'string' || !(body.kind in BINARY_CATALOG)) {
        sendError(response, 400, 'invalid_request', `kind must be one of: ${Object.keys(BINARY_CATALOG).join(', ')}.`);
        return;
      }
      const platform = await this.ensurePlatform();
      try {
        const result = await platform.binaryManager.downloadBinary(body.kind as BinaryKind, {
          ...(typeof body.expectedSha256 === 'string' ? { expectedSha256: body.expectedSha256 } : {}),
        });
        await platform.auditLogger.log({ actor: identity.userId, action: 'sovereign.binary.download', target: body.kind, outcome: 'success' });
        sendJson(response, 200, { result });
      } catch (err) {
        if (err instanceof BinaryNotFoundError) {
          sendError(response, 400, err.code, err.message);
          return;
        }
        if (err instanceof BinaryChecksumError) {
          sendError(response, 422, err.code, err.message);
          return;
        }
        if (err instanceof SecurityError) {
          sendError(response, 403, 'SECURITY_ERROR', err.message);
          return;
        }
        sendError(response, 502, 'BINARY_DOWNLOAD_FAILED', err instanceof Error ? err.message : 'Binary download failed.');
      }
      return;
    }

    // ── M6/M7: MCP Client, Deep Research & NOXXIN PRIME DAG routes ─────────

    if (url.pathname === '/api/v1/mcp/servers' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      sendJson(response, 200, { servers: platform.mcpClient.listServers(identity.userId) });
      return;
    }

    if (url.pathname === '/api/v1/mcp/servers' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.name !== 'string' || typeof body.url !== 'string') {
        sendError(response, 400, 'invalid_request', 'name and url strings are required.');
        return;
      }
      const allowedTools = Array.isArray(body.allowedTools)
        ? body.allowedTools.filter((t): t is string => typeof t === 'string')
        : undefined;
      const platform = await this.ensurePlatform();
      try {
        const server = platform.mcpClient.registerServer(identity.userId, {
          name: body.name,
          url: body.url,
          ...(allowedTools ? { allowedTools } : {}),
        });
        await platform.auditLogger.log({ actor: identity.userId, action: 'mcp.server.register', target: server.id, outcome: 'success' });
        sendJson(response, 201, { server });
      } catch (err) {
        if (err instanceof SecurityError) {
          sendError(response, 400, 'security_blocked', err.message);
          return;
        }
        sendError(response, 400, 'invalid_request', err instanceof Error ? err.message : 'Unable to register MCP server.');
      }
      return;
    }

    const mcpServerDeleteMatch = /^\/api\/v1\/mcp\/servers\/([^/]+)$/.exec(url.pathname);
    if (mcpServerDeleteMatch && request.method === 'DELETE') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const serverId = decodeURIComponent(mcpServerDeleteMatch[1]);
      const platform = await this.ensurePlatform();
      const deleted = platform.mcpClient.deleteServer(identity.userId, serverId);
      if (!deleted) {
        sendError(response, 404, 'not_found', `MCP server "${serverId}" not found.`);
        return;
      }
      await platform.auditLogger.log({ actor: identity.userId, action: 'mcp.server.delete', target: serverId, outcome: 'success' });
      sendJson(response, 200, { deleted: true });
      return;
    }

    const mcpToolsMatch = /^\/api\/v1\/mcp\/servers\/([^/]+)\/tools$/.exec(url.pathname);
    if (mcpToolsMatch && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const serverId = decodeURIComponent(mcpToolsMatch[1]);
      const platform = await this.ensurePlatform();
      if (!platform.mcpClient.getServer(identity.userId, serverId)) {
        sendError(response, 404, 'not_found', `MCP server "${serverId}" not found.`);
        return;
      }
      try {
        const discovery = await platform.mcpClient.initializeAndListTools(identity.userId, serverId);
        sendJson(response, 200, discovery);
      } catch (err) {
        if (err instanceof SecurityError) {
          sendError(response, 403, 'security_blocked', err.message);
          return;
        }
        sendError(response, 502, 'mcp_error', err instanceof Error ? err.message : 'MCP tool discovery failed.');
      }
      return;
    }

    const mcpCallMatch = /^\/api\/v1\/mcp\/servers\/([^/]+)\/call$/.exec(url.pathname);
    if (mcpCallMatch && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const serverId = decodeURIComponent(mcpCallMatch[1]);
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.toolName !== 'string' || !body.toolName.trim()) {
        sendError(response, 400, 'invalid_request', 'toolName string is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      if (!platform.mcpClient.getServer(identity.userId, serverId)) {
        sendError(response, 404, 'not_found', `MCP server "${serverId}" not found.`);
        return;
      }
      try {
        const result = await platform.mcpClient.callTool(
          identity.userId,
          serverId,
          body.toolName.trim(),
          isRecord(body.arguments) ? body.arguments : {},
        );
        await platform.auditLogger.log({ actor: identity.userId, action: 'mcp.tool.call', target: `${serverId}:${body.toolName.trim()}`, outcome: 'success' });
        sendJson(response, 200, { result });
      } catch (err) {
        if (err instanceof PermissionRequiredError) {
          sendError(response, 403, 'permission_required', err.message);
          return;
        }
        if (err instanceof SecurityError) {
          sendError(response, 403, 'security_blocked', err.message);
          return;
        }
        sendError(response, 502, 'mcp_error', err instanceof Error ? err.message : 'MCP tool call failed.');
      }
      return;
    }

    if (url.pathname === '/api/v1/research/deep' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.query !== 'string' || !body.query.trim()) {
        sendError(response, 400, 'invalid_request', 'query string is required.');
        return;
      }
      const privacyMode = typeof body.privacyMode === 'string' && ['local', 'hybrid', 'cloud'].includes(body.privacyMode)
        ? (body.privacyMode as 'local' | 'hybrid' | 'cloud')
        : undefined;
      const platform = await this.ensurePlatform();
      try {
        const report = await platform.deepResearch.runResearch(identity.userId, {
          query: body.query,
          maxSubQueries: typeof body.maxSubQueries === 'number' ? body.maxSubQueries : undefined,
          maxSourcesPerQuery: typeof body.maxSourcesPerQuery === 'number' ? body.maxSourcesPerQuery : undefined,
          enableFetch: typeof body.enableFetch === 'boolean' ? body.enableFetch : undefined,
          privacyMode,
        });
        await platform.auditLogger.log({ actor: identity.userId, action: 'research.deep', target: report.id, outcome: 'success' });
        sendJson(response, 201, { report });
      } catch (err) {
        if (err instanceof PrivacyPolicyViolationError) {
          sendError(response, 403, err.code, err.message);
          return;
        }
        sendError(response, 400, 'research_error', err instanceof Error ? err.message : 'Deep research failed.');
      }
      return;
    }

    if (url.pathname === '/api/v1/research/reports' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const limitParam = Number(url.searchParams.get('limit') ?? 30);
      const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 100) : 30;
      const platform = await this.ensurePlatform();
      sendJson(response, 200, { reports: platform.deepResearch.listReports(identity.userId, limit) });
      return;
    }

    const researchGetMatch = /^\/api\/v1\/research\/reports\/([^/]+)$/.exec(url.pathname);
    if (researchGetMatch && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const reportId = decodeURIComponent(researchGetMatch[1]);
      const platform = await this.ensurePlatform();
      const report = platform.deepResearch.getReport(identity.userId, reportId);
      if (!report) {
        sendError(response, 404, 'not_found', `Research report "${reportId}" not found.`);
        return;
      }
      sendJson(response, 200, { report });
      return;
    }

    if (url.pathname === '/api/v1/workspaces' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      sendJson(response, 200, { workspaces: platform.primeOrchestrator.listWorkspaces(identity.userId) });
      return;
    }

    if (url.pathname === '/api/v1/workspaces' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.name !== 'string' || !body.name.trim()) {
        sendError(response, 400, 'invalid_request', 'Workspace name string is required.');
        return;
      }
      const privacyMode = typeof body.privacyMode === 'string' && ['local_only', 'hybrid', 'cloud_allowed'].includes(body.privacyMode)
        ? (body.privacyMode as 'local_only' | 'hybrid' | 'cloud_allowed')
        : 'hybrid';
      const platform = await this.ensurePlatform();
      const workspace = platform.primeOrchestrator.createWorkspace(identity.userId, {
        name: body.name,
        rootPath: typeof body.rootPath === 'string' ? body.rootPath : null,
        privacyMode,
      });
      await platform.auditLogger.log({ actor: identity.userId, action: 'workspace.create', target: workspace.id, outcome: 'success' });
      sendJson(response, 201, { workspace });
      return;
    }

    const wsDeleteMatch = /^\/api\/v1\/workspaces\/([^/]+)$/.exec(url.pathname);
    if (wsDeleteMatch && request.method === 'DELETE') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const workspaceId = decodeURIComponent(wsDeleteMatch[1]);
      const platform = await this.ensurePlatform();
      const deleted = platform.primeOrchestrator.deleteWorkspace(identity.userId, workspaceId);
      if (!deleted) {
        sendError(response, 404, 'not_found', `Workspace "${workspaceId}" not found.`);
        return;
      }
      await platform.auditLogger.log({ actor: identity.userId, action: 'workspace.delete', target: workspaceId, outcome: 'success' });
      sendJson(response, 200, { deleted: true });
      return;
    }

    if (url.pathname === '/api/v1/prime/runs' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      sendJson(response, 200, {
        runs: platform.primeOrchestrator.listRuns(identity.userId),
        modes: PRIME_MODES,
      });
      return;
    }

    if (url.pathname === '/api/v1/prime/runs' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.goal !== 'string' || !body.goal.trim()) {
        sendError(response, 400, 'invalid_request', 'goal string is required.');
        return;
      }
      if (body.mode !== undefined && (typeof body.mode !== 'string' || !PRIME_MODES.includes(body.mode as PrimeMode))) {
        sendError(response, 400, 'invalid_request', `Invalid PRIME mode "${String(body.mode)}".`);
        return;
      }
      const platform = await this.ensurePlatform();
      let effectivePrivacy: 'local' | 'hybrid' | 'cloud' | undefined =
        typeof body.privacyMode === 'string' && ['local', 'hybrid', 'cloud'].includes(body.privacyMode)
          ? (body.privacyMode as 'local' | 'hybrid' | 'cloud')
          : undefined;
      const workspaceId = typeof body.workspaceId === 'string' && body.workspaceId.trim() ? body.workspaceId.trim() : null;
      if (workspaceId) {
        const ws = platform.primeOrchestrator.listWorkspaces(identity.userId).find((w) => w.id === workspaceId);
        if (!ws) {
          sendError(response, 404, 'not_found', `Workspace "${workspaceId}" not found.`);
          return;
        }
        if (ws.privacyMode === 'local_only') {
          effectivePrivacy = 'local';
        } else if (!effectivePrivacy) {
          effectivePrivacy = ws.privacyMode === 'cloud_allowed' ? 'cloud' : 'hybrid';
        }
      }
      const run = await platform.primeOrchestrator.startRun(identity.userId, {
        goal: body.goal,
        mode: body.mode as PrimeMode | undefined,
        workspaceId,
        privacyMode: effectivePrivacy,
        autoExecute: typeof body.autoExecute === 'boolean' ? body.autoExecute : true,
      });
      const detail = platform.primeOrchestrator.getRun(identity.userId, run.id);
      await platform.auditLogger.log({ actor: identity.userId, action: 'prime.run.start', target: run.id, outcome: 'success' });
      sendJson(response, 201, { run, checkpoints: detail?.checkpoints ?? [] });
      return;
    }

    const primeGetMatch = /^\/api\/v1\/prime\/runs\/([^/]+)$/.exec(url.pathname);
    if (primeGetMatch && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const runId = decodeURIComponent(primeGetMatch[1]);
      const platform = await this.ensurePlatform();
      const detail = platform.primeOrchestrator.getRun(identity.userId, runId);
      if (!detail) {
        sendError(response, 404, 'not_found', `PRIME run "${runId}" not found.`);
        return;
      }
      sendJson(response, 200, detail);
      return;
    }

    const primeActionMatch = /^\/api\/v1\/prime\/runs\/([^/]+)\/(pause|resume|cancel)$/.exec(url.pathname);
    if (primeActionMatch && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const runId = decodeURIComponent(primeActionMatch[1]);
      const action = primeActionMatch[2];
      const platform = await this.ensurePlatform();
      const run = action === 'pause'
        ? platform.primeOrchestrator.pauseRun(identity.userId, runId)
        : action === 'resume'
          ? await platform.primeOrchestrator.resumeRun(identity.userId, runId)
          : platform.primeOrchestrator.cancelRun(identity.userId, runId);
      if (!run) {
        sendError(response, 404, 'not_found', `PRIME run "${runId}" not found.`);
        return;
      }
      await platform.auditLogger.log({ actor: identity.userId, action: `prime.run.${action}`, target: runId, outcome: 'success' });
      sendJson(response, 200, { run });
      return;
    }

    // ── M8/M9: NOXXIN CONTROL, Developer Workspace & Data Studio routes ────

    if (url.pathname === '/api/v1/control/ledger' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const limitParam = Number(url.searchParams.get('limit') ?? 50);
      const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 200) : 50;
      const platform = await this.ensurePlatform();
      sendJson(response, 200, { ledger: platform.controlEngine.listLedger(identity.userId, limit) });
      return;
    }

    if (url.pathname === '/api/v1/control/approvals' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const statusParam = url.searchParams.get('status');
      const status = statusParam && ['pending', 'approved', 'denied'].includes(statusParam)
        ? (statusParam as 'pending' | 'approved' | 'denied')
        : undefined;
      const platform = await this.ensurePlatform();
      sendJson(response, 200, { approvals: platform.controlEngine.listApprovals(identity.userId, status) });
      return;
    }

    const approvalDecideMatch = /^\/api\/v1\/control\/approvals\/([^/]+)\/decide$/.exec(url.pathname);
    if (approvalDecideMatch && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const approvalId = decodeURIComponent(approvalDecideMatch[1]);
      const body = await readJson(request);
      if (!isRecord(body) || (body.decision !== 'approved' && body.decision !== 'denied')) {
        sendError(response, 400, 'invalid_request', 'decision must be "approved" or "denied".');
        return;
      }
      const platform = await this.ensurePlatform();
      const approval = platform.controlEngine.decideApproval(
        identity.userId,
        approvalId,
        body.decision,
        typeof body.note === 'string' ? body.note : undefined,
      );
      if (!approval) {
        sendError(response, 404, 'not_found', `Approval "${approvalId}" not found.`);
        return;
      }
      await platform.auditLogger.log({ actor: identity.userId, action: `control.approval.${body.decision}`, target: approvalId, outcome: 'success' });
      sendJson(response, 200, { approval });
      return;
    }

    if (url.pathname === '/api/v1/control/actions' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body)) {
        sendError(response, 400, 'invalid_request', 'JSON body is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      try {
        if (body.action === 'rollback') {
          if (typeof body.ledgerId !== 'string' || !body.ledgerId.trim()) {
            sendError(response, 400, 'invalid_request', 'ledgerId is required for rollback.');
            return;
          }
          const ledgerEntry = platform.controlEngine.rollbackAction(identity.userId, body.ledgerId.trim());
          await platform.auditLogger.log({ actor: identity.userId, action: 'control.rollback', target: body.ledgerId.trim(), outcome: 'success' });
          sendJson(response, 200, { ledgerEntry });
          return;
        }
        const tier = body.tier;
        if ((tier !== 0 && tier !== 1 && tier !== 2 && tier !== 3) || typeof body.actionType !== 'string' || typeof body.target !== 'string') {
          sendError(response, 400, 'invalid_request', 'tier (0-3), actionType, and target are required.');
          return;
        }
        const result = platform.controlEngine.submitTierAction(identity.userId, {
          tier,
          actionType: body.actionType,
          target: body.target,
          detail: typeof body.detail === 'string' ? body.detail : undefined,
          payload: isRecord(body.payload) ? body.payload : undefined,
          approvalId: typeof body.approvalId === 'string' ? body.approvalId : undefined,
        });
        sendJson(response, 200, result);
      } catch (err) {
        if (err instanceof ApprovalRequiredError) {
          sendJson(response, 202, {
            approvalRequired: true,
            code: err.code,
            message: err.message,
            approval: err.approval,
            ledgerEntry: err.ledgerEntry,
          });
          return;
        }
        if (err instanceof SecurityError) {
          sendError(response, 403, 'security_blocked', err.message);
          return;
        }
        sendError(response, 400, 'control_error', err instanceof Error ? err.message : 'Control action failed.');
      }
      return;
    }

    if (url.pathname === '/api/v1/dev/files' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const wsPath = url.searchParams.get('workspacePath') ?? '';
      const platform = await this.ensurePlatform();
      try {
        const files = platform.controlEngine.listWorkspaceFiles(identity.userId, wsPath);
        sendJson(response, 200, { root: wsPath, files });
      } catch (err) {
        if (err instanceof SecurityError) {
          sendError(response, 403, 'security_blocked', err.message);
          return;
        }
        sendError(response, 400, 'invalid_request', err instanceof Error ? err.message : 'Unable to list files.');
      }
      return;
    }

    if (url.pathname === '/api/v1/dev/file' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const wsPath = url.searchParams.get('workspacePath') ?? '';
      const filePath = url.searchParams.get('path') ?? '';
      const platform = await this.ensurePlatform();
      try {
        const file = platform.controlEngine.readWorkspaceFile(identity.userId, wsPath, filePath);
        sendJson(response, 200, file);
      } catch (err) {
        if (err instanceof SecurityError) {
          sendError(response, 403, 'security_blocked', err.message);
          return;
        }
        const msg = err instanceof Error ? err.message : 'File read error.';
        sendError(response, msg.includes('not found') ? 404 : 400, msg.includes('not found') ? 'not_found' : 'dev_error', msg);
      }
      return;
    }

    if (url.pathname === '/api/v1/dev/file' && request.method === 'PUT') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.workspacePath !== 'string' || typeof body.path !== 'string' || typeof body.content !== 'string') {
        sendError(response, 400, 'invalid_request', 'workspacePath, path, and content strings are required.');
        return;
      }
      const platform = await this.ensurePlatform();
      try {
        const result = platform.controlEngine.writeWorkspaceFile(identity.userId, body.workspacePath, body.path, body.content);
        await platform.auditLogger.log({ actor: identity.userId, action: 'dev.file.write', target: result.path, outcome: 'success' });
        sendJson(response, 200, result);
      } catch (err) {
        if (err instanceof SecurityError) {
          sendError(response, 403, 'security_blocked', err.message);
          return;
        }
        sendError(response, 400, 'dev_error', err instanceof Error ? err.message : 'File write failed.');
      }
      return;
    }

    if (url.pathname === '/api/v1/dev/file' && request.method === 'DELETE') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.workspacePath !== 'string' || typeof body.path !== 'string') {
        sendError(response, 400, 'invalid_request', 'workspacePath and path strings are required.');
        return;
      }
      const platform = await this.ensurePlatform();
      try {
        const result = platform.controlEngine.deleteWorkspaceFile(
          identity.userId,
          body.workspacePath,
          body.path,
          typeof body.approvalId === 'string' ? body.approvalId : undefined,
        );
        await platform.auditLogger.log({ actor: identity.userId, action: 'dev.file.delete', target: result.path, outcome: 'success' });
        sendJson(response, 200, result);
      } catch (err) {
        if (err instanceof ApprovalRequiredError) {
          sendJson(response, 202, {
            approvalRequired: true,
            code: err.code,
            message: err.message,
            approval: err.approval,
            ledgerEntry: err.ledgerEntry,
          });
          return;
        }
        if (err instanceof SecurityError) {
          sendError(response, 403, 'security_blocked', err.message);
          return;
        }
        const msg = err instanceof Error ? err.message : 'File delete failed.';
        sendError(response, msg.includes('not found') ? 404 : 400, msg.includes('not found') ? 'not_found' : 'dev_error', msg);
      }
      return;
    }

    if (url.pathname === '/api/v1/dev/git' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const wsPath = url.searchParams.get('workspacePath') ?? '';
      const platform = await this.ensurePlatform();
      try {
        const status = await platform.controlEngine.runSafeCommand(identity.userId, wsPath, 'git_status');
        const diff = await platform.controlEngine.runSafeCommand(identity.userId, wsPath, 'git_diff');
        sendJson(response, 200, { status, diff });
      } catch (err) {
        if (err instanceof SecurityError) {
          sendError(response, 403, 'security_blocked', err.message);
          return;
        }
        sendError(response, 400, 'dev_error', err instanceof Error ? err.message : 'Git status failed.');
      }
      return;
    }

    if (url.pathname === '/api/v1/dev/run' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.workspacePath !== 'string' || typeof body.preset !== 'string') {
        sendError(response, 400, 'invalid_request', 'workspacePath and preset strings are required.');
        return;
      }
      if (!SAFE_COMMAND_PRESETS.includes(body.preset as SafeCommandPreset)) {
        sendError(response, 403, 'security_blocked', `Command preset "${body.preset}" is not allowlisted.`);
        return;
      }
      const platform = await this.ensurePlatform();
      try {
        const result = await platform.controlEngine.runSafeCommand(identity.userId, body.workspacePath, body.preset as SafeCommandPreset);
        await platform.auditLogger.log({ actor: identity.userId, action: `dev.command.${body.preset}`, target: body.workspacePath, outcome: result.exitCode === 0 ? 'success' : 'error' });
        sendJson(response, 200, { result });
      } catch (err) {
        if (err instanceof SecurityError) {
          sendError(response, 403, 'security_blocked', err.message);
          return;
        }
        sendError(response, 400, 'dev_error', err instanceof Error ? err.message : 'Command execution failed.');
      }
      return;
    }

    if (url.pathname === '/api/v1/data/analyze' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.content !== 'string' || !body.content.trim()) {
        sendError(response, 400, 'invalid_request', 'Non-empty content string is required.');
        return;
      }
      const format = typeof body.format === 'string' && ['csv', 'json', 'markdown', 'html'].includes(body.format)
        ? (body.format as DataFormat)
        : undefined;
      const platform = await this.ensurePlatform();
      try {
        const report = platform.dataAnalyzer.analyze({
          content: body.content,
          format,
          title: typeof body.title === 'string' ? body.title : undefined,
        });
        await platform.auditLogger.log({ actor: identity.userId, action: 'data.analyze', target: report.title, outcome: 'success' });
        sendJson(response, 200, { report });
      } catch (err) {
        sendError(response, 400, 'data_error', err instanceof Error ? err.message : 'Data analysis failed.');
      }
      return;
    }

    // ── M11: Declarative Plugin SDK Registry routes ────────────────────────

    if (url.pathname === '/api/v1/plugins' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      sendJson(response, 200, {
        plugins: platform.pluginRegistry.listPlugins(identity.userId),
        kinds: PLUGIN_KINDS,
      });
      return;
    }

    if (url.pathname === '/api/v1/plugins' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.name !== 'string' || typeof body.version !== 'string' || typeof body.kind !== 'string') {
        sendError(response, 400, 'invalid_manifest', 'name, version, and kind are required.');
        return;
      }
      const platform = await this.ensurePlatform();
      try {
        const plugin = platform.pluginRegistry.registerPlugin(identity.userId, {
          id: typeof body.id === 'string' ? body.id : undefined,
          name: body.name,
          version: body.version,
          kind: body.kind as PluginKind,
          description: typeof body.description === 'string' ? body.description : undefined,
          declaredPermissions: Array.isArray(body.declaredPermissions)
            ? (body.declaredPermissions as number[])
            : [0],
          entryConfig: isRecord(body.entryConfig) ? body.entryConfig : undefined,
          enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
        });
        await platform.auditLogger.log({ actor: identity.userId, action: 'plugins.register', target: plugin.id, outcome: 'success' });
        sendJson(response, 201, { plugin });
      } catch (err) {
        if (err instanceof SecurityError) {
          sendError(response, 403, 'security_blocked', err.message);
          return;
        }
        sendError(response, 400, 'invalid_manifest', err instanceof Error ? err.message : 'Invalid plugin manifest.');
      }
      return;
    }

    const pluginItemMatch = /^\/api\/v1\/plugins\/([^/]+)$/.exec(url.pathname);
    if (pluginItemMatch && request.method === 'PATCH') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const pluginId = decodeURIComponent(pluginItemMatch[1]);
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.enabled !== 'boolean') {
        sendError(response, 400, 'invalid_request', 'enabled boolean is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      const plugin = platform.pluginRegistry.setPluginEnabled(identity.userId, pluginId, body.enabled);
      if (!plugin) {
        sendError(response, 404, 'not_found', `Plugin "${pluginId}" not found.`);
        return;
      }
      await platform.auditLogger.log({ actor: identity.userId, action: 'plugins.toggle', target: pluginId, outcome: 'success' });
      sendJson(response, 200, { plugin });
      return;
    }

    if (pluginItemMatch && request.method === 'DELETE') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const pluginId = decodeURIComponent(pluginItemMatch[1]);
      const platform = await this.ensurePlatform();
      const deleted = platform.pluginRegistry.deletePlugin(identity.userId, pluginId);
      if (!deleted) {
        sendError(response, 404, 'not_found', `Plugin "${pluginId}" not found.`);
        return;
      }
      await platform.auditLogger.log({ actor: identity.userId, action: 'plugins.delete', target: pluginId, outcome: 'success' });
      sendJson(response, 200, { deleted: true });
      return;
    }

    // ── NOXXIN LABS routes ─────────────────────────────────────────────────

    if (url.pathname === '/api/v1/labs/features' && request.method === 'GET') {
      const platform = await this.ensurePlatform();
      const statusFilter = url.searchParams.get('status');
      let features = platform.labs.list();
      if (statusFilter) {
        features = features.filter((f) => f.status === statusFilter);
      }
      sendJson(response, 200, { features });
      return;
    }

    if (url.pathname === '/api/v1/labs/features' && request.method === 'POST') {
      const operator = this.resolveOperator(request, url, response);
      if (!operator) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.name !== 'string' || !body.name.trim()) {
        sendError(response, 400, 'invalid_request', 'A non-empty "name" is required.');
        return;
      }
      if (typeof body.source !== 'string' || !body.source.trim()) {
        sendError(response, 400, 'invalid_request', 'A non-empty "source" is required.');
        return;
      }
      if (typeof body.capability !== 'string' || !body.capability.trim()) {
        sendError(response, 400, 'invalid_request', 'A non-empty "capability" is required.');
        return;
      }
      const requirements = Array.isArray(body.requirements)
        ? body.requirements.filter((r): r is string => typeof r === 'string')
        : [];
      const commercialLicense = typeof body.commercialLicense === 'string' ? body.commercialLicense : 'MIT';
      const estimatedCost = typeof body.estimatedCost === 'number' ? body.estimatedCost : 0;
      const compatibility = typeof body.compatibility === 'string' ? body.compatibility : 'any';
      const platform = await this.ensurePlatform();
      try {
        const feature = platform.labs.register({
          feature: body.name.trim(),
          source: body.source.trim(),
          capability: body.capability.trim(),
          requirements,
          commercialLicense,
          estimatedCost,
          compatibility,
          status: 'proposed',
        });
        await platform.auditLogger.log({
          actor: operator.operatorId,
          action: 'labs.feature.register',
          target: feature.id ?? feature.feature,
          outcome: 'success',
          metadata: { name: feature.feature, capability: feature.capability },
        });
        sendJson(response, 201, { feature });
      } catch (error) {
        sendError(response, 400, 'invalid_request', error instanceof Error ? error.message : 'Failed to register feature.');
      }
      return;
    }

    const labsFeatureRoute = url.pathname.match(/^\/api\/v1\/labs\/features\/([^/]+)$/i);
    if (labsFeatureRoute && request.method === 'GET') {
      const featureId = decodeURIComponent(labsFeatureRoute[1] ?? '');
      const platform = await this.ensurePlatform();
      const feature = platform.labs.get(featureId);
      if (!feature) {
        sendError(response, 404, 'not_found', `Feature "${featureId}" not found.`);
        return;
      }
      sendJson(response, 200, { feature });
      return;
    }

    const labsBenchmarkRoute = url.pathname.match(/^\/api\/v1\/labs\/features\/([^/]+)\/benchmarks$/i);
    if (labsBenchmarkRoute && request.method === 'POST') {
      const operator = this.resolveOperator(request, url, response);
      if (!operator) return;
      const featureId = decodeURIComponent(labsBenchmarkRoute[1] ?? '');
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.suite !== 'string' || !body.suite.trim()) {
        sendError(response, 400, 'invalid_request', 'A non-empty "suite" is required.');
        return;
      }
      if (typeof body.score !== 'number' || !Number.isFinite(body.score)) {
        sendError(response, 400, 'invalid_request', 'A numeric "score" is required.');
        return;
      }
      if (typeof body.passed !== 'boolean') {
        sendError(response, 400, 'invalid_request', 'A boolean "passed" is required.');
        return;
      }
      const notes = typeof body.notes === 'string' ? body.notes : undefined;
      const platform = await this.ensurePlatform();
      const existing = platform.labs.get(featureId);
      if (!existing) {
        sendError(response, 404, 'not_found', `Feature "${featureId}" not found.`);
        return;
      }
      const result: BenchmarkResult = {
        featureId,
        prompt: body.suite.trim(),
        capability: existing.capability,
        actualScore: body.score,
        passed: body.passed,
        notes,
        recordedAt: new Date().toISOString(),
      };
      platform.labs.recordBenchmark(result);
      await platform.auditLogger.log({
        actor: operator.operatorId,
        action: 'labs.benchmark.record',
        target: featureId,
        outcome: 'success',
        metadata: { suite: body.suite.trim(), score: body.score, passed: body.passed },
      });
      sendJson(response, 200, { benchmark: result });
      return;
    }

    const labsPromoteRoute = url.pathname.match(/^\/api\/v1\/labs\/features\/([^/]+)\/promote$/i);
    if (labsPromoteRoute && request.method === 'POST') {
      const operator = this.resolveOperator(request, url, response);
      if (!operator) return;
      const featureId = decodeURIComponent(labsPromoteRoute[1] ?? '');
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.approvedBy !== 'string' || !body.approvedBy.trim()) {
        sendError(response, 400, 'invalid_request', 'A non-empty "approvedBy" is required.');
        return;
      }
      if (typeof body.approvalNote !== 'string' || !body.approvalNote.trim()) {
        sendError(response, 400, 'invalid_request', 'A non-empty "approvalNote" is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      const feature = platform.labs.get(featureId);
      if (!feature) {
        sendError(response, 404, 'not_found', `Feature "${featureId}" not found.`);
        return;
      }
      // Promotion gate: must have at least one passing benchmark.
      // We check by looking at the feature's benchmarkScore and status.
      // Since the registry stores benchmark results implicitly via status/benchmarkScore,
      // we check if the feature has been benchmarked (status is 'benchmarking' or beyond)
      // and has a benchmarkScore set (indicating a passing benchmark was recorded).
      const hasPassingBenchmark = feature.benchmarkScore !== undefined && feature.status !== 'discovered' && feature.status !== 'rejected';
      if (!hasPassingBenchmark) {
        await platform.auditLogger.log({
          actor: operator.operatorId,
          action: 'labs.promote.denied',
          target: featureId,
          outcome: 'denied',
          metadata: { reason: 'NO_PASSING_BENCHMARK' },
        });
        sendError(response, 409, 'NO_PASSING_BENCHMARK', 'Cannot promote: no passing benchmark recorded.');
        return;
      }
      // Commercial license gate.
      const license = (feature.commercialLicense ?? '').toLowerCase();
      const nonCommercial = license.includes('non-commercial') || license === 'nc' || license.includes('research-only');
      if (nonCommercial) {
        await platform.auditLogger.log({
          actor: operator.operatorId,
          action: 'labs.promote.denied',
          target: featureId,
          outcome: 'denied',
          metadata: { reason: 'LICENSE_NOT_COMMERCIAL_SAFE', license: feature.commercialLicense },
        });
        sendError(response, 409, 'LICENSE_NOT_COMMERCIAL_SAFE', 'Cannot promote: license is non-commercial.');
        return;
      }
      const record = platform.labs.promote(featureId, body.approvedBy.trim());
      await platform.auditLogger.log({
        actor: operator.operatorId,
        action: 'labs.promote',
        target: featureId,
        outcome: 'success',
        metadata: { approvedBy: body.approvedBy.trim(), approvalNote: body.approvalNote.trim() },
      });
      sendJson(response, 200, { promotion: record, feature: platform.labs.get(featureId) });
      return;
    }

    const labsRollbackRoute = url.pathname.match(/^\/api\/v1\/labs\/features\/([^/]+)\/rollback$/i);
    if (labsRollbackRoute && request.method === 'POST') {
      const operator = this.resolveOperator(request, url, response);
      if (!operator) return;
      const featureId = decodeURIComponent(labsRollbackRoute[1] ?? '');
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.rolledBackBy !== 'string' || !body.rolledBackBy.trim()) {
        sendError(response, 400, 'invalid_request', 'A non-empty "rolledBackBy" is required.');
        return;
      }
      if (typeof body.reason !== 'string' || !body.reason.trim()) {
        sendError(response, 400, 'invalid_request', 'A non-empty "reason" is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      const feature = platform.labs.get(featureId);
      if (!feature) {
        sendError(response, 404, 'not_found', `Feature "${featureId}" not found.`);
        return;
      }
      if (feature.status !== 'promoted') {
        sendError(response, 409, 'NOT_PROMOTED', 'Cannot rollback: feature is not currently promoted.');
        return;
      }
      const record = platform.labs.rollback(featureId, body.rolledBackBy.trim(), body.reason.trim());
      await platform.auditLogger.log({
        actor: operator.operatorId,
        action: 'labs.rollback',
        target: featureId,
        outcome: 'success',
        metadata: { rolledBackBy: body.rolledBackBy.trim(), reason: body.reason.trim() },
      });
      sendJson(response, 200, { rollback: record, feature: platform.labs.get(featureId) });
      return;
    }

    if (url.pathname === '/api/v1/labs/audit' && request.method === 'GET') {
      const operator = this.resolveOperator(request, url, response);
      if (!operator) return;
      const limitRaw = url.searchParams.get('limit');
      let limit = 50;
      if (limitRaw !== null) {
        const parsed = Number.parseInt(limitRaw, 10);
        if (!Number.isFinite(parsed) || parsed < 1) {
          sendError(response, 400, 'invalid_request', '"limit" must be a positive integer.');
          return;
        }
        limit = Math.min(parsed, 200);
      }
      const platform = await this.ensurePlatform();
      const entries = await platform.auditLogger.query({ limit });
      // Strip any potential sensitive metadata (never expose tokens/secrets).
      const sanitized = entries.map((e) => ({
        id: e.id,
        timestamp: e.timestamp,
        actor: e.actor,
        action: e.action,
        target: e.target,
        outcome: e.outcome,
      }));
      sendJson(response, 200, { entries: sanitized, limit });
      return;
    }

    // ── NOXXIN LABS Automated Skill Eval routes ─────────────────────────────

    if (url.pathname === '/api/v1/labs/evals/run' && request.method === 'POST') {
      if (this.shuttingDown) {
        sendError(response, 503, 'SERVER_SHUTTING_DOWN', 'Server is shutting down; eval runs are not accepted.');
        return;
      }
      const operator = this.resolveOperator(request, url, response);
      if (!operator) return;
      const body = await readJson(request);
      if (!isRecord(body)) {
        sendError(response, 400, 'invalid_request', 'A JSON object body is required.');
        return;
      }
      const evalRequest: SkillEvalRunRequest = {
        ...(Array.isArray(body.skillIds) ? { skillIds: body.skillIds.filter((s): s is string => typeof s === 'string') } : {}),
        ...(typeof body.providerId === 'string' ? { providerId: body.providerId } : {}),
        ...(typeof body.dryRun === 'boolean' ? { dryRun: body.dryRun } : {}),
        ...(typeof body.passThreshold === 'number' ? { passThreshold: body.passThreshold } : {}),
        ...(typeof body.recordToFeatureId === 'string' ? { recordToFeatureId: body.recordToFeatureId } : {}),
      };
      const platform = await this.ensurePlatform();
      try {
        const report = await platform.evalRunner.run(evalRequest);
        sendJson(response, 201, report);
      } catch (error) {
        if (error instanceof SkillEvalFeatureNotFoundError) {
          sendError(response, 404, 'not_found', error.message);
          return;
        }
        if (error instanceof SkillEvalProviderNotConfiguredError) {
          sendError(response, 503, 'PROVIDER_NOT_CONFIGURED', error.message);
          return;
        }
        if (error instanceof SkillEvalValidationError) {
          sendError(response, 400, 'invalid_request', error.message);
          return;
        }
        sendError(response, 500, 'internal_error', error instanceof Error ? error.message : 'Eval run failed.');
      }
      return;
    }

    if (url.pathname === '/api/v1/labs/evals' && request.method === 'GET') {
      const operator = this.resolveOperator(request, url, response);
      if (!operator) return;
      const limitRaw = url.searchParams.get('limit');
      let limit = 50;
      if (limitRaw !== null) {
        const parsed = Number.parseInt(limitRaw, 10);
        if (!Number.isFinite(parsed) || parsed < 1) {
          sendError(response, 400, 'invalid_request', '"limit" must be a positive integer.');
          return;
        }
        limit = Math.min(parsed, 50);
      }
      const platform = await this.ensurePlatform();
      const runs = platform.evalStore.list(limit);
      sendJson(response, 200, { runs, limit });
      return;
    }

    const labsEvalRoute = url.pathname.match(/^\/api\/v1\/labs\/evals\/([^/]+)$/i);
    if (labsEvalRoute && request.method === 'GET') {
      const operator = this.resolveOperator(request, url, response);
      if (!operator) return;
      const evalId = decodeURIComponent(labsEvalRoute[1] ?? '');
      const platform = await this.ensurePlatform();
      const report = platform.evalStore.get(evalId);
      if (!report) {
        sendError(response, 404, 'not_found', `Eval run "${evalId}" not found.`);
        return;
      }
      sendJson(response, 200, report);
      return;
    }

    if (url.pathname === '/api/v1/labs/dataset/export' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body)) {
        sendError(response, 400, 'CONSENT_REQUIRED', 'JSON body with consentConfirmed: true is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      try {
        const result = platform.datasetExporter.exportChatMlDataset({
          userId: identity.userId,
          consentConfirmed: body.consentConfirmed === true,
          ...(typeof body.maxRecords === 'number' ? { maxRecords: body.maxRecords } : {}),
          ...(typeof body.includeConversations === 'boolean' ? { includeConversations: body.includeConversations } : {}),
          ...(typeof body.includeEvalCases === 'boolean' ? { includeEvalCases: body.includeEvalCases } : {}),
        });
        await platform.auditLogger.log({
          actor: identity.userId,
          action: 'labs.dataset.export',
          target: 'chatml-jsonl',
          outcome: 'success',
          metadata: { recordCount: result.recordCount, redactedCount: result.redactedCount },
        });
        sendJson(response, 200, result);
      } catch (err) {
        if (err instanceof DatasetConsentError) {
          sendError(response, 400, err.code, err.message);
          return;
        }
        sendError(response, 500, 'DATASET_EXPORT_FAILED', err instanceof Error ? err.message : 'Dataset export failed.');
      }
      return;
    }

    // ── Studio routes ──────────────────────────────────────────────────────

    if (url.pathname === '/api/v1/studio/adapters' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const adapters = Object.entries(platform.studioAdapters).map(([mediaType, adapter]) => ({
        mediaType,
        configured: adapter.configured ?? false,
        mode: adapter.mode ?? (adapter.configured ? 'cloud_api' : 'not_running'),
        licenseInfo: adapter.licenseInfo,
        estimatedCostPerUnit: adapter.estimatedCostPerUnit,
      }));
      sendJson(response, 200, { adapters });
      return;
    }

    if (url.pathname === '/api/v1/studio/jobs' && request.method === 'POST') {
      if (this.shuttingDown) {
        sendError(response, 503, 'SERVER_SHUTTING_DOWN', 'Server is shutting down; new jobs are not accepted.');
        return;
      }
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.prompt !== 'string' || !body.prompt.trim()) {
        sendError(response, 400, 'invalid_request', 'A non-empty prompt is required.');
        return;
      }
      const validMediaTypes: MediaType[] = ['image', 'video', 'audio', '3d', 'document'];
      if (typeof body.mediaType !== 'string' || !validMediaTypes.includes(body.mediaType as MediaType)) {
        sendError(response, 400, 'invalid_request', `mediaType must be one of: ${validMediaTypes.join(', ')}.`);
        return;
      }
      const privacyMode: PrivacyMode | undefined =
        typeof body.privacyMode === 'string' && ['local', 'hybrid', 'cloud'].includes(body.privacyMode)
          ? (body.privacyMode as PrivacyMode)
          : undefined;
      const platform = await this.ensurePlatform();
      const quotaAction: QuotaAction = body.mediaType === '3d' ? '3d' : (body.mediaType as QuotaAction);
      const quotaOk = await this.consumeQuota(identity.userId, quotaAction, response);
      if (!quotaOk) return;
      const reservedAmount = (await platform.quotaManager.getStatus(identity.userId)).weights[quotaAction];
      try {
        const job = await platform.studioRunner.submit(
          identity.userId,
          body.prompt.trim(),
          body.mediaType as MediaType,
          isRecord(body.parameters) ? body.parameters : undefined,
          privacyMode ? { privacyMode } : undefined,
        );
        void this.refundOnFailure(platform, identity.userId, job.id, reservedAmount);
        if (this.serverlessSync) {
          // Serverless containers freeze after the response; settle fast jobs
          // (e.g. offline document renders) before responding so they don't strand.
          const settled = await platform.studioRunner.waitForJob(identity.userId, job.id, 25_000);
          sendJson(response, 200, { job: settled ?? job });
          return;
        }
        sendJson(response, 202, { job });
      } catch (err) {
        if (reservedAmount > 0) {
          try {
            await platform.quotaManager.refund(identity.userId, reservedAmount, 'studio_submit_failed');
          } catch { /* ignore */ }
        }
        if (err instanceof PrivacyPolicyViolationError) {
          sendError(response, 403, 'PRIVACY_POLICY_VIOLATION', err.message);
          return;
        }
        if (err instanceof ProviderNotConfiguredError) {
          sendError(response, 503, 'PROVIDER_NOT_CONFIGURED', err.message);
          return;
        }
        sendError(response, 500, 'studio_submit_failed', err instanceof Error ? err.message : 'Studio submission failed.');
      }
      return;
    }

    if (url.pathname === '/api/v1/studio/jobs' && request.method === 'GET') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const jobs = platform.studioRunner.listJobs(identity.userId);
      sendJson(response, 200, { jobs });
      return;
    }

    const studioJobCancelRoute = url.pathname.match(/^\/api\/v1\/studio\/jobs\/([^/]+)\/cancel$/i);
    if (studioJobCancelRoute && request.method === 'POST') {
      const jobId = decodeURIComponent(studioJobCancelRoute[1] ?? '');
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      const existing = await platform.studioRunner.getJobStatus(identity.userId, jobId);
      if (!existing) {
        sendError(response, 404, 'job_not_found', 'Job not found.');
        return;
      }
      try {
        await platform.studioRunner.cancelJob(identity.userId, jobId);
        sendJson(response, 200, { cancelled: true, jobId });
      } catch (error) {
        sendError(response, 404, 'job_not_found', 'Job not found.');
      }
      return;
    }

    const studioJobRoute = url.pathname.match(/^\/api\/v1\/studio\/jobs\/([^/]+)$/i);
    if (studioJobRoute && request.method === 'GET') {
      const jobId = decodeURIComponent(studioJobRoute[1] ?? '');
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      try {
        const job = await platform.studioRunner.getJobStatus(identity.userId, jobId);
        if (!job) {
          sendError(response, 404, 'job_not_found', 'Job not found.');
          return;
        }
        sendJson(response, 200, { job });
      } catch {
        await platform.auditLogger.log({
          actor: identity.userId,
          action: 'studio_job.read',
          target: jobId,
          outcome: 'denied',
          metadata: { reason: 'cross_user' },
        });
        sendError(response, 404, 'job_not_found', 'Job not found.');
      }
      return;
    }

    const studioAssetRoute = url.pathname.match(/^\/api\/v1\/studio\/assets\/([^/]+)$/i);
    if (studioAssetRoute && request.method === 'GET') {
      const assetId = decodeURIComponent(studioAssetRoute[1] ?? '');
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      try {
        const { asset, data } = await platform.studioAssetStore.getAsset(identity.userId, assetId);
        const headers: Record<string, string> = {
          'Content-Type': asset.mimeType,
          'Content-Length': String(data.byteLength),
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        };
        if (asset.mimeType === 'text/html') {
          headers['Content-Disposition'] = 'attachment';
          headers['Content-Security-Policy'] = 'sandbox';
        }
        response.writeHead(200, headers);
        response.end(Buffer.from(data));
      } catch (error) {
        await platform.auditLogger.log({
          actor: identity.userId,
          action: 'studio_asset.read',
          target: assetId,
          outcome: 'denied',
          metadata: { reason: error instanceof Error ? error.name : 'unknown' },
        });
        sendError(response, 404, 'asset_not_found', 'Asset not found.');
      }
      return;
    }

    if (studioAssetRoute && request.method === 'DELETE') {
      const assetId = decodeURIComponent(studioAssetRoute[1] ?? '');
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      try {
        const deleted = await platform.studioAssetStore.deleteAsset(identity.userId, assetId);
        if (!deleted) {
          sendError(response, 404, 'asset_not_found', 'Asset not found.');
          return;
        }
        sendJson(response, 200, { deleted: true });
      } catch {
        await platform.auditLogger.log({
          actor: identity.userId,
          action: 'studio_asset.delete',
          target: assetId,
          outcome: 'denied',
        });
        sendError(response, 404, 'asset_not_found', 'Asset not found.');
      }
      return;
    }

    // OpenAI-compatible: POST /v1/images/generations
    if (url.pathname === '/v1/images/generations' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.prompt !== 'string' || !body.prompt.trim()) {
        sendError(response, 400, 'invalid_request', 'A non-empty prompt is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      try {
        const result = await platform.studioAdapters.image.generate({
          id: `direct_${Date.now().toString(36)}`,
          mediaType: 'image',
          status: 'running',
          prompt: body.prompt.trim(),
          parameters: {
            size: body.size,
            format: body.response_format,
          },
          progress: 0,
          userId: identity.userId,
          createdAt: new Date().toISOString(),
        });
        if (typeof result.content === 'string') {
          sendJson(response, 200, { created: Math.floor(Date.now() / 1000), data: [{ b64_json: Buffer.from(result.content).toString('base64') }] });
        } else {
          const base64 = Buffer.from(result.content).toString('base64');
          if (body.response_format === 'b64_json' || body.response_format === undefined) {
            sendJson(response, 200, { created: Math.floor(Date.now() / 1000), data: [{ b64_json: base64 }] });
          } else {
            const asset = await platform.studioAssetStore.saveAsset(identity.userId, result.mimeType ?? 'image/png', result.content);
            sendJson(response, 200, { created: Math.floor(Date.now() / 1000), data: [{ url: `/api/v1/studio/assets/${asset.id}` }] });
          }
        }
      } catch (error) {
        if (error instanceof ProviderNotConfiguredError) {
          sendError(response, 503, 'PROVIDER_NOT_CONFIGURED', error.message);
          return;
        }
        sendError(response, 502, 'provider_error', error instanceof Error ? error.message : 'Image generation failed.');
      }
      return;
    }

    // OpenAI-compatible: POST /v1/audio/speech
    if (url.pathname === '/v1/audio/speech' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.input !== 'string' || !body.input.trim()) {
        sendError(response, 400, 'invalid_request', 'A non-empty input is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      try {
        const result = await platform.studioAdapters.audio.generate({
          id: `direct_${Date.now().toString(36)}`,
          mediaType: 'audio',
          status: 'running',
          prompt: body.input.trim(),
          parameters: { task: 'tts', voice: body.voice },
          progress: 0,
          userId: identity.userId,
          createdAt: new Date().toISOString(),
        });
        if (result.content instanceof Uint8Array) {
          response.writeHead(200, {
            'Content-Type': result.mimeType ?? 'audio/mpeg',
            'Content-Length': String(result.content.byteLength),
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
          });
          response.end(Buffer.from(result.content));
        } else {
          sendError(response, 502, 'provider_error', 'Audio provider returned non-binary content.');
        }
      } catch (error) {
        if (error instanceof ProviderNotConfiguredError) {
          sendError(response, 503, 'PROVIDER_NOT_CONFIGURED', error.message);
          return;
        }
        sendError(response, 502, 'provider_error', error instanceof Error ? error.message : 'Audio generation failed.');
      }
      return;
    }

    // OpenAI-compatible: POST /v1/videos/generations -> 202
    if (url.pathname === '/v1/videos/generations' && request.method === 'POST') {
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.prompt !== 'string' || !body.prompt.trim()) {
        sendError(response, 400, 'invalid_request', 'A non-empty prompt is required.');
        return;
      }
      const platform = await this.ensurePlatform();
      if (!platform.studioAdapters.video.configured) {
        sendError(response, 503, 'PROVIDER_NOT_CONFIGURED', 'Video provider is not configured.');
        return;
      }
      const job = await platform.studioRunner.submit(
        identity.userId,
        body.prompt.trim(),
        'video',
        isRecord(body.parameters) ? body.parameters : undefined,
      );
      sendJson(response, 202, {
        id: job.id,
        object: 'video.generation',
        status: 'queued',
        created: Math.floor(Date.now() / 1000),
        model: 'nox-studio-video',
      });
      return;
    }

    // OpenAI-compatible: GET /v1/videos/:id
    const videoStatusRoute = url.pathname.match(/^\/v1\/videos\/([^/]+)$/i);
    if (videoStatusRoute && request.method === 'GET') {
      const jobId = decodeURIComponent(videoStatusRoute[1] ?? '');
      const identity = this.resolveMemoryIdentity(request, new URL(request.url ?? '/', `http://${request.headers.host}`), response);
      if (!identity) return;
      const platform = await this.ensurePlatform();
      try {
        const job = await platform.studioRunner.getJobStatus(identity.userId, jobId);
        if (!job) {
          sendError(response, 404, 'video_not_found', 'Video generation not found.');
          return;
        }
        const payload: Record<string, unknown> = {
          id: job.id,
          object: 'video.generation',
          status: job.status,
          created: Math.floor(new Date(job.createdAt).getTime() / 1000),
          progress: job.progress,
          model: 'nox-studio-video',
        };
        if (job.status === 'completed' && job.assetId) {
          payload.url = `/api/v1/studio/assets/${job.assetId}`;
        }
        if (job.status === 'failed') {
          payload.error = job.error ?? 'Video generation failed.';
        }
        sendJson(response, 200, payload);
      } catch {
        sendError(response, 404, 'video_not_found', 'Video generation not found.');
      }
      return;
    }

    // ... rest of Phase 2A routes (health, models, verify, settings, conversations, chat, etc.)

    if (url.pathname === '/api/health' && request.method === 'GET') {
      sendJson(response, 200, { service: 'nox-ai', status: 'ok', providerConfigured: Boolean(this.config.baseUrl && this.config.model) });
      return;
    }
    if (url.pathname.startsWith('/api/') && !this.authorized(request, response)) {
      return;
    }
    if (url.pathname === '/api/status' && request.method === 'GET') {
      const result = await this.providerStatus();
      sendJson(response, 200, result);
      return;
    }
    if (url.pathname === '/api/models' && request.method === 'GET') {
      if (!isLocalEndpoint(this.config.baseUrl) && !this.remoteAllowed) {
        sendError(response, 403, 'remote_opt_in_required', 'Enable remote-provider opt-in in settings before making a request.');
        return;
      }
      const models = await listProviderModels(this.config);
      sendJson(response, 200, { models });
      return;
    }
    if (url.pathname === '/api/verify' && request.method === 'POST') {
      if (requiresRemoteOptIn(this.config) && !this.remoteAllowed) {
        sendError(response, 403, 'remote_opt_in_required', 'Enable remote-provider opt-in in settings before sending a test prompt.');
        return;
      }
      const models = await listProviderModels(this.config);
      if (!isModelIdentifierAvailable(this.config.model, models)) {
        sendError(
          response,
          400,
          'model_not_found',
          `The provider did not report the selected model "${this.config.model}". Select an installed model and retry.`
        );
        return;
      }
      const responseText = await streamChatCompletion(
        this.config,
        [{ role: 'user', content: 'Reply with exactly: Nox local model connection verified.' }],
        () => undefined
      );
      if (!responseText.trim()) {
        sendError(response, 502, 'empty_model_response', 'The model accepted the test request but returned no text.');
        return;
      }
      sendJson(response, 200, { provider: this.config.provider, model: this.config.model, models, response: responseText });
      return;
    }
    if (url.pathname === '/api/settings' && request.method === 'PUT') {
      const body = await readJson(request);
      if (!isRecord(body) || typeof body.provider !== 'string' || typeof body.baseUrl !== 'string'
        || typeof body.model !== 'string' || typeof body.remoteAllowed !== 'boolean') {
        sendError(response, 400, 'invalid_settings', 'Provider, baseUrl, model, and remoteAllowed are required.');
        return;
      }
      if (body.baseUrl.length > 2048 || body.model.length > 200) {
        sendError(response, 400, 'invalid_settings', 'Endpoint or model identifier is too long.');
        return;
      }
      let updated: ModelConfig;
      try {
        updated = validateModelConfig({
          provider: body.provider as ProviderType,
          baseUrl: body.baseUrl,
          model: body.model,
          apiKey: process.env.NOX_API_KEY,
        });
      } catch (error) {
        sendError(response, 400, 'invalid_settings', error instanceof Error ? error.message : 'Invalid provider settings.');
        return;
      }
      this.config = updated;
      this.remoteAllowed = body.remoteAllowed;
      await this.saveSettings();
      sendJson(response, 200, { config: this.publicConfig() });
      return;
    }
    if (url.pathname === '/api/conversations' && request.method === 'GET') {
      sendJson(response, 200, { conversations: await this.store.list() });
      return;
    }
    if (url.pathname === '/api/conversations' && request.method === 'POST') {
      const conversation = await this.store.create();
      sendJson(response, 201, { conversation });
      return;
    }
    const conversationRoute = url.pathname.match(/^\/api\/conversations\/([0-9a-f-]{36})$/i);
    if (conversationRoute && request.method === 'GET') {
      const conversation = await this.store.get(conversationRoute[1]);
      if (!conversation) {
        sendError(response, 404, 'conversation_not_found', 'Conversation not found.');
        return;
      }
      sendJson(response, 200, { conversation });
      return;
    }
    if (conversationRoute && request.method === 'DELETE') {
      const deleted = await this.store.delete(conversationRoute[1]);
      if (!deleted) {
        sendError(response, 404, 'conversation_not_found', 'Conversation not found.');
        return;
      }
      sendJson(response, 200, { deleted: true });
      return;
    }
    if (url.pathname === '/api/chat' && request.method === 'POST') {
      await this.handleChat(request, response);
      return;
    }
    if (url.pathname === '/api/shutdown' && request.method === 'POST') {
      sendJson(response, 202, { shuttingDown: true });
      setImmediate(() => void this.stop());
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      sendError(response, 404, 'not_found', 'API route not found.');
      return;
    }
    this.serveFrontend(url.pathname, response);
  }

  private async handleChat(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (requiresRemoteOptIn(this.config) && !this.remoteAllowed) {
      sendError(response, 403, 'remote_opt_in_required', 'Enable remote-provider opt-in in settings before sending prompts to this endpoint or model.');
      return;
    }
    const body = await readJson(request);
    if (!isRecord(body) || typeof body.conversationId !== 'string'
      || !/^[0-9a-f-]{36}$/i.test(body.conversationId)
      || typeof body.message !== 'string' || !body.message.trim() || body.message.length > 20000) {
      sendError(response, 400, 'invalid_chat_request', 'A conversationId and non-empty message of at most 20,000 characters are required.');
      return;
    }
    const conversation = await this.store.get(body.conversationId);
    if (!conversation) {
      sendError(response, 404, 'conversation_not_found', 'Conversation not found.');
      return;
    }
    const userMessage = await this.store.appendMessage(body.conversationId, 'user', body.message.trim());
    const history: ChatMessage[] = userMessage.messages.slice(0, -1).map(({ role, content }) => ({ role, content }));
    history.push({ role: 'user', content: body.message.trim() });

    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    });
    const controller = new AbortController();
    this.activeChatRequests.add(controller);
    response.once('close', () => {
      if (!response.writableEnded) {
        controller.abort(new Error('Client disconnected.'));
      }
    });
    const emit = (event: unknown): void => {
      if (!response.destroyed) {
        response.write(`data: ${JSON.stringify(event)}\n\n`);
      }
    };
    let answer = '';
    try {
      answer = await streamChatCompletion(this.config, history, (token) => emit({ token }), controller.signal);
      await this.store.appendMessage(body.conversationId, 'assistant', answer);
      emit({ done: true });
      response.end();
    } catch (error) {
      if (controller.signal.aborted) {
        if (!response.destroyed) {
          response.end();
        }
      } else {
        const message = error instanceof Error ? error.message : 'The model request failed.';
        emit({
          error: {
            code: error instanceof ProviderRequestError && message.toLowerCase().includes('timed out')
              ? 'provider_timeout'
              : 'provider_unavailable',
            message,
          },
        });
        response.end();
      }
    } finally {
      this.activeChatRequests.delete(controller);
    }
  }

  private serveFrontend(pathname: string, response: ServerResponse): void {
    const onVercel = process.env.VERCEL === '1';
    let fileName: string;
    if (pathname === '/site' || pathname === '/site/') {
      fileName = 'landing.html';
    } else if (pathname === '/' || pathname === '/index.html') {
      // Locally the app shell is served at /; on Vercel the static landing page
      // is served at the root and the app lives at /app.
      fileName = onVercel ? 'landing.html' : 'index.html';
    } else if (pathname === '/app' || pathname === '/app/' || pathname === '/app/index.html') {
      fileName = 'index.html';
    } else {
      sendError(response, 404, 'not_found', 'Page not found.');
      return;
    }
    const candidates = [
      join(__dirname, 'web', fileName),
      resolve(__dirname, '..', '..', 'src', 'web', fileName),
      resolve(process.cwd(), 'src', 'web', fileName),
      resolve(process.cwd(), 'dist', 'src', 'web', fileName),
      ...(fileName === 'index.html'
        ? [resolve(process.cwd(), 'public', 'app', 'index.html')]
        : [resolve(process.cwd(), 'public', 'index.html')]),
    ];
    let html: string | undefined;
    for (const candidate of candidates) {
      try {
        html = readFileSync(candidate, 'utf8');
        break;
      } catch {
        continue;
      }
    }
    if (html === undefined) {
      sendError(response, 500, 'frontend_missing', 'The web UI is missing. Build or restore src/web/index.html.');
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    response.end(html.replace('__NOX_TOKEN__', this.token));
  }

  private publicConfig(): Record<string, unknown> {
    return {
      provider: this.config.provider,
      baseUrl: describeEndpoint(this.config.baseUrl),
      model: this.config.model,
      remoteAllowed: this.remoteAllowed,
      authMode: this.getAuthMode(),
    };
  }

  private async providerStatus(): Promise<Record<string, unknown>> {
    const publicConfig = this.publicConfig();
    if (requiresRemoteOptIn(this.config) && !this.remoteAllowed) {
      return {
        config: publicConfig,
        provider: {
          connected: false,
          models: [],
          error: { code: 'remote_opt_in_required', message: 'This endpoint or model requires explicit remote-provider opt-in.' },
        },
      };
    }
    try {
      const models = await listProviderModels(this.config);
      return { config: publicConfig, provider: { connected: true, models } };
    } catch (error) {
      return {
        config: publicConfig,
        provider: {
          connected: false,
          models: [],
          error: {
            code: error instanceof ProviderRequestError && error.message.toLowerCase().includes('timed out')
              ? 'provider_timeout'
              : 'provider_unavailable',
            message: error instanceof Error ? error.message : 'Provider request failed.',
          },
        },
      };
    }
  }

  private authorized(request: IncomingMessage, response: ServerResponse): boolean {
    if (request.headers.authorization !== `Bearer ${this.token}`) {
      sendError(response, 401, 'unauthorized', 'A valid local session token is required.');
      return false;
    }
    return true;
  }
}

export async function startNoxServer(options: NoxServerOptions = {}): Promise<NoxServer> {
  const server = new NoxServer(options);
  await server.start();
  return server;
}

function resolveServerlessDataDir(): string | undefined {
  if (process.env.NOX_DATA_DIR) return process.env.NOX_DATA_DIR;
  if (process.env.VERCEL === '1') return '/tmp/nox-data';
  return undefined;
}

let serverlessInstance: NoxServer | undefined;

function getServerlessInstance(): NoxServer {
  if (!serverlessInstance) {
    const dataDir = resolveServerlessDataDir();
    serverlessInstance = new NoxServer({
      ...(dataDir ? { dataDirectory: dataDir } : {}),
      port: 0,
    });
  }
  return serverlessInstance;
}

/**
 * Default serverless entry point. @vercel/node requires a default export that
 * is a request handler; without it the function fails with
 * "The default export must be a function or server." This delegates to the
 * same non-listening handler used by api/index.js.
 */
export default async function handler(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const server = getServerlessInstance();
  await server.handleNodeRequest(request, response);
}

if (require.main === module) {
  void startNoxServer().then((server) => {
    const { host, port } = server.address;
    console.log(`Nox AI backend listening at http://${host}:${port}`);
    try {
      assertStartupConfig(process.env, { dataDir: process.env.NOX_DATA_DIR });
    } catch (error) {
      console.error(`Nox AI startup security check failed: ${error instanceof Error ? error.message : String(error)}`);
      void server.stop().then(() => process.exit(1));
      return;
    }
    const shutdown = (): void => {
      void server.gracefulShutdown().then(() => server.stop()).then(() => process.exit(0)).catch((error: unknown) => {
        console.error(`Nox AI shutdown failed: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      });
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  }).catch((error: unknown) => {
    console.error(`Nox AI backend failed to start: ${error instanceof Error ? error.message : String(error)}`);
    void appendFile(
      process.env.NOX_DATA_DIR ?? resolveNoxDataDirectory(),
      `Backend failed to start: ${error instanceof Error ? error.message : 'Unexpected startup error.'}\n`,
      { encoding: 'utf8', mode: 0o600 }
    ).catch((logError: unknown) => {
      console.error(`Nox AI could not write backend diagnostics: ${logError instanceof Error ? logError.message : String(logError)}`);
    });
    process.exitCode = 1;
  });
}