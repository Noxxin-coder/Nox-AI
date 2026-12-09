# Changelog

All notable changes to Nox AI are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
semantic versioning.

## [2.1.2] - 2026-12-10 — Windows Packaged Sidecar & UI Hotfix

Hotfix release resolving packaged Windows `.exe` sidecar auto-start and
polishing live Chat / navigation rail UX discovered during `v2.1.1` testing.

### Fixed
- **Packaged Windows `.exe` Sidecar Auto-Start**: Added background
  `sidecar::auto_start_sidecar` invocation inside Tauri `.setup(...)` in
  `desktop/src-tauri/src/main.rs` so the bundled Node sidecar boots
  automatically on desktop launch without manual restart.
- **Sidecar Startup Diagnostics & Error Capturing**: Captured redacted stderr
  tail (`stderr_tail` + drained stdout) in `desktop/src-tauri/src/sidecar.rs`,
  set safe sidecar `current_dir`, added `"starting"` / `"error"` states with
  early `try_wait()` crash detection and redacted `lastError` forwarding via
  `get_sidecar_credentials` and `get_sidecar_status`, plus staged an isolated
  CommonJS `package.json` in `scripts/stage-desktop-resources.cjs`.
- **Chat Error Banner & Retry Fix**: Fixed stale rejected credential promise
  caching in `desktop/src/lib/chatApi.ts`, deduplicated stacked
  `Sidecar unavailable` `<ErrorBanner>` alerts in `ChatWorkspaceView.tsx`, and
  surfaced redacted `lastError` details cleanly in `CommandHome.tsx` & Chat.
- **Clean Navigation Rail & Zero-API Privacy Default**: Removed internal dev
  milestone badges (`M3`–`M9`) from `Rail.tsx` and stale `M* — Planned` hints
  from `ContextSidebar.tsx`; defaulted Chat Privacy selector in
  `ChatWorkspaceView.tsx` to `local`.

### Added
- **Isolated Installed-Bundle Boot Test**: Added a real temporary-directory
  execution smoke test in `tests/modules/release_packaging.test.ts` verifying
  staged `runtime/node[.exe]` boots `dist/src/sidecar.js` completely outside the
  repo with `NOX_DATA_DIR`, `NOX_SKILLS_DIR`, `/healthz`, `/readyz`
  (`skillsLoaded: 10`), and clean stdin-EOF shutdown.

## [2.1.0] - 2026-12-07 — Sovereign Edition

Zero-API-Key local Sovereign AI, standalone bundled-Node Windows/Linux/macOS
installers, local GGUF inference & embeddings, Sovereign Multimodal Studio,
Model Factory ChatML exporter, and hardened multi-OS CI release pipeline.

### Added
- **Phase M13 — Binary Manager, Model Hub & Sovereign Engine**: Automatic
  discovery/checksum-verified installation of `llama-server`, `whisper-cli`,
  `piper`, `sd-server`, and `blender`; Apache-2.0 / MIT GGUF catalog + custom
  `.gguf` validation/import (`isGgufMagicValid`); managed loopback engine
  start/stop/auto-resume; `NOXXIN-Core` system identity injection.
- **Phase M14 — Sovereign Onboarding Wizard & Embeddings**: First-run 1-Click
  Sovereign Setup Wizard (`SovereignOnboardingModal.tsx`), local vector
  embeddings (`SovereignEmbeddings`) fused with BM25 FTS5 RRF search in
  `SqliteMemoryEngine`, and self-hosted `noxxin-cloud` GPU adapter (fail-closed
  in `local` privacy mode).
- **Phase M15 — Sovereign Studio Workers**: Loopback-validated local workers in
  `studio_pipeline/` (`assertLoopbackWorkerUrl`), OpenAI-compatible & local
  `/sdapi/v1/txt2img` / `/v1/3d/generate` support, honest `Offline Native` /
  `Sovereign Local` / `Cloud API` / `Not Running` Studio badges with setup hints.
- **Phase M16 — Model Factory & Standalone `.exe` Packaging**: Consent-gated,
  secret/PII-scrubbing ChatML `.jsonl` exporter (`dataset_exporter.ts`),
  Python training/eval scripts (`training/`), `--bundle-node` resource staging
  (`bundledNode: true` + `runtime/node[.exe]`), silent Windows sidecar spawn
  (`CREATE_NO_WINDOW`), and tag-triggered GitHub Release publishing.

### Fixed
- Aligned Rust Tauri IPC structs (`sidecar.rs`, `config.rs`, `hardware.rs`,
  `diagnostics.rs`) with `camelCase` JSON matching `src/server.ts` `/readyz` and
  `desktop/src/lib/tauriBridge.ts`, added `tauriVersion` to `get_app_info`, and
  moved `export_diagnostics` onto Tauri's blocking pool (`#[tauri::command(async)]`).
- Hardened `diagnostics.rs` and `logging.rs` secret redaction for multi-token
  `Bearer`, bare `sk-`/`AIza` keys, and JSON `"key":"value"` entries.
- Hardened `.github/workflows/desktop-release.yml` with `projectPath: desktop`
  and `APPIMAGE_EXTRACT_AND_RUN=1` alongside OS-specific `--bundles`.

---

## [2.0.0] - 2026-12-02

NOXXIN v2.0 Desktop Ecosystem release: 7 fully live Primary Hubs, local-first AI
desktop operating environment with Tauri 2 native host, SQLite persistence,
branching chat, MCP client, Deep Research, PRIME DAG orchestrator, Control
Engine, Data Studio, Multi-modal Studio, Labs & Plugin SDK, and production
packaging with NSIS/MSI installers.

### Added
- **Phase M1 — Desktop Foundation**: Tauri 2 Rust native host with sidecar
  lifecycle, OS Keyring secret vault (write-only), ephemeral per-launch auth,
  loopback-only binding, structured redacted logging, system tray.
- **Phase M2 — Design System & Shell**: Arctic & Steel Blue tokens (Dark/Light),
  9 UI primitives, 7-Hub navigation rail, collapsible Context Sidebar,
  resizable Inspector Split Pane, global Ctrl+K Command Palette, 10 keyboard
  shortcuts, TopBar/StatusBar with live sidecar status.
- **Phase M3 — SQLite Memory & Knowledge Engine**: `sqlite_driver.ts`,
  `sqlite_memory_engine.ts`, `folder_indexer.ts` with FTS5 search,
  contradictions, uncertainty, folder indexing, knowledge graph, backup/restore.
  Desktop Memory Hub (4 tabs: Memories, Folders, Graph, Backup).
- **Phase M4 — Hardware-Aware Intelligence & FinOps**: Hardware Profiler
  (`nvidia-smi` via `execFile`, 10s cache), Model Recommender (catalog + 4-way
  fit), Local Runtime Manager (Ollama/llama.cpp discovery, idle auto-unload,
  benchmark), Hard Privacy Gate (fail-closed `local` mode, 0 cloud calls
  proven), FinOps Ledger (SQLite `usage_ledger`/`finops_budgets`, `$0` local
  allowed). Desktop Models/Hardware/FinOps in Command Hub.
- **Phase M5 — Branching Streaming Chat & Live Canvas**: ConversationStore
  (SQLite branching, `forkConversation`), Context Budget Engine (deterministic
  compaction), SSE Streaming (`/api/v1/conversations/:id/messages/stream` with
  typed events), Sandboxed ArtifactCanvas (`<iframe sandbox="">`, zero
  `allow-scripts`). Desktop ChatWorkspaceView in Command Hub.
- **Phase M6 — MCP Client & Deep Research**: MCP Client (JSON-RPC 2.0, SSRF
  guard, per-tool `allowedTools`, SQLite `mcp_servers`), Deep Research (multi-
  sub-query planner, `<untrusted_external_content>` isolation, contradiction
  detection, SQLite `research_reports`, `local_only` guard). Desktop ResearchView
  (Deep Research + MCP tabs).
- **Phase M7 — Workspaces & PRIME DAG Orchestrator**: Workspaces (privacy
  policy `local_only`/`hybrid`/`cloud_allowed`), PRIME Orchestrator (12 modes:
  `autonomous`/`direct`/`collaboration`/`debate`/`council`/`swarm`/
  `sequential`/`deep_research`/`architect`/`critic`/`review`/`simulation`,
  Kahn's algorithm DAG, ceilings `depth=3`/`tasks=16`/`retries=2`, checkpoints,
  pause/resume/cancel). Desktop WorkspacesPrimeView.
- **Phase M8 — NOXXIN CONTROL Engine**: Tier 0–3 authorization (read/write/
  execute/approval-required), SQLite `action_ledger` + `control_approvals`,
  workspace `realpathSync` containment, symlink/`.env`/`.pem` guards, Tier 1
  rollback snapshots, `execFile`-only allowlisted runner (`git_status`,
  `git_diff`, `npm_test`, `npm run typecheck`, `npm run build`, `node -v`).
- **Phase M9 — Developer/Data Workbench**: File Explorer (edit/save), Control
  Console (Tier 0–3 queue, ledger, rollback, approval), Data Analyzer (CSV/
  JSON/MD/HTML schema inference, stats, HTML-escaped export).
- **Phase M10 — Multi-Modal Studio**: 5 adapters (Document/Image/Audio/Video/3D),
  job queue, sandboxed previews, license visibility. Desktop StudioView.
- **Phase M11 — Labs & Plugin SDK**: Feature registry, Automated Skill Evals
  (dry-run), Control Approval Queue + Action Ledger, Plugin Registry (manifest
  validation: semver, slug ID, kind, Tier 0–3 permissions, zero `eval`). Desktop
  LabsControlView.
- **Phase M12 — Production Packaging**: Arctic-Steel brand icons (PNG/ICO, pure
  Node `zlib`), deterministic sidecar resource staging (`scripts/stage-desktop-
  resources.cjs`, zero secrets), redacted diagnostics export (`export_diagnostics`
  IPC, scrubs Bearer/sk-/AIza/32-hex), Release Channel selector (`stable`/`beta`),
  multi-OS GitHub Actions workflow (Windows NSIS/MSI, Linux AppImage/deb, macOS
  DMG), Rust `cargo check` + `cargo test` on `windows-latest`, Ed25519 updater
  signing support, Authenticode notes, clean-VM QA checklist.

### Changed
- `package.json` version bumped to `2.0.0` (Desktop), `1.1.0` (Core remains).
- `desktop/src-tauri/tauri.conf.json` → `targets: ["nsis", "msi"]`, strict CSP
  preserved, `resources/sidecar/**/*` bundled.
- `DesktopSettings` → added `releaseChannel: "stable" | "beta"`.
- Sidecar resolution → production `resource_dir()/sidecar/` first, dev fallback.

### Security
- Zero `FakeProvider` in `src/`, zero `innerHTML`/`dangerouslySetInnerHTML` in
  `desktop/src/`, zero `allow-scripts`, zero `eval`/`new Function` in new code.
- `execFile`-only runner, symlink/secret-file containment, cross-user `404`.
- Diagnostics redact Bearer, `sk-*`, `AIza*`, 32+ hex, `NOX_*_KEY/TOKEN`.

---

## [1.1.0] - 2026-11-24

NOXXIN v1.1 release: multi-provider routing, multimodal studio, human-approved
labs evolution, and the automated skill-eval engine with its Labs UI.

### Added
- **Sprint 5A — Multi-provider failover & SSE streaming**: native zero-dependency
  `GeminiProviderAdapter` and `AnthropicProviderAdapter` (keys sent only via
  headers), a circuit breaker (3 transient failures open the circuit, 30s
  cooldown, half-open probe), `NOX_ROUTER_FALLBACK_ORDER`, and live token
  streaming via `POST /api/v1/platform/chat/stream`.
- **Sprint 5B — Live streaming web UI**: provider selector and chunk-buffered SSE
  parsing with a Stop control in the Intelligence workspace.
- **Sprint 5C-1 — Automated Skill Eval Runner**: deterministic operator-gated
  execution of every skill pack's `evalCases` (dry-run and live), bounded
  concurrency, per-case timeouts, ring-buffered report persistence (latest 50),
  and automatic 0–10 benchmark bridging into Labs via `recordToFeatureId`.
- **Sprint 5C-2 — Skill Evals UI**: Automated Skill Evals panel in the Labs tab
  with run form, run history, and per-skill/per-case scoreboard (zero
  `innerHTML`, in-memory operator token only).
- **Release polish**: whole-file zero-`innerHTML` purity in `src/web/index.html`,
  GitHub Actions CI + Docker build/smoke workflow, and v1.1.0 release docs.

### Changed
- `package.json` version bumped to `1.1.0`.

---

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