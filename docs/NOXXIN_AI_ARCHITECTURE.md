# NOXXIN AI Architecture

This document describes the complete NOXXIN AI platform architecture: the three
pillars, the eight modular subsystems, skill authoring, the OpenAI-compatible
API design, and the phased scaling plan.

## 1. Overview

Nox AI is evolving from a local-first chat application into a public-ready,
modular, multimodal, multi-agent AI platform built around three connected
pillars.

- **NOXXIN INTELLIGENCE** (core): provider-agnostic model adapter interface,
  multi-agent orchestrator, multi-field skill registry, universal tool gateway,
  partitioned memory, interaction modes, capability routing, fallback chains.
- **NOXXIN STUDIO** (generation): asynchronous multimodal pipeline for image,
  video, audio/voice, 3D, and document workflows behind an async job queue with
  pluggable provider adapters.
- **NOXXIN LABS** (evolution): controlled feature discovery, automated
  benchmarking, and human-approved release/rollback management.

## 2. The Eight Modules

Each module is strictly decoupled, dependency-injected, and communicates
through typed request/response schemas. There are no circular imports and no
global mutable singletons at module scope.

### 2.1 security_guard

- Three-tier permission model: `user_preferences`, `operational_permissions`,
  `non_negotiable_protections`.
- SSRF-safe surface-web URL validator: only public `http://`/`https://` URLs are
  allowed; `localhost`, private CIDRs (`127.0.0.0/8`, `10.0.0.0/8`,
  `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `0.0.0.0/8`), IPv6
  loopback/link-local/ULA (`::1`, `fe80::/10`, `fc00::/7`), non-HTTP schemes
  (`file://`, `ftp://`, `gopher://`), and `.onion` addresses are rejected.
- Untrusted-content sanitizer/delimiter wrapper:
  `<untrusted_content> ... </untrusted_content>` fences fetched web content,
  uploaded documents, and third-party tool output before it enters LLM context.
- Structured audit logger with typed events and filters.

### 2.2 core_router

- Provider-agnostic model adapter interface with capability-based routing.
- Capabilities: `chat`, `reasoning`, `coding`, `vision`, `image_gen`, `video_gen`,
  `audio_asr`, `audio_tts`, `embedding`.
- Fallback chains (first available, round robin) with `ProviderNotConfiguredError`.
- Adapter wrapping the existing Nox AI module (`NoxAiOpenAiAdapter`) for
  OpenAI-compatible streaming completions.
- Configurable interaction modes (11): `normal`, `expert`, `research`, `teacher`,
  `creative`, `developer`, `analyst`, `autonomous`, `critical`, `concise`,
  `deep_think`.
- Simple queries route directly through the fast single-provider path with low
  overhead; no multi-agent planning for trivial prompts.

### 2.3 skill_registry

- Strict manifest schema validator with mandatory fields: `id`, `name`, `domain`,
  `version` (semver), `description`, `triggers`, `recommendedMode`,
  `requiredCapabilities`, `allowedTools`, `permissionLevel`,
  `domainGuardrails`, `instructionsFile`, `evalCases` (at least 2 per skill).
- Dynamic skill loader.
- Intent-to-skill matcher.
- Runtime conflict detector: rejects duplicate skill IDs and unauthorized tool
  scopes.

### 2.4 tool_gateway

- Universal tool interface with flow: `identify -> validate -> check_permissions ->
  execute -> verify -> return`.
- MCP-compatible tool descriptor schema (`name`, `description`, `inputSchema`,
  `outputSchema`, `annotations`).
- Hardened surface-web fetch/search tool contracts, protected by the security
  guard.

### 2.5 memory_system

- Partitioned memory interfaces: `short_term`, `long_term_opt_in`, `project`,
  `working`, `knowledge_rag`.
- Explicit user privacy controls: `view`, `edit`, `delete`, `export`,
  `disable_memory`.
- Zero cross-user leakage via per-`user_id` scoping.

### 2.6 studio_pipeline

- Async multimodal job queue/state machine with states:
  `queued`, `running`, `completed`, `failed`, `cancelled`.
- Progress tracking, credit/cost metadata, pluggable adapter contracts for Image,
  Video, Audio/Voice, 3D, and Document studios, each recording license metadata.
- Provider adapters raise typed `ProviderNotConfiguredError` with env-var setup
  guidance when unconfigured.
- Image/Video/3D remote URL downloads go through `safe_binary_fetch.ts`, which
  enforces HTTPS, blocks DNS rebinding to private/reserved IPs (IPv4 + IPv6,
  including `::ffff:` mapped ranges), re-validates every redirect hop (max 3),
  and streams with a byte cap while honoring `AbortSignal`.
- `OpenAiCompatibleVideoAdapter` (`NOX_VIDEO_BASE_URL`, `NOX_VIDEO_MODEL`,
  `NOX_VIDEO_API_KEY`) and `OpenAiCompatible3DAdapter` (`NOX_3D_BASE_URL`,
  `NOX_3D_MODEL`, `NOX_3D_API_KEY`) support async submit→poll flows with progress
  callbacks and cancellation, and store `.mp4` / `.glb` assets.
- HTTP surface (identity-protected via `resolveRequestIdentity`, cross-user/
  unknown → `404` anti-enumeration with audit logging):
  - `GET /api/v1/studio/adapters` — lists adapters, configured flags, `licenseInfo`
    (no secrets or paths).
  - `POST /api/v1/studio/jobs` — submit job (HTTP `202`).
  - `GET /api/v1/studio/jobs` / `GET /api/v1/studio/jobs/:id` — list / read.
  - `POST /api/v1/studio/jobs/:id/cancel` — cancel.
  - `GET`/`DELETE /api/v1/studio/assets/:id` — stream (sandboxed `text/html` with
    `Content-Disposition: attachment`) or delete.
  - OpenAI-compatible `POST /v1/images/generations`, `POST /v1/audio/speech`,
    `POST /v1/videos/generations` (HTTP `202`), and `GET /v1/videos/:id`;
    unconfigured providers return HTTP `503` with `code: "PROVIDER_NOT_CONFIGURED"`.

### 2.7 labs_evolution

- Feature discovery registry: feature, source, capability, requirements,
  commercial_license, estimated_cost, compatibility, benchmark_score, status.
- Benchmark runner interface.
- Human-approved promotion and rollback manifest manager; never self-modifies
  production code.

### 2.8 agent_orchestrator

- State coordinator: `CORE` -> `PLANNER` -> selected domain skills ->
  optional `CRITIC`/`QA`.
- Strict step and token budgets, loop prevention, max step/tool-call limits,
  timeout enforcement, partial structured summary on budget hit.

## 3. Three-Pillar Flow

1. A user submits a query to the backend.
2. The core router selects a capability provider (or falls back).
3. For trivial prompts: direct single-provider completion.
4. For complex/multi-domain prompts: orchestrator runs CORE -> PLANNER -> skills
   -> CRITIC, under budgets.

## 4. Skill Packs

Ten starter skill packs live under `skills/<skill-id>/` with `manifest.json` and
`instructions.md`.

- `coding-software`
- `web-research`
- `education-tutor`
- `data-math`
- `business-strategy`
- `creative-design`
- `cybersecurity-defense`
- `health-wellness-info`
- `legal-policy-research`
- `productivity-accessibility`

## 5. Streaming & Event Protocol

Structured orchestration events are defined and ready for SSE/WebSocket
consumption:

- `status`: `started`, `routing`, `planning`, `executing`, `critic`, `completed`,
  `failed`, `budget_hit`
- `active_agent`, `active_skill`, `tool_call`, `citation`, `job_progress`,
  `content_delta`, `error`, `done`

## 6. OpenAI-Compatible API Design

- `POST /v1/chat/completions`
- `POST /v1/images/generations`
- `POST /v1/videos/generations`
- `POST /v1/audio/*` (ASR/TTS)
- `POST /v1/agents/run`
- `GET /v1/models`

The existing backend already exposes an OpenAI-compatible chat completion route
and SSE streaming through its backend endpoints.

### 6.1 Platform API (Phase 2A)

The platform is wired into `src/server.ts` via `src/modules/platform.ts` (`createNoxPlatform`):

- `GET /api/v1/platform/status` — returns configured providers (boolean flags, no secrets), loaded skills count, module readiness.
- `GET /api/v1/skills` — lists all loaded skill packs with metadata (id, name, domain, triggers, permission level).
- `POST /api/v1/platform/chat` — accepts `{ message, mode?, skillId?, userId?, enableWebSearch?, enableKnowledgeRag? }`, returns `{ content, activeMode, activeSkill, citations, ragCitations?, ragSearchMode?, traceSummary }`.
- `GET /api/v1/memory?userId=...` — lists memory records for a user.
- `GET /api/v1/memory/export?userId=...` — exports all memory records for a user.
- `DELETE /api/v1/memory/:id?userId=...` — deletes a memory record (cross-user returns 404 without existence leak).
- `POST /v1/chat/completions` — OpenAI-compatible wrapper routed through the platform orchestrator.

### 6.2 Web Intelligence (Phase 2A)

`surface_web_fetch` and `surface_web_search` tools in `src/modules/tool_gateway/` provide live hardened web access:

- **DNS-rebinding protection**: `safe_http_fetch.ts` validates every resolved IP against CIDR blockers before connecting.
- **Redirect protection**: manual redirect handling with re-validation on every hop (max 3 hops).
- **Content extraction**: strips scripts/styles, wraps output in `<untrusted_content>` delimiters, returns structured citations.
- **Search providers**: pluggable adapters for SearXNG (`SEARXNG_BASE_URL`), Brave Search API (`BRAVE_SEARCH_API_KEY`), and Tavily (`TAVILY_API_KEY`). Raises `ProviderNotConfiguredError` if none configured.

### 6.3 Durable Persistence, RAG & Identity (Phase 2B)

- **File storage** (`src/modules/persistence/file_storage.ts`): atomic JSON writes (temp sibling + `rename()`), append-only JSONL for audit, and a path guard that hashes keys with SHA-256 and rejects `..`, `/`, `\`, and null bytes.
- **Persistent stores**: `PersistentAuditLogger` (JSONL), `PersistentPartitionedMemoryStore` (atomic `memory/records.json`), and `PersistentEvolutionRegistry` (`labs/features.json`). All reload on startup when `NOX_DATA_DIR` is set; otherwise the platform falls back to in-memory stores.
- **Hybrid RAG** (`src/modules/memory_system/rag/`): a chunker (sentence-aware with overlap), a pure BM25 index, a deterministic hash-embedding provider (cosine similarity), and `HybridRagEngine` that fuses BM25 + embedding rankings via Reciprocal Rank Fusion (RRF, k=60) and persists chunks atomically. Documents indexed here are injected as retrieved context into `platform.chat()` unless `enableRag: false`.
- **Identity** (`src/modules/security_guard/identity.ts`): `RequestIdentityResolver` with two modes. `NOX_AUTH_MODE=local` (default) accepts a caller-supplied `userId`. `NOX_AUTH_MODE=token` requires a bearer token mapped to a `userId` via `NOX_API_TOKENS` (`token:userId,...`), compared with `crypto.timingSafeEqual` over SHA-256 hashes. Failures raise `UnauthorizedIdentityError` (HTTP 401).
- **New Phase 2B Knowledge routes**:
  - `POST /api/v1/knowledge/documents` — ingest a document `{ title, content }` with audit logging; returns `{ document: RagDocument }`.
  - `GET /api/v1/knowledge/documents` — list all knowledge documents for the authenticated user; returns `{ documents: RagDocument[] }`.
  - `POST /api/v1/knowledge/search` — hybrid (RRF) or BM25 search `{ query, topK?, searchMode? }`; returns `{ searchMode: 'hybrid'|'bm25', results: RagSearchResult[] }`.
  - `DELETE /api/v1/knowledge/documents/:id` — delete a document; cross-user access returns 403.
- **Knowledge RAG Embeddings** (`src/modules/memory_system/rag/embeddings.ts`): optional `OpenAiCompatibleEmbeddingAdapter` reads `NOX_EMBEDDING_BASE_URL`, `NOX_EMBEDDING_MODEL`, `NOX_EMBEDDING_API_KEY` from environment. When configured, `HybridRagEngine` fuses BM25 + cosine-similarity vector scores via Reciprocal Rank Fusion (RRF, k=60); otherwise falls back to BM25-only.
- **Frontend**: citations are now rendered through an `isSafeHttpUrl` guard (only `http:`/`https:` become links; other schemes such as `nox://rag/...` render as plain text). A Memory & Knowledge drawer lets users manage memory records and index/search RAG documents.
- **Sprint 3C Studio Web UI**: `src/web/index.html` adds a top-level **Intelligence | Studio** workspace switcher. The Studio panel provides:
  - Adapter Readiness & License Strip from `GET /api/v1/studio/adapters` (configured badges, `licenseInfo`, env-var hints).
  - 5 modality composer tabs (Document, Image, Audio, Video, 3D) with modality-specific fields.
  - Live Async Render Queue with 1.5s smart polling (only while `queued`/`running` jobs exist and tab is visible), progress bars, cancel buttons, and completed-asset Preview/Download/Delete.
  - Authenticated blob preview: `fetch()` → `Blob` → `URL.createObjectURL()` with cleanup via `URL.revokeObjectURL`; text assets (`text/markdown`, `text/html`, `text/csv`, `application/json`) render inside `<pre>` via `textContent` (never `innerHTML`, never `<iframe srcdoc>`).
  - `visibilitychange` listener pauses/resumes polling; zero `innerHTML` in Studio script; steel-blue/slate palette (no purple).
- **Sprint 4A Public Launch Hardening**: `src/modules/security_guard/` adds three modules wired into `src/server.ts`:
  - **Sliding-window rate limiter** (`rate_limiter.ts`): per-client-IP (socket address, or first `X-Forwarded-For` entry when `NOX_TRUST_PROXY=true`) sliding window. Three independent limiters: chat (60/min), studio (20/min), general (120/min) — configurable via `NOX_RATE_LIMIT_CHAT_PER_MIN`, `NOX_RATE_LIMIT_STUDIO_PER_MIN`, `NOX_RATE_LIMIT_GENERAL_PER_MIN`. Returns `429` with `code:"RATE_LIMIT_EXCEEDED"`, `Retry-After`, and `X-RateLimit-*` headers. Audit logs denials.
  - **Persistent weighted daily quota** (`quota_manager.ts`): `InMemoryQuotaManager` (no dataDir) and `PersistentQuotaManager` (`<dataDir>/quotas/<sha256(userId)>.<YYYY-MM-DD>.json`, atomic writes). UTC midnight rollover. Weights: chat=1, web_search=2, document=1, audio=3, image=5, 3d=15, video=20. `NOX_DAILY_QUOTA_UNITS` (default 1000, 0=unlimited). Returns `429` with `code:"QUOTA_EXCEEDED"`, `{remaining,limit,resetAt}`. Studio job failures trigger `refund()`. `GET /api/v1/quota` exposes current usage.
  - **Security headers + CORS** (`http_headers.ts`): `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy: camera=(), microphone=(), geolocation=()` on every response. CSP `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'` on `GET /`. Sandboxed HTML assets keep `Content-Security-Policy: sandbox` + `Content-Disposition: attachment`. CORS echoes `Access-Control-Allow-Origin` only for origins in `NOX_CORS_ORIGINS` CSV (default: same-origin, no CORS headers); `OPTIONS` preflight 204 allowed / 403 disallowed.
  - **Health probes**: `GET /healthz` → `200 {status:"ok",timestamp}`; `GET /readyz` → `200 {ready:true,skillsLoaded,modulesReady}` — both exempt from auth and rate limits.
  - **Platform status** (`GET /api/v1/platform/status`) now includes `rateLimitEnabled`, `quotaEnabled`, `corsRestricted`.
- **Sprint 4B-1 NOXXIN LABS Operator RBAC & Evolution HTTP API**: `src/modules/security_guard/identity.ts` adds `resolveOperatorIdentity()` backed by `NOX_ADMIN_TOKENS` (constant-time `sha256` + `timingSafeEqual`, matching `NOX_API_TOKENS` conventions). In `token` mode, missing/invalid token → `401`, valid non-admin token → `403` + audit denial, empty `NOX_ADMIN_TOKENS` → fail-closed `403`. In `local` mode, enforces admin tokens if configured, otherwise permits local dev operator (`X-Nox-User-Id` or `"local-operator"`). `src/server.ts` exposes 7 Labs routes:
  - `GET /api/v1/labs/features` — list (optional `?status=` filter); accessible in local mode or any valid token.
  - `GET /api/v1/labs/features/:id` — one feature, or `404`.
  - `POST /api/v1/labs/features` — **operator-only**; validates `name`, `source`, `capability`, `requirements`, `commercialLicense`, `estimatedCost`, `compatibility` → `201` + audit.
  - `POST /api/v1/labs/features/:id/benchmarks` — **operator-only**; `suite`, `score`, `passed`, `notes?` → `200` + audit.
  - `POST /api/v1/labs/features/:id/promote` — **operator-only**; requires `approvedBy` + `approvalNote` (400 if missing); `409 NO_PASSING_BENCHMARK` if no passing benchmark; `409 LICENSE_NOT_COMMERCIAL_SAFE` if `commercialLicense` is non-commercial (`non-commercial`, `NC`, `research-only`); transitions to `promoted` + audit.
  - `POST /api/v1/labs/features/:id/rollback` — **operator-only**; requires `rolledBackBy` + `reason`; `409 NOT_PROMOTED` if not currently promoted; transitions to `rolled_back` + audit.
  - `GET /api/v1/labs/audit` — **operator-only**; `?limit=50` clamped `1..200`; returns sanitized entries (no tokens/secrets/paths).
  - `GET /api/v1/platform/status` adds `labsReady` + `operatorAuthConfigured`.
- **Sprint 4B-2 Labs Web UI**: `src/web/index.html` adds a third `Labs` workspace tab (preserving Intelligence/Studio DOM state) and a live header **Daily Quota Pill** (`GET /api/v1/quota`, refreshed on load and after chat/Studio/Labs mutations, showing `remaining/limit` or `Unlimited`). The Labs panel lazy-loads `GET /api/v1/labs/features` + `/api/v1/labs/audit?limit=50` only when opened (zero idle polling), with an in-memory-only password-masked Operator Token (`let labsOperatorToken`, never `localStorage`/cookies, with Clear button), status filter + Feature Registry, Register form, and per-feature Benchmark/Promote (`approvedBy`+`approvalNote`)/Rollback (`rolledBackBy`+`reason`, disabled unless `promoted`) controls, plus an Audit Trail viewer. All DOM uses `createElement`+`textContent` (zero `innerHTML`), feature `source` URLs validated via `isSafeHttpUrl` + `rel="noopener noreferrer"`, and `401`/`403`/`409` surface inline (operator-token banner / exact server reason).
- **Sprint 5C-2 Automated Skill Evals UI**: the **NOXXIN LABS** tab in `src/web/index.html` gains an **Automated Skill Evals** panel (default **Dry Run (0 cost)** checked, provider/skill-scope/pass-threshold/link-to-feature selectors, in-flight `Running evals...` state) that posts to `/api/v1/labs/evals/run` and renders a persisted run history + per-skill/per-case scoreboard (0–10 score, latency, sanitized failure reasons) built entirely with `createElement`+`textContent` (zero `innerHTML`, in-memory `labsOperatorToken` only). A linked `recordToFeatureId` run auto-refreshes the Feature Registry so the recorded benchmark unlocks Promote live; history lazy-loads on tab open with inline `401/403` "Operator token required" handling.
- **Sprint 5C-1 Automated Skill Eval Runner**: `src/modules/labs_evolution/eval_runner.ts` adds `SkillEvalRunner`, a deterministic operator-gated evaluator that executes every selected skill pack's `evalCases` (from `skills/*/manifest.json`, never mutated) against a chosen `providerId` or the default `CoreRouter`. Supports zero-cost `dryRun: true` manifest/case validation (`providerId: "dry-run"`, 0 LLM calls), bounded concurrency (`maxConcurrency = 2`), a hard `maxCases = 50` cap, and per-case `AbortController` timeouts (`caseTimeoutMs`, default 15000 ms, `clearTimeout` in `finally`) that isolate a single timeout/throw as a failed case with a sanitized error. Deterministic scoring checks non-empty response, case-insensitive keyword/phrase match derived from `expectedBehavior`, and records `domainGuardrails` coherence, producing a typed `SkillEvalRunReport` (per-skill pass rates, latency ms, `passRate`, `passed` vs `passThreshold`). `eval_store.ts` adds `EvalRunStore` + `InMemoryEvalRunStore` + `PersistentEvalRunStore` (atomic `<dataDir>/labs/eval_runs.json`, ring-buffered to the latest 50 runs). When `recordToFeatureId` is set, the runner pre-flights the feature (`404` before any LLM call), records a structured `BenchmarkResult` normalized to the existing 0–10 score scale, and logs to `AuditLogger` so the Labs promotion gate unlocks on `passed === true` for commercial-safe features. `platform.ts` exposes `evalStore` + `evalRunner`; `src/server.ts` adds operator-only `POST /api/v1/labs/evals/run` (201; `503 SERVER_SHUTTING_DOWN` while draining), `GET /api/v1/labs/evals` (optional `?limit=` clamped `1..50`), and `GET /api/v1/labs/evals/:id` (`404`), all behind `resolveOperator` (401/403 + audit denial), the general rate limiter, and `AuditLogger`.
- **Sprint 5B Live Streaming Web UI**: `src/web/index.html` adds a dynamic **Provider Selector** (`Auto (Failover)` + options from `GET /api/v1/platform/providers` showing configured/circuit state) to the Intelligence toolbar, and upgrades chat submission to stream live tokens from `POST /api/v1/platform/chat/stream` via `fetch()` + `ReadableStream` chunk-buffered SSE parsing (split on blank lines, multi-line `data:`, JSON in try/catch, `releaseLock()` in finally). A **Stop** button backed by `AbortController` cancels in-flight streams cleanly (partial tokens preserved with a `Stopped` chip, no error banner on `AbortError`). Live status chips render `active_skill`, `providerId`, `Failover` (amber), `web_citations` (validated via `isSafeHttpUrl` + `rel="noopener noreferrer"`), and `rag_citations` strictly via `createElement`+`textContent` (zero `innerHTML`), with smart auto-scroll (only when within 80px of bottom). Quota pill + provider health refresh on stream finish/stop/error. Toolbar wraps below 640px; steel-blue/slate palette with semantic green/amber/red chips (no purple/violet).
- **Sprint 5A Multi-Provider Failover & SSE Streaming**: `src/modules/core_router/` adds native zero-dependency `GeminiProviderAdapter` (`NOX_GEMINI_API_KEY`/`NOX_GEMINI_MODEL`/`NOX_GEMINI_BASE_URL`; key sent ONLY via `x-goog-api-key` header, never `?key=`) and `AnthropicProviderAdapter` (`NOX_ANTHROPIC_API_KEY`/`NOX_ANTHROPIC_MODEL`/`NOX_ANTHROPIC_BASE_URL`; `x-api-key` + `anthropic-version: 2023-06-01`), both implementing `complete()` + chunked `stream()` with line-buffered SSE parsing and injectable `fetch`. `circuit_breaker.ts` (`CircuitBreakerImpl`, 3 transient failures → 30s open → half-open probe, injectable clock) upgrades `CoreRouter` with transient-failure failover (`429/500/502/503/504`/network), `NOX_ROUTER_FALLBACK_ORDER`, optional explicit `providerId`, and `AuditLogger` `router.failover` events; non-transient `400/401/403` never trip the breaker. `platform.ts` registers all 3 adapters and adds `listProviders()` + async `chatStream()` yielding typed events. `src/server.ts` adds `GET /api/v1/platform/providers` (zero secrets) and `POST /api/v1/platform/chat/stream` (SSE + `X-Accel-Buffering: no`, client-disconnect `AbortController` cleanup, rate limit + daily quota with pre-token refund). `POST /api/v1/platform/chat` stays backward compatible and accepts optional `providerId`.
- **Sprint 4C Containerization & Graceful Shutdown**: production `Dockerfile` (multi-stage `node:20-alpine`, non-root `USER node`, `/app/data` pre-created and `chown`ed to `node:node` before dropping privileges) runs the HTTP server in the **foreground** as PID 1 via `CMD ["node", "dist/src/server.js"]` (never the detached `cli.js start` daemon) so `docker stop`'s `SIGTERM` directly triggers `gracefulShutdown()`. Container binds `0.0.0.0` via `NOX_HOST=0.0.0.0` while the bare-metal default stays `127.0.0.1`. `HEALTHCHECK` probes `http://127.0.0.1:4317/healthz`. Graceful shutdown flips `/readyz` to `503 {ready:false,shuttingDown:true}`, rejects new Studio jobs with `503 SERVER_SHUTTING_DOWN`, drains in-flight Studio jobs up to `NOX_SHUTDOWN_TIMEOUT_MS` (default 15000) via `AbortController`, then exits `0`. `src/modules/security_guard/startup_check.ts` (`validateStartupConfig`/`assertStartupConfig`) fails fast with `StartupSecurityError` when `NOX_STRICT_PROD=true` and auth is misconfigured, never echoing secret values. `docker-compose.yml` defines `nox-ai` (persistent `nox_data:/app/data`, `stop_grace_period: 20s`, healthcheck) plus an optional `profiles: ["search"]` SearXNG service. See `docs/DEPLOYMENT.md` for `.env` recipes.

## 7. Frontend Integration Contract

If no frontend exists, integrate one with:

- Streaming events consumed via SSE/WS.
- Interaction mode switcher.
- Skill selector.
- Async Studio job drawer.
- Memory privacy panel.
- All nine interaction states: `default`, `hover`, `focus`, `active`, `loading`,
  `disabled`, `empty`, `error`, `success` across mobile, tablet, and desktop.

## 8. Phased Scaling Plan

- Phase 1: local single-provider routing and fast chat path (complete).
- Phase 2: skill registry and simple multi-skill orchestration (complete).
- Phase 3: multimodal studio jobs and provider adapters (in progress).
- Phase 4: human-approved evolution and release gates.

## 9. Security, Performance, Failure Handling

- Zero hardcoded secrets; env vars only with `.env.example` documentation.
- Prompt injection defense: untrusted content fenced with delimiters before LLM
  context.
- No self-modifying production code in labs.
- Performance budgets: registry load, route resolution, security URL validation
  under 50 ms with zero external network calls during unit tests.

## 10. Testing

Deterministic offline-safe unit and integration tests under `tests/`.
