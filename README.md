# Nox AI

Nox AI (NOXXIN) is a local-first AI workspace with a browser UI, a Node.js
backend, a CLI, a VS Code integration, and a **native Windows/Linux/macOS Desktop
application (v2.0.0)**. It routes to OpenAI-compatible and native multi-provider
model servers, runs multimodal studio jobs, and gates feature promotion behind
human-approved benchmarks — all on your own machine. Nox AI does not install
model runtimes or download model weights.

## NOXXIN AI Desktop v2.0.0

The Desktop edition packages the full NOXXIN intelligence core as a native
Tauri 2 application with a React/TypeScript shell, delivering 7 fully live
Primary Hubs:

| Hub | Shortcut | Description |
|-----|----------|-------------|
| **Command** | `Ctrl+1` | System diagnostics, Models/Hardware/FinOps, Chat & Canvas |
| **Workspaces** | `Ctrl+2` | Project workspaces + PRIME 12-mode DAG orchestrator |
| **Research** | `Ctrl+3` | Deep Research (multi-sub-query, citations, contradictions) + MCP client |
| **Studio** | `Ctrl+4` | Multi-modal generation (Document/Image/Audio/Video/3D) |
| **Developer** | `Ctrl+5` | File explorer, Control console (Tier 0–3), Data Analyzer |
| **Memory** | `Ctrl+6` | SQLite memory (FTS5, folders, graph, backup) |
| **Labs & Control** | `Ctrl+7` | Feature registry, Skill evals, Approval queue, Plugin SDK |

**Installers**: Windows NSIS (`.exe`) and MSI (`.msi`), Linux AppImage/deb, macOS DMG.
Built via GitHub Actions (`.github/workflows/desktop-release.yml`) — no local MSVC required.

### Desktop Quick Start (Windows)

```powershell
# Download installer from GitHub Releases, or build locally:
npm.cmd ci
npm.cmd run desktop:build   # requires Visual Studio Build Tools (C++ workload)
```

The installed app runs entirely offline by default (`NOX_AUTH_MODE=local`), stores
data in `%LOCALAPPDATA%\NOXXIN AI\`, and never phones home.

## Three pillars

- **Intelligence** — streaming chat with skill routing, web/knowledge
  augmentation, and multi-provider failover (`nox-ai-core`, Gemini, Anthropic).
- **Studio** — asynchronous multimodal generation (image, video, audio, 3D,
  document) with sandboxed asset delivery and per-job progress.
- **Labs** — human-approved feature evolution (register → benchmark → promote →
  rollback) plus the Automated Skill Evals runner and scoreboard.

## Requirements

- Node.js 20 or later and npm.
- A compatible model provider. Ollama, LM Studio, and llama.cpp expose
  compatible APIs; Nox AI starts without one and reports the provider as
  disconnected until configured.

## Quick start (local)

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run typecheck
npm.cmd test -- --run
npm.cmd run nox
```

The default `nox` command starts or reuses the backend and opens the UI at
`http://127.0.0.1:4317` (loopback only). Lifecycle helpers: `npm.cmd start`,
`npm.cmd run status`, `npm.cmd stop`, and `npm.cmd run dev` (build + start).

## Provider configuration

Nox AI reads configuration from UI settings and environment variables. API keys
are never written to the settings file.

| Variable | Purpose |
| --- | --- |
| `NOX_PROVIDER` | Provider kind (e.g. `ollama`, `lmstudio`, `llamacpp`, `custom`). |
| `NOX_BASE_URL` | OpenAI-compatible base URL. |
| `NOX_MODEL` | Model identifier. |
| `NOX_API_KEY` | API key for the configured provider (kept in memory). |
| `NOX_GEMINI_API_KEY` | Gemini provider key (sent only via header). |
| `NOX_ANTHROPIC_API_KEY` | Anthropic provider key (sent only via header). |
| `NOX_ROUTER_FALLBACK_ORDER` | CSV provider failover order. |
| `NOX_PORT` / `NOX_HOST` | Bind port and host (default loopback). |
| `NOX_DATA_DIR` | Data directory for history, settings, and labs state. |
| `NOX_AUTH_MODE` | `local` (default) or `token`. |
| `NOX_API_TOKENS` / `NOX_ADMIN_TOKENS` | Token maps for `token` mode and operator RBAC. |

By default app data lives in `%LOCALAPPDATA%\Nox AI` on Windows and `~/.nox-ai`
elsewhere. Back up this directory to preserve local history and settings.

## Docker deployment

A multi-stage `Dockerfile` and `docker-compose.yml` are provided for
production-style deployment with persistent storage and graceful shutdown. See
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for `.env` recipes and operations.

```powershell
docker build -t nox-ai:latest .
docker run -p 4317:4317 -e NOX_DATA_DIR=/app/data nox-ai:latest
```

## Security summary

- Loopback-only binding by default; cross-origin requests rejected.
- Security headers, CORS allowlist, sliding-window rate limits, and daily quotas.
- Operator RBAC (`401`/`403` + audit) on all Labs mutation and eval routes.
- Zero secrets in source; keys read from environment only.
- Sandboxed HTML asset delivery (`Content-Security-Policy: sandbox` + attachment).
- Graceful shutdown drains in-flight studio jobs and flips `/readyz` to `503`.

See [SECURITY.md](SECURITY.md) for full boundaries.

## Build, test, and CI

```powershell
npm.cmd run typecheck   # tsc --noEmit
npm.cmd run build       # tsc + copy web assets to dist
npm.cmd test -- --run   # vitest (offline, deterministic)
```

GitHub Actions (`.github/workflows/ci.yml`) runs typecheck, build, tests, a
zero-`FakeProvider` check, a `dist`/`src` web parity check, and a Docker
build + container health smoke test on every push and pull request.

## VS Code

Open the repository in VS Code and press `F5` to launch the Extension
Development Host. Commands: **Nox AI: Chat**, **Nox AI: Explain Workspace**,
**Nox AI: Validate Workspace**.

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for release notes (v2.0.0 Desktop, v1.1.0, v1.0.0).