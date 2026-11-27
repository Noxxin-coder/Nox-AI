# Changelog

All notable changes to Nox AI are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
semantic versioning.

## [1.1.0] - 2026-11-24

NOXXIN v1.1 release: multi-provider routing, multimodal studio, human-approved
labs evolution, and the automated skill-eval engine with its Labs UI.

### Added
- **Sprint 5A — Multi-provider failover & SSE streaming:** native zero-dependency
  `GeminiProviderAdapter` and `AnthropicProviderAdapter` (keys sent only via
  headers), a circuit breaker (3 transient failures open the circuit, 30s
  cooldown, half-open probe), `NOX_ROUTER_FALLBACK_ORDER`, and live token
  streaming via `POST /api/v1/platform/chat/stream`.
- **Sprint 5B — Live streaming web UI:** provider selector and chunk-buffered SSE
  parsing with a Stop control in the Intelligence workspace.
- **Sprint 5C-1 — Automated Skill Eval Runner:** deterministic operator-gated
  execution of every skill pack's `evalCases` (dry-run and live), bounded
  concurrency, per-case timeouts, ring-buffered report persistence (latest 50),
  and automatic 0–10 benchmark bridging into Labs via `recordToFeatureId`.
- **Sprint 5C-2 — Skill Evals UI:** Automated Skill Evals panel in the Labs tab
  with run form, run history, and per-skill/per-case scoreboard (zero
  `innerHTML`, in-memory operator token only).
- **Release polish:** whole-file zero-`innerHTML` purity in `src/web/index.html`,
  GitHub Actions CI + Docker build/smoke workflow, and v1.1.0 release docs.

### Changed
- `package.json` version bumped to `1.1.0`.

## [1.0.0] - 2026-10-01

Initial stable release covering Phases 1–4.

### Added
- **Phase 1:** local single-provider routing and fast chat path.
- **Phase 2:** skill registry and multi-skill orchestration.
- **Phase 3:** multimodal studio jobs (image, video, audio, 3D, document) with
  provider adapters and sandboxed asset delivery.
- **Phase 4:** human-approved labs evolution and release gates
  (`PersistentEvolutionRegistry`, benchmark/promote/rollback) plus security
  hardening (rate limiting, daily quotas, CORS allowlist, security headers,
  operator RBAC, and graceful shutdown).