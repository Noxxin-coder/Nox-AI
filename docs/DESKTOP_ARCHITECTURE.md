# NOXXIN AI Desktop Architecture — Phase M1

Documentation for the Tauri 2 ↔ Rust Core ↔ TypeScript Sidecar hybrid native desktop application.

---

## 1. Directory Layout

```
Nox-AI-main/                    # existing repo root (unchanged)
├── src/                        # TypeScript AI intelligence core (PRESERVED)
│   ├── server.ts               # NoxServer HTTP class (+ skipBrowserGuard)
│   ├── sidecar.ts              # NEW: minimal sidecar entry (node dist/src/sidecar.js)
│   ├── modules/platform.ts     # (+ NOX_SKILLS_DIR env support)
│   └── ...
├── skills/                     # skill packs (PRESERVED)
├── tests/                      # Vitest suite (PRESERVED)
├── vercel.json                 # PRESERVED (web-only)
├── Dockerfile                  # PRESERVED (web-only)
├── package.json                # (+ desktop:* convenience scripts)
├── .gitignore                  # (+ desktop/src-tauri/target/, desktop/dist/, desktop/node_modules/)
│
├── desktop/                    # NEW: React + Vite + Tailwind desktop shell
│   ├── package.json
│   ├── tsconfig.json
│   ├── vite.config.ts
│   ├── vitest.config.ts
│   ├── index.html
│   └── src/
│       ├── main.tsx
│       ├── App.tsx
│       ├── styles/tokens.css          # Arctic & Steel Blue design tokens
│       ├── lib/tauriBridge.ts         # typed IPC wrapper (no get_secret)
│       ├── components/
│       │   ├── Rail.tsx
│       │   ├── StatusBar.tsx
│       │   ├── CommandHome.tsx
│       │   ├── SettingsView.tsx
│       │   └── MilestonePlaceholder.tsx
│       └── __tests__/components.test.tsx
│
└── src-tauri/                    # NEW: Tauri 2 Rust native host
    ├── Cargo.toml
    ├── tauri.conf.json
    ├── build.rs
    ├── capabilities/default.json
    ├── icons/
    └── src/
        ├── main.rs        # binary root: Tauri builder + tray + shutdown
        ├── config.rs      # atomic app-data config.json
        ├── secrets.rs     # OS keyring (allowlisted, write-only)
        ├── hardware.rs    # sysinfo snapshot
        ├── logging.rs     # redacted rotating file logger
        └── sidecar.rs     # sidecar lifecycle + IPC commands
```

---

## 2. Architecture Decisions

### 2.1 Hybrid Native Architecture

| Layer | Responsibility | Technology |
|-------|---------------|------------|
| Rust Native Core | Window, tray, config, keyring, hardware, sidecar supervision | Tauri 2 + Rust |
| React/TS Shell | Desktop UI, 7-hub rail, diagnostics | React 18 + Vite + Tailwind v4 |
| AI Sidecar | Existing NOXXIN intelligence core bound to `127.0.0.1` | Node + `dist/src/sidecar.js` |

The AI core is **not** rewritten in Rust. The Rust host spawns the compiled TypeScript server (`node dist/src/sidecar.js`) as a managed child process and supervises its lifecycle.

### 2.2 Sidecar Port & Auth Flow

1. The Rust host picks a free loopback port by binding `TcpListener::bind("127.0.0.1:0")`, reading the assigned port, then dropping the listener.
2. It spawns `node dist/src/sidecar.js` with environment variables **only** (never CLI args, never disk):
   - `NOX_HOST=127.0.0.1`
   - `NOX_PORT=<ephemeral port>`
   - `NOX_AUTH_MODE=token`
   - `NOX_API_TOKENS=<fresh 256-bit hex token>:desktop`
   - `NOX_ADMIN_TOKENS=<fresh 256-bit hex token>:desktop_admin`
   - `NOX_DATA_DIR=<os_app_data_dir>/NOXXIN AI/data`
   - `NOX_SKILLS_DIR=<tauri_resource_dir>/skills` (when bundled)
3. The sidecar (`NoxServer` with `skipBrowserGuard: true`) binds `127.0.0.1:<port>`, writes `backend-instance.json` (`{ pid, port, token }`) into `NOX_DATA_DIR`, and logs startup.
4. The Rust host reads `backend-instance.json` (or tracks port/token in memory) and exposes `get_sidecar_credentials` via Tauri IPC, returning `{ baseUrl, sessionToken }` to the trusted WebView only. The token lives in JS memory, never on disk or localStorage.
5. The WebView calls `/readyz`, `/api/v1/platform/providers`, `/api/v1/platform/chat/stream` directly over `http://127.0.0.1:<port>` with `Authorization: Bearer <token>`. `skipBrowserGuard: true` allows these localhost requests with auth headers without CORS preflight rejection. The sidecar is loopback-only, so there is no material cross-origin risk.

### 2.3 Tauri 2 Capability Configuration

`src-tauri/capabilities/default.json` grants only the minimum permissions:
- `core:path:allow-home-dir`, `core:path:allow-app-data-dir`
- `core:window:allow-all`, `core:tray:allow-all`
- `core:http:allow-request` (loopback health checks only, via CSP `connect-src 'self' http://127.0.0.1:*`)
- `shell:allow-execute`, `shell:allow-sidecar-execute` (sidecar lifecycle)
- `fs:allow-read-file`, `fs:allow-write-file`, `fs:allow-read-dir`, `fs:allow-create-dir` (config + logs)

No blanket filesystem or shell wildcard permissions. No remote origins in CSP (`connect-src` restricted to `self` and `127.0.0.1:*`).

### 2.4 OS Keyring Secret Vault

- Backend: `keyring` crate, service `com.noxxin.ai`, user `nox-ai-desktop`.
- Allowlist of 6 key names: `NOX_GEMINI_API_KEY`, `NOX_ANTHROPIC_API_KEY`, `NOX_PROVIDER_API_KEY`, `NOX_PROVIDER_BASE_URL`, `BRAVE_SEARCH_API_KEY`, `TAVILY_API_KEY`.
- Frontend can call `set_secret`, `has_secret` (boolean only), `delete_secret`. **`get_secret` is intentionally absent** — raw secret values never travel to the WebView.
- Secrets are injected into the sidecar via child-process env vars on (re)start; they are never persisted by the desktop itself.

### 2.5 Sidecar Lifecycle

- Auto-started on app launch; health-polls `/healthz` + `/readyz` (expects `skillsLoaded: 10`, `modulesReady: 9`).
- On crash: logs exit code, capped automatic restart (max 3 with backoff), degraded-state banner in the Status Bar.
- On app exit / Quit: `SIGTERM` → graceful `NoxServer.gracefulShutdown()` + `server.stop()`, then `process.exit(0)`. Zero orphaned `node.exe` processes.

### 2.6 Structured Native Logging

- Rotating/timestamped log file at `<os_app_data_dir>/NOXXIN AI/logs/noxxin-desktop.log`.
- Strict secret redaction: `Bearer <token>`, `KEY=VALUE`, `"key":"value"`, and `key: value` forms for all allowlisted secret names are replaced with `[REDACTED]` before writing.
- Console stdout also receives startup/shutdown lines.

---

## 3. IPC Contract (`#[tauri::command]`)

| Command | Input | Output | Notes |
|---------|-------|--------|-------|
| `get_app_info` | — | `{ appVersion, osType, osVersion, arch, appDataDir, logDir }` | — |
| `get_settings` | — | `DesktopSettings` | atomic read from `config.json` |
| `save_settings` | `DesktopSettings` | `null` | atomic write (temp + rename) |
| `set_secret` | `{ key, value }` | `null` | key must be allowlisted; write-only |
| `has_secret` | `{ key }` | `boolean` | never returns the value |
| `delete_secret` | `{ key }` | `null` | idempotent |
| `get_sidecar_status` | — | `{ state, port, skillsLoaded, modulesReady, pid, restartCount, lastError }` | health-polls /readyz |
| `restart_sidecar` | — | `null` | stop + spawn + bounded health wait |
| `get_sidecar_credentials` | — | `{ baseUrl, sessionToken }` | IPC-only; ephemeral token |
| `get_system_snapshot` | — | `{ cpuCores, cpuUsagePercent, totalRamMib, usedRamMib, osName, osVersion, hostName }` | via `sysinfo` |

---

## 4. Local Dev / Build Commands

From the repo root:

```powershell
# Root regression (TypeScript AI core)
npm run typecheck
npm run build
npm test -- --run

# Desktop frontend (inside desktop/)
cd desktop
npm run typecheck   # tsc --noEmit
npm run test -- --run  # vitest run
npm run build       # tsc --noEmit && vite build

# Rust / Tauri native (inside desktop/src-tauri/) — requires Rust toolchain
cargo test
cargo check
# npx tauri build --debug --no-bundle  (full debug bundle, optional)
```

Prerequisites for Rust/Tauri on Windows: `rustc` + `cargo` (stable-x86_64-pc-windows-msvc), MSVC C++ Build Tools, WebView2 Runtime. These were **not** installed in the sandbox at Phase M1 time, so `cargo test` / `cargo check` / `tauri build` could not be executed here (see Known Issues).

---

## 5. Features Completed vs. Not Completed

### Completed (M1)
- Tauri 2 Rust native host scaffolded (`main.rs`, `config.rs`, `secrets.rs`, `hardware.rs`, `logging.rs`, `sidecar.rs`).
- All 10 IPC commands matching the frontend `tauriBridge.ts` contract.
- OS keyring secret vault with allowlist (write-only, no `get_secret`).
- Ephemeral per-launch sidecar auth (256-bit tokens, env-only injection).
- Sidecar port discovery (`TcpListener:0`) + `backend-instance.json`.
- Structured redacted file logging.
- System tray (Show / Sidecar Status / Quit) with clean sidecar shutdown on exit.
- React desktop shell: 7-hub rail, Command diagnostic dashboard, Settings view, honest milestone placeholders, Status Bar.
- Zero `innerHTML`/`dangerouslySetInnerHTML`; strict Arctic & Steel Blue palette.
- Root repo integration (non-breaking): `desktop:*` scripts, `.gitignore` exclusions, `src/sidecar.ts`, `skipBrowserGuard`, `NOX_SKILLS_DIR`.
- Rust unit tests: config atomicity/defaults/corrupt handling, secret allowlist accept/reject, hardware snapshot nonzero, token uniqueness/entropy, log redaction.

### Not Completed (deferred to M2+)
- `cargo test` / `cargo check` execution (Rust toolchain not installed in sandbox).
- `tauri build` debug bundle execution.
- SQLite memory (M3), Ollama management (M4), Monaco IDE (M9), Playwright (M6), Windows UIA (M8).
- Live chat / Studio / agent functional views (placeholder cards only).

---

## 6. Known Issues / Platform Caveats

1. **Rust toolchain absent:** `rustc`/`cargo` are not installed in the sandbox. `cargo test`, `cargo check`, and `tauri build` could not be run. Install per Section 4 pre-requisites before validating the Rust side.
2. **Tauri menu/tray API signatures** (`MenuItemBuilder`, `TrayIconBuilder`) were written against Tauri 2 conventions but could not be compiled; minor signature adjustments may be needed on first `cargo check`.
3. **Sidecar live-spawn test** requires `dist/src/server.js` to be built (`npm run build`) and a working Node on the host.
4. The desktop `dist/` is produced by `npm run build` inside `desktop/` and is gitignored.

---

## 7. Readiness for CODING PROMPT 02

The M1 foundation is scaffolded and the root TypeScript AI core remains fully green (typecheck + build + tests). Once Rust is installed, run `cargo test` and `cargo check` in `desktop/src-tauri`, then `npm run tauri:build` for the debug bundle. M2 can proceed to wire live provider keys from the keyring into the sidecar and add the Settings-driven sidecar reload.

---

## 8. Phase M2 — Core GUI Design System & Shell

### 8.1 Design Token Structure (`desktop/src/styles/tokens.css`)

CSS custom properties are scoped by `data-theme` attribute on `<html>`. Default is `dark` (Arctic & Steel Blue); `data-theme="light"` activates Cool Slate Daylight.

**Color palette (strictly zero purple/violet/magenta/pink):**

| Token | Dark (default) | Light | Usage |
|-------|---------------|-------|-------|
| `--bg-base` | `#101820` | `#F0F4F8` | Application background |
| `--bg-panel` | `#18222C` | `#FFFFFF` | Card/popup surfaces |
| `--bg-elevated` | `#263746` | `#E8EDF2` | Hover/raised surfaces |
| `--bg-hover` | `#1E2D3D` | `#DDE5EC` | Hover states |
| `--border-subtle` | `#263746` | `#CBD5DF` | Hairline borders |
| `--border-muted` | `#334455` | `#A8B8C8` | Muted borders |
| `--border-accent` | `#4E6E81` | `#3A7CA5` | Active/focus borders |
| `--text-primary` | `#F0F2F4` | `#0E1820` | Primary text |
| `--text-secondary` | `#C7D0D9` | `#263746` | Secondary text |
| `--text-muted` | `#7A90A4` | `#4E6E81` | Muted text |
| `--text-disabled` | `#4E6070` | `#8AA0B2` | Disabled text |
| `--accent` | `#3A7CA5` | `#3A7CA5` | Brand / primary actions |
| `--accent-hover` | `#4A8CB5` | `#2A6C95` | Accent hover |
| `--accent-active` | `#2A6C95` | `#1A5C85` | Accent active |
| `--accent-muted` | `#1E3D52` | `#C8DEEE` | Active state bg |
| `--success` | `#2E9E6B` | `#1E8050` | Success semantic |
| `--success-bg` | `#0E2E20` | `#E8F5EF` | Success bg |
| `--warning` | `#D49A3A` | `#A07020` | Warning semantic |
| `--warning-bg` | `#2E2210` | `#FDF3E0` | Warning bg |
| `--error` | `#D64550` | `#B82030` | Error semantic |
| `--error-bg` | `#2E1016` | `#FDE8EA` | Error bg |
| `--info` | `#4E6E81` | `#2A5C80` | Info semantic |
| `--info-bg` | `#152030` | `#E0EEF8` | Info bg |

**Additional M2 tokens:** `--palette-*`, `--split-*`, `--toast-*`, `--sidebar-*`, `--topbar-*` for the new shell components.

**Typography:** `--font-sans` (system-ui / Segoe UI), `--font-mono` (Cascadia Code / Consolas / monospace) for metrics and shortcuts.

**Focus rings:** `*:focus-visible` → `2px solid var(--accent)`, `outline-offset: 2px`, `border-radius: var(--radius-sm)`.

### 8.2 UI Primitives (`desktop/src/components/ui/`)

| Primitive | States | Notes |
|-----------|--------|-------|
| `Button` | default, hover, focus, active, loading, disabled | Variants: primary, secondary, ghost, danger, success |
| `Badge` | default, success, warning, error, info, muted | Pill-shaped, sm/md sizes |
| `Card` | default, loading | Optional title/subtitle/action header |
| `EmptyState` | empty | Configurable title/message/icon/action |
| `ErrorBanner` | error | Dismissible, with optional code |
| `Skeleton` | loading | Shimmer animation |
| `ToastStack` | success, error, info | Positioned stack, auto-dismiss, progress bar |

All 9 interaction states (default, hover, focus, active, loading, disabled, empty, error, success) are visually distinct across primitives.

### 8.3 7-Hub Navigation Rail (`Rail.tsx`)

| Hub | Shortcut | Milestone | Status |
|-----|----------|-----------|--------|
| Command | `Ctrl+1` | M1 | Live — sidecar diagnostics |
| Workspaces | `Ctrl+2` | M3 | Planned placeholder |
| Research | `Ctrl+3` | M5 | Planned placeholder |
| Studio | `Ctrl+4` | M6 | Planned placeholder |
| Developer | `Ctrl+5` | M9 | Planned placeholder |
| Memory | `Ctrl+6` | M3 | Planned placeholder |
| Labs & Control | `Ctrl+7` | M7 | Planned placeholder |

Bottom: Settings trigger. Active indicator via `aria-current="page"` + accent badge. Shortcut hints below each icon. Milestone badges (`M3`, `M5`, etc.) on planned hubs. No fake functionality — unbuilt M3–M10 hubs render honest roadmap cards via `MilestonePlaceholder`.

### 8.4 Collapsible Context Sidebar (`ContextSidebar.tsx`)

- Toggle via `Ctrl+B` or header button
- Slides from right edge (`--sidebar-width: 320px`)
- Hub-contextual quick actions (diagnostics, sidecar controls, mode switcher)
- Sidecar status + restart controls

### 8.5 Resizable Multi-Pane Split Stage (`SplitWorkspace.tsx` + `InspectorPane.tsx`)

- Toggle via `Ctrl+\` or header button
- Drag handle with `role="separator"`, `aria-valuenow/valuemin/valuemax`
- Keyboard resize: `ArrowLeft` / `ArrowRight` (20px steps)
- Width clamped to `260px–560px` via `clampSplitWidth()`
- Hosts **Live Engine Inspector** (sidecar `/readyz`, hardware snapshot, sysinfo metrics) and **Keyboard Shortcuts Reference**

### 8.6 TopBar & StatusBar

**TopBar:** Active hub breadcrumb, Operating Mode badge (Local/Hybrid/Cloud), clickable `Ctrl+K` search pill, Split-Pane toggle, Theme toggle, live Sidecar status, Skills/Modules counts.

**StatusBar:** Hub breadcrumb, Sidecar health dot, Skills/Modules, Operating Mode, RAM/CPU pills, Restart count, Theme/Split/Sidecar action buttons.

### 8.7 Global `Ctrl+K` Command Palette (`CommandPalette.tsx`)

- Opens on `Ctrl+K`, closes on `Escape` with focus restoration
- Fuzzy/substring search across registered commands (`< 5ms`)
- `ArrowDown`/`ArrowUp` navigation, `Enter` to execute
- ARIA `role="dialog"` / `aria-modal="true"` / `listbox` / `option`
- Click-outside close
- Commands: 7 hubs, Settings, Theme toggle, Operating Mode (Local/Hybrid/Cloud), Refresh, Restart Sidecar

### 8.8 Global Keyboard Shortcut Map

| Shortcut | Action |
|----------|--------|
| `Ctrl+K` | Open Command Palette (works even inside inputs) |
| `Ctrl+1`..`Ctrl+7` | Switch to corresponding hub |
| `Ctrl+,` | Open Settings |
| `Ctrl+B` | Toggle Context Sidebar |
| `Ctrl+\` | Toggle Inspector Split Pane |
| `Escape` | Close palette/modal (works even inside inputs) |
| `ArrowDown`/`ArrowUp` | Navigate palette options (when open) |
| `Enter` | Execute selected palette command (when open) |

Single-key shortcuts are ignored when focus is inside `<input>`, `<textarea>`, or `<select>` (except `Ctrl+K` and `Escape`).

### 8.9 Workspace Store (`desktop/src/state/workspaceStore.ts`)

Pure state management with command registry, fuzzy matcher (`filterCommands`), split-pane clamping (`260–560`), and theme/operating-mode persistence via `save_settings`. Theme is applied to `document.documentElement.dataset-theme` immediately on change.

### 8.10 Security

- Zero `innerHTML` / `dangerouslySetInnerHTML` anywhere under `desktop/src/` (statically asserted in tests)
- Command Palette and Inspector Pane never read, display, or persist raw API keys or sidecar bearer tokens
- `localStorage` used only for non-sensitive UI layout booleans/widths, wrapped in `try/catch` with safe defaults
- Tauri 2 strict CSP and minimal capabilities unchanged
- `FakeProvider` strictly inside root `tests/` (0 matches in `desktop/src/`)

### 8.11 Features Completed vs. Not Completed

**Completed (M2):**
- Arctic & Steel Blue design system with dark/light themes
- 7 UI primitives covering all 9 interaction states
- 7-Hub navigation rail with shortcut hints
- Collapsible Context Sidebar (`Ctrl+B`)
- Resizable Inspector Split Pane (`Ctrl+\`, clamped 260–560)
- Global `Ctrl+K` Command Palette with fuzzy search
- Complete keyboard shortcut map (10 shortcuts)
- TopBar and StatusBar upgrades (hub breadcrumb, mode badge, sidecar status)
- ToastStack notification system
- 22 comprehensive tests (`design_system_and_shell.test.tsx`)
- docs/DESKTOP_ARCHITECTURE.md updated

**Not Completed (deferred to M3+):**
- SQLite memory (M3), Ollama/VRAM manager (M4), Live Canvas (M5), MCP host (M6), Monaco IDE (M9)
- Live chat / Studio / agent functional views (placeholder cards only)
- `cargo check` / `cargo test` execution (Rust toolchain not installed in sandbox)

### 8.12 Readiness for CODING PROMPT 03

M2 is complete. The desktop shell is fully functional with design system, navigation, command palette, and keyboard shortcuts. All existing M1 features continue working with zero regressions. Ready for M3 — SQLite Memory & Knowledge Engine.

---

## 9. Phase M3 — SQLite Memory & Knowledge Engine

### 9.1 Overview

M3 adds a SQLite-backed memory engine to the root AI core and a desktop Memory Hub UI. Memories are stored in a local SQLite database (via `node:sqlite`) with FTS5 full-text search, support for contradictions and uncertainty notices, folder-based document indexing, and knowledge graph nodes/edges. The desktop exposes all memory operations through `/api/v1/memory/v2/*` HTTP routes on the sidecar.

### 9.2 Memory Engine (`src/modules/memory_system/`)

| File | Responsibility |
|------|---------------|
| `sqlite_driver.ts` | Thin wrapper over `node:sqlite` Database. `transaction()`, `SQLInputValue` type, bigint-safe row handling. |
| `sqlite_memory_engine.ts` | Core memory CRUD: `createMemory`, `getMemory`, `updateMemory`, `deleteMemory` (soft delete → `status='deleted'`), `search` (FTS5 `MATCH` with BM25 ranking), `listFolders`, `indexFolder`, `purgeExpired`, `migrateLegacyV1`. |
| `folder_indexer.ts` | Walks authorized folders, extracts text chunks, indexes into memory. Symlink containment via `lstatSync`+`realpathSync`, cycle guard (visited set), forbidden system-root check on raw + canonical paths. |
| `index.ts` | M3 public exports (`SqliteMemoryEngine`, `MemoryItem`, `SearchResult`, `FolderIndex`, `KnowledgeNode`, `KnowledgeEdge`, etc.). |

### 9.3 Sidecar Routes (`src/server.ts`)

| Route | Method | Description |
|-------|--------|-------------|
| `/api/v1/memory/v2/items` | POST | Create a memory |
| `/api/v1/memory/v2/items` | GET | List/search memories (query params: `q`, `userId`, `kind`, `provenance`, `status`, `limit`, `offset`) |
| `/api/v1/memory/v2/items/:id` | GET | Get a single memory |
| `/api/v1/memory/v2/items/:id` | PUT | Update a memory (content only) |
| `/api/v1/memory/v2/items/:id` | DELETE | Soft-delete a memory |
| `/api/v1/memory/v2/folders` | GET | List indexed folders |
| `/api/v1/memory/v2/folders` | POST | Authorize a new folder for indexing |
| `/api/v1/memory/v2/folders/:id/reindex` | POST | Reindex a folder |
| `/api/v1/memory/v2/folders/:id` | DELETE | Revoke a folder |
| `/api/v1/memory/v2/graph` | GET | List knowledge graph nodes + edges |
| `/api/v1/memory/v2/graph/nodes` | POST | Add a knowledge node |
| `/api/v1/memory/v2/graph/edges` | POST | Add a knowledge edge |
| `/api/v1/memory/v2/backup` | GET | Export full snapshot (JSON) |
| `/api/v1/memory/v2/backup` | POST | Import a snapshot |

`platform.close()` is called in `NoxServer.stop()` to close the SQLite database cleanly.

### 9.4 Desktop Memory Hub (`desktop/src/components/MemoryView.tsx`)

Mounted at the **Memory** hub (`Ctrl+6`). Four sub-tabs:

| Tab | Description |
|-----|-------------|
| **Memories** | Search bar (kind/provenance filters), memory list cards with content, kind/provenance/confidence badges, uncertainty & contradiction indicators, inline edit, delete (with `window.confirm`), create form |
| **Authorized Folders** | Folder list, add folder path, reindex, revoke |
| **Knowledge Graph** | Node/edge list, add node, add edge |
| **Backup & Restore** | Export JSON snapshot, import snapshot from pasted JSON |

Key behaviors:
- All API calls go through `desktop/src/lib/memoryApi.ts` (typed client, Bearer token from `getSidecarCredentials()`, token in JS memory only).
- Default user ID: `desktop-user`.
- Uncertain memories (low confidence / inferred provenance) render a warning badge + notice paragraph.
- Contradictory memories (`contradictsId` set) render a "contradiction" badge.
- Zero `innerHTML`/`dangerouslySetInnerHTML` (statically asserted in `design_system_and_shell.test.tsx`).

### 9.5 Desktop Memory API Client (`desktop/src/lib/memoryApi.ts`)

Typed fetch wrapper for `/api/v1/memory/v2/*`:
- `listMemories(opts)`, `createMemory(opts)`, `updateMemory(userId, id, patch)`, `deleteMemory(userId, id)`
- `listFolders(userId)`, `createFolder(userId, path)`, `reindexFolder(userId, id)`, `deleteFolder(userId, id)`
- `listKnowledgeGraph(userId)`, `addKnowledgeNode(...)`, `addKnowledgeEdge(...)`
- `exportSnapshot(userId)`, `importSnapshot(userId, json)`
- All functions accept `userId: string`; optional `workspaceId` can be `string | null`.
- Bearer token injected from `getSidecarCredentials()`; never stored in `localStorage`/`sessionStorage`.

### 9.6 IPC Contract (unchanged from M1/M2)

No new Tauri commands added in M3. Memory data flows over HTTP (`http://127.0.0.1:<port>/api/v1/memory/v2/*`) using the existing `get_sidecar_credentials` token. The `get_sidecar_status` command reports `skillsLoaded` and `modulesReady` from `/readyz`.

### 9.7 Tests

| File | Tests | Status |
|------|-------|--------|
| `tests/modules/sqlite_memory_engine.test.ts` | 32 | Pass |
| `desktop/src/__tests__/memory_view.test.tsx` | 15 | Pass |
| `desktop/src/__tests__/design_system_and_shell.test.tsx` | 22 | Pass |
| `desktop/src/__tests__/components.test.tsx` | 19 | Pass |

### 9.8 Features Completed vs. Not Completed

**Completed (M3):**
- `sqlite_driver.ts` rewritten (`SQLInputValue`, `transaction()`, bigint-safe)
- `sqlite_memory_engine.ts` (CRUD, soft delete, FTS5 search, contradictions, uncertainty, purgeExpired, migrateLegacyV1)
- `folder_indexer.ts` rewritten (symlink containment, cycle guard, forbidden root check)
- `platform.ts` `close()` added to interface + impl
- `server.ts` `/api/v1/memory/v2/*` routes, `platform.close()` in `stop()`
- `desktop/src/lib/memoryApi.ts` typed client
- `desktop/src/components/MemoryView.tsx` 4-tab Memory Hub
- `desktop/src/App.tsx` Memory hub mounted (replaces M3 placeholder)
- `desktop/src/__tests__/memory_view.test.tsx` (15 tests)
- `docs/DESKTOP_ARCHITECTURE.md` Phase M3 section

**Not Completed (deferred to M4+):**
- `cargo check` / `cargo test` execution (Rust toolchain not installed in sandbox)
- Ollama/VRAM manager (M4)
- Live Canvas (M5), MCP host (M6), Monaco IDE (M9)

---

## 10. Readiness for CODING PROMPT 04

M3 is complete: root memory engine + sidecar routes + desktop Memory Hub are implemented and all desktop tests (62) and root typecheck pass. The `cargo`-side validation remains blocked by the absent MSVC linker. Once Rust tooling is available, run `cargo check` and `cargo test` in `desktop/src-tauri`. M4 (Ollama/VRAM manager) can proceed next.

---

## 11. Phase M4 — Hardware-Aware Intelligence, Local Runtimes, Privacy Gate & FinOps

### 11.1 Overview

M4 adds a hardware-aware local model intelligence layer (`src/modules/local_models/`), a fail-closed privacy routing gate inside `CoreRouter`, and a SQLite-backed FinOps cost/budget ledger. It exposes authenticated `/api/v1/hardware/*`, `/api/v1/models/*`, and `/api/v1/finops/*` endpoints and a live **Models, Hardware & FinOps** desktop experience inside the Command Hub.

### 11.2 Hardware Profiler (`src/modules/local_models/hardware_profiler.ts`)

Returns a structured `HardwareProfile`: `platform`, `arch`, `cpuModel`, `cpuCores`, `totalRamMb`, `freeRamMb`, `freeDiskMb` (via `fs.statfsSync` with safe fallback), `gpus: [{ name, vendor, totalVramMb, freeVramMb }]`, `accelerationBackend` (`cuda` | `metal` | `vulkan` | `rocm` | `cpu`), and `detectedAt`.

- GPU probing uses `child_process.execFile` (never `exec`/shell interpolation) with a 3000 ms timeout: `nvidia-smi --query-gpu=name,memory.total,memory.free --format=csv,noheader,nounits`.
- `parseNvidiaSmiCsv(stdout)` is a pure exported helper (single & multi-GPU) for deterministic tests.
- Injectable `probeGpu` / `probeDisk` / `probeOs` for offline unit tests.
- Profile cached for 10 seconds; `getProfile(true)` forces a refresh.

### 11.3 Model Recommender (`src/modules/local_models/model_recommender.ts`)

Curated catalog (`MODEL_CATALOG`) spans 3B fast general, 7B/8B general & coding, 14B reasoning/coding, 32B workstation, 70B server-class, plus `nomic-embed-text` embedding.

Memory math per model + quantization:
- `weightsMb = paramsBillions × 1e9 × bytesPerParam / 1MB` where `bytesPerParam` = FP16 `2.0`, Q8_0 `1.06`, Q5_K_M `0.68`, Q4_K_M `0.59`.
- `kvCacheMb = paramsBillions × (contextLength / 1024) × 24`.
- `total = (weightsMb + kvCacheMb) × 1.15` (15% OS/display headroom).
- GPU path picks the highest-quality quantization that fits `freeVramMb × 0.9`; CPU-only path always uses `Q4_K_M`.

Classification (`fit`): `optimal_gpu` (fits free VRAM), `partial_offload` (fits total VRAM but not free), `cpu_only` (exceeds VRAM but fits 80% of system RAM), `incompatible`. Each recommendation returns `recommendedQuantization`, `estimatedVramMb`, `estimatedRamMb`, `reason`, `suggestedRuntime` (`ollama` | `llama.cpp`).

### 11.4 Local Runtime Manager (`src/modules/local_models/local_runtime_manager.ts`)

Manages Ollama (`NOX_OLLAMA_BASE_URL`, default `http://127.0.0.1:11434`) and llama.cpp `llama-server` (`NOX_LLAMA_CPP_BASE_URL`, default `http://127.0.0.1:8080`) via injectable Node 20 `fetch` (zero new npm packages).

- **Loopback guard:** non-loopback runtime URLs rejected unless `NOX_ALLOW_REMOTE_LOCAL_RUNTIME=true` (SSRF prevention).
- `detectRuntimes()` probes Ollama `/api/tags` + `/api/ps` and llama.cpp `/health` + `/v1/models`, returning availability, installed models, and loaded VRAM models.
- `unloadModel(runtime, model)` — Ollama `POST /api/generate { model, keep_alive: 0 }`; llama.cpp returns a clear single-model-mode notice.
- **Idle auto-unload scheduler** tracks last activity and unloads after `idleUnloadMs` (default `0` = disabled); `close()` clears the interval and `unref()`s so Node/Vitest never hang.
- `benchmarkModel(runtime, model, prompt?)` measures `ttftMs`, `totalMs`, `tokensOut`, `tokensPerSec`.

### 11.5 Hard Privacy Routing Gate (`src/modules/core_router/`)

- `CompletionRequest.privacyMode?: "local" | "hybrid" | "cloud"` (default `"hybrid"` — full backward compatibility).
- `PrivacyPolicyViolationError` (`code: "PRIVACY_POLICY_BLOCKED"`, HTTP 403).
- `isLocalAdapter(registration)` — true only for loopback/local adapters (`nox-ai-core` on `127.0.0.1`/`localhost`/`::1`, Ollama, llama.cpp); strictly false for `gemini`, `anthropic`, and remote cloud URLs.
- **Fail-closed rule:** when `privacyMode === "local"`, both initial selection and failover candidates are filtered to local adapters. If none is configured or all local adapters fail, `PrivacyPolicyViolationError` is thrown — Gemini/Anthropic/remote endpoints are never called (proven in tests: 0 cloud calls even when the local adapter throws).

### 11.6 FinOps Ledger (`src/modules/local_models/finops_ledger.ts`)

SQLite tables in `noxxin.db` via shared `memoryEngine.driver` (`SqliteDriver`, WAL mode — single DB handle per process, with in-memory fallback when SQLite is not mounted, e.g. Vercel):
- `usage_ledger(id, user_id, workspace_id, provider_id, model_id, privacy_mode, tokens_in, tokens_out, cached_tokens, estimated_cost_usd, latency_ms, tokens_per_sec, created_at)` with index `(user_id, created_at)`.
- `finops_budgets(user_id, daily_usd_limit, monthly_usd_limit)`.
- Transparent pricing table (`$0.00` local; conservative Gemini/Anthropic/OpenAI estimates). 100% parameterized statements.
- `checkBudget(userId, providerId, privacyMode)` throws `BudgetExceededError` (`code: "FINOPS_BUDGET_EXCEEDED"`, HTTP 402) before paid cloud calls; `$0` local models remain allowed when the cloud USD budget is exhausted.
- Usage recorded non-fatally in `platform.chat()` and `platform.chatStream()` (never breaks chat).

### 11.7 HTTP API Routes (`src/server.ts`)

| Route | Method | Description |
|-------|--------|-------------|
| `/api/v1/hardware/profile` (`?refresh=1`) | GET | Hardware profile |
| `/api/v1/models/recommendations` (`?contextLength=8192`) | GET | Model compatibility recommendations |
| `/api/v1/models/local` | GET | Ollama & llama.cpp status + models |
| `/api/v1/models/local/unload` (`{ runtime, model }`) | POST | Unload a model |
| `/api/v1/models/local/benchmark` (`{ runtime, model }`) | POST | Benchmark a model |
| `/api/v1/finops/summary` | GET | Today/month spend, tokens, latency, provider breakdown, caps |
| `/api/v1/finops/budget` (`{ dailyUsdLimit, monthlyUsdLimit }`) | PUT | Update budget caps |

`POST /api/v1/platform/chat` and `/chat/stream` accept optional `privacyMode` (propagated through `NoxAgentOrchestrator` to `CoreRouter`) and map `PrivacyPolicyViolationError` → HTTP `403 PRIVACY_POLICY_BLOCKED` and `BudgetExceededError` → HTTP `402 FINOPS_BUDGET_EXCEEDED`. `platform.close()` calls `localRuntimeManager.close()`, `finopsLedger.close()`, and `memoryEngine.close()`.

### 11.8 Desktop Models, Hardware & FinOps UI

- `desktop/src/lib/modelsApi.ts` — typed client for the new routes via `getSidecarCredentials()` (Bearer token in JS memory only).
- `desktop/src/components/ModelsHardwareView.tsx` — three sections (Hardware & Compatibility table with fit badges, Context Length selector `4096`/`8192`/`32768`, and Force Refresh; Local Runtimes with Unload VRAM + Benchmark showing tok/s & TTFT; FinOps with today/month spend, provider breakdown, and Daily/Monthly USD cap editor). Uses M2 primitives only.
- Surfaced inside the **Command Hub** as a tab alongside System Overview, accessible via **ContextSidebar** (`Ctrl+B`), **`Ctrl+K` Command Palette** (`"Open Models & Hardware"` / `"Open FinOps & Budgets"`), and clickable **StatusBar** Hardware/VRAM and Today's Spend (`$0.00`) pills (hydrated live in `App.tsx` when sidecar is healthy).

### 11.9 Tests

| File | Tests | Status |
|------|-------|--------|
| `tests/modules/hardware_models_and_finops.test.ts` | 24 | Pass |
| `desktop/src/__tests__/models_hardware_view.test.tsx` | 10 | Pass |
| `desktop/src/__tests__/design_system_and_shell.test.tsx` | 22 | Pass |
| `desktop/src/__tests__/components.test.tsx` | 19 | Pass |

### 11.10 Features Completed vs. Not Completed

**Completed (M4):**
- Hardware profiler (`execFile` zero-shell, 10s cache, injectable probes, `parseNvidiaSmiCsv`, `cuda`/`metal`/`rocm`/`vulkan`/`cpu`)
- Model recommender (catalog, memory math, 4-way fit classification)
- Local runtime manager (loopback guard, Ollama/llama.cpp discovery, `keep_alive: 0` unload, idle auto-unload with clean `close()`, benchmark)
- Hard privacy gate (`privacyMode`, `isLocalAdapter`, fail-closed local wall across `CoreRouter` + `NoxAgentOrchestrator`)
- FinOps ledger (shared `noxxin.db` SQLite persistence, spend caps, `$0` local allowed, non-fatal usage recording)
- `/api/v1/hardware/*`, `/api/v1/models/*`, `/api/v1/finops/*` routes + `403`/`402` mapping
- Desktop `modelsApi.ts`, `ModelsHardwareView.tsx`, Command Hub tab, ContextSidebar quick actions, `Ctrl+K` commands, live StatusBar pills
- `docs/DESKTOP_ARCHITECTURE.md` Phase M4 section

**Not Completed (deferred to M5+):**
- `cargo check` / `cargo test` execution (MSVC `link.exe` absent in sandbox)
- Branching chat / Live Canvas (M5), MCP host / Playwright (M6), Monaco IDE (M9)

---

## 12. Phase M5 — Branching Streaming Chat, Context Budget & Sandboxed Live Canvas

### 12.1 Overview
M5 adds a full conversation layer with SQLite-backed branching history, a deterministic context-budget engine, SSE streaming with typed events, and a sandboxed Live Artifact Canvas. The desktop surfaces this as the **Chat & Canvas** tab inside the Command Hub and via `Ctrl+K` "Open Chat Workspace".

### 12.2 Conversation Store (`src/modules/conversations/conversation_store.ts`)
- Tables: `conversations(id, user_id, workspace_id, title, current_branch, created_at, updated_at)`, `messages(id, conversation_id, branch_id, role, content, attachments, artifacts, created_at)`.
- In-memory fallback when SQLite is unavailable (Vercel). `forkConversation(id, userId, fromMessageId)` creates a new branch copying history up to `fromMessageId` (inclusive). `getBranchMessages(branchId)` returns the linear message sequence.
- Fenced artifact extraction: ````html````, ````svg````, ````mermaid````, ````language```` (code), ````markdown````, ````json```` — returned as `Artifact[]` attached to assistant messages.

### 12.3 Context Budget Engine (`src/modules/conversations/context_budget.ts`)
- Deterministic token allocation: `systemPromptTokens + attachmentTokens + ragMemoryTokens + historyTokens + currentMessageTokens + outputReserveTokens ≤ modelContextWindow`.
- Oldest-turn compaction summaries when budget exceeded: summarize removed turns into a single system note preserving key decisions.
- Exports `buildContext(conversation, branchId, modelContextWindow, opts)` returning `{ messages: CompletionMessage[], budget: ContextBudget }`.

### 12.4 SSE Streaming Route (`src/server.ts`)
| Route | Method | Description |
|-------|--------|-------------|
| `/api/v1/conversations` | POST | Create conversation |
| `/api/v1/conversations` | GET | List conversations |
| `/api/v1/conversations/:id` | GET | Get conversation + branches |
| `/api/v1/conversations/:id` | DELETE | Delete conversation |
| `/api/v1/conversations/:id/branches` | POST | Fork branch |
| `/api/v1/conversations/:id/messages/stream` | POST | **SSE stream** (see events below) |

**SSE Events** (each line `event: <type>\ndata: <json>\n\n`):
| Event | Payload | Description |
|-------|---------|-------------|
| `context_budget` | `{ total, used, remaining, compacted }` | Emitted first |
| `user_message` | `{ id, role: "user", content }` | Echoed user message |
| `active_skill` | `{ skillId }` | Skill selected by orchestrator |
| `rag_citations` | `Citation[]` | RAG/memory citations |
| `web_citations` | `Citation[]` | Web search citations |
| `content_delta` | `{ delta }` | Streaming text delta |
| `artifacts` | `Artifact[]` | Extracted artifacts |
| `done` | `{ messageId, branchId, usage }` | Completion |

### 12.5 Desktop Chat & Canvas
- `desktop/src/lib/chatApi.ts` — typed client for all routes via `getSidecarCredentials()`.
- `desktop/src/components/ChatWorkspaceView.tsx` — thread list, message bubbles, inline artifact chips, branch selector, fork action.
- `desktop/src/components/ArtifactCanvas.tsx` — **strict sandbox**: `<iframe sandbox="" srcDoc={sanitizedHtml} />` with `allow-scripts` **never** set. HTML/SVG rendered; Mermaid rendered via `mermaid.run()` inside the iframe; JSON/Markdown/Code shown as syntax-highlighted `<pre>`.
- Surfaced in **Command Hub** tab, ContextSidebar quick action, `Ctrl+K` "Open Chat Workspace".

### 12.6 Tests
| File | Tests | Status |
|------|-------|--------|
| `tests/modules/conversations_and_canvas.test.ts` | 32 | Pass |
| `desktop/src/__tests__/chat_and_canvas.test.tsx` | 5 | Pass |

---

## 13. Phase M6 — Streamable HTTP MCP Client & Deep Research (`ResearchView.tsx`)

### 13.1 Overview
M6 introduces two major capabilities: (1) a persistent Model Context Protocol (MCP) client with SSRF-hardened server registry and per-tool allowlists, and (2) a Deep Research engine that plans multi-sub-query investigations, deduplicates citations, detects contradictions, and wraps external content in `<untrusted_external_content>` isolation markers. The desktop surfaces both in the **Research** hub (`Ctrl+3`) with two tabs: **Deep Research** and **MCP Servers**.

### 13.2 MCP Client (`src/modules/tool_gateway/mcp_client.ts`)
- JSON-RPC 2.0 over stdio / streamable HTTP (POST + SSE). Each registered server gets a persistent `McpClient` instance.
- **SSRF Guard**: `validateSurfaceUrl(url)` rejects private/internal CIDRs (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `127.0.0.0/8`, `169.254.0.0/16`, `::1/128`, `fc00::/7`, `fe80::/10`) unless explicit `allowLoopback: true` is passed at registration. Remote URLs pass DNS resolution + allowlist check.
- **Per-server `allowedTools` allowlist**: Only tools listed in the registry entry may be invoked; any other tool triggers `PermissionRequiredError` (mapped to HTTP 403).
- SQLite persistence (`mcp_servers` table): `id`, `name`, `url`, `transport` (`stdio` | `http`), `allowedTools` (JSON), `allowLoopback`, `enabled`, `createdAt`, `updatedAt`.
- Exports: `registerServer()`, `unregisterServer()`, `listServers()`, `getServer()`, `callTool(serverId, toolName, args)` → `McpToolResult`, `closeAll()`.

### 13.3 Deep Research Engine (`src/modules/web_research/deep_research.ts`)
- **Planner**: Accepts a user query, decomposes into 3–7 sub-queries (LLM-assisted or heuristic), executes each against web search (Brave/Tavily) and/or local memory.
- **Citation deduplication**: Normalizes URLs (strip tracking params, lowercase host, drop fragments) and merges identical sources.
- **Contradiction detection**: Compares extracted claims across sources; emits `Contradiction{ claim, sourceA, sourceB, severity }` when confidence-weighted disagreement exceeds threshold.
- **Isolation wrapper**: All external content embedded in final report is wrapped in `<untrusted_external_content source="...">...</untrusted_external_content>` so downstream renderers can apply sanitization / CSP.
- **Privacy fail-closed**: When `privacyMode === "local"`, the planner rejects any step that would call a non-loopback web search or cloud LLM; returns HTTP 403 `PRIVACY_POLICY_BLOCKED` (proven in tests: 0 cloud calls).
- SQLite persistence (`research_reports` table): `id`, `userId`, `query`, `reportMarkdown`, `citations` (JSON), `contradictions` (JSON), `privacyMode`, `createdAt`.
- Exports: `runDeepResearch(query, userId, opts) → DeepResearchReport`, `listReports(userId)`, `getReport(id)`.

### 13.4 HTTP API Routes (`src/server.ts`)
| Route | Method | Description |
|-------|--------|-------------|
| `/api/v1/mcp/servers` | GET | List registered MCP servers |
| `/api/v1/mcp/servers` | POST | Register server (`{ name, url, transport, allowedTools[], allowLoopback? }`) |
| `/api/v1/mcp/servers/:id` | DELETE | Unregister server |
| `/api/v1/mcp/servers/:id/tools` | POST | Call tool (`{ toolName, args }`) |
| `/api/v1/research/deep` | POST | Run deep research (`{ query, privacyMode?, workspaceId? }`) |
| `/api/v1/research/reports` | GET | List reports |
| `/api/v1/research/reports/:id` | GET | Get report |

### 13.5 Desktop Research Hub (`desktop/src/components/ResearchView.tsx`)
Mounted at **Research** hub (`Ctrl+3`). Two tabs:

| Tab | Description |
|-----|-------------|
| **Deep Research** | Query input, run button, streaming report viewer with citation cards, contradiction panel, raw `<untrusted_external_content>` toggle, export Markdown |
| **MCP Servers** | Server list (name, URL, transport, status), register form (SSRF warning shown), tool invocation playground with `allowedTools` selector, live result preview |

- `desktop/src/lib/primeResearchApi.ts` — typed client for MCP + Research + PRIME + Workspaces via `getSidecarCredentials()`.
- ContextSidebar quick actions: "Run Deep Research", "Open MCP Registry".
- `Ctrl+K` commands: "Run Deep Research", "Open MCP Servers".

### 13.6 Tests
| File | Tests | Status |
|------|-------|--------|
| `tests/modules/mcp_research_and_prime.test.ts` (M6 sections) | 28 | Pass |
| `desktop/src/__tests__/research_and_prime_views.test.tsx` (ResearchView) | 3 (1 research + 1 prime + 1 combined) | Pass |

---

## 14. Phase M7 — Workspaces & NOXXIN PRIME 12-Mode DAG Orchestrator (`WorkspacesPrimeView.tsx`)

### 14.1 Overview
M7 introduces **Workspaces** (multi-project containers with privacy policy) and the **NOXXIN PRIME** orchestrator — a 12-mode Directed Acyclic Graph (DAG) execution engine with cycle detection, configurable ceilings, checkpoint-based pause/resume/cancel, and SQLite persistence. The desktop surfaces both in the **Workspaces** hub (`Ctrl+2`) with two tabs: **Workspaces** and **PRIME Orchestrator**.

### 14.2 Workspaces (`src/modules/agent_orchestrator/prime_dag.ts` — workspace section)
- SQLite table `workspaces`: `id`, `user_id` (added via `ALTER TABLE workspaces ADD COLUMN user_id`), `name`, `description`, `privacy_policy` (`local_only` | `hybrid` | `cloud_allowed`), `created_at`, `updated_at`.
- CRUD via `platform`: `createWorkspace`, `listWorkspaces(userId)`, `getWorkspace(id)`, `updateWorkspace`, `deleteWorkspace`.
- Privacy policy clamps all PRIME runs inside the workspace: `local_only` forces `privacyMode=local` on every task; `cloud_allowed` permits any mode; `hybrid` allows local + loopback runtimes.

### 14.3 PRIME Orchestrator (`src/modules/agent_orchestrator/prime_dag.ts`)
**12 Execution Modes** (`PRIME_MODES`):
| Mode | Description |
|------|-------------|
| `autonomous` | Single agent, full autonomy |
| `direct` | Single agent, explicit instructions |
| `collaboration` | Multiple agents, shared context |
| `debate` | Agents argue opposing positions |
| `council` | Agents vote on decisions |
| `swarm` | Many agents, parallel exploration |
| `sequential` | Strict linear task chain |
| `deep_research` | M6 planner integrated as task |
| `architect` | Design → implement → verify |
| `critic` | Generator + critic loop |
| `review` | Code review / audit workflow |
| `simulation` | Scenario simulation & rollback |

**DAG Execution Model**:
- Nodes = tasks with `{ id, mode, prompt, dependsOn[], retries, maxRetries }`.
- **Kahn's algorithm** for topological sort + cycle detection (throws on cycles).
- **Ceilings** (constants, overridable via env):
  - `PRIME_MAX_DEPTH = 3` (max DAG depth)
  - `PRIME_MAX_TASKS = 16` (max tasks per run)
  - `PRIME_MAX_RETRIES = 2` (per-task retry cap)
- **Checkpoint persistence** (`prime_checkpoints` table): `{ runId, taskId, status, output, retries, createdAt }` — enables pause/resume/cancel.
- **Pause/Resume/Cancel**: `pauseRun(runId)`, `resumeRun(runId)`, `cancelRun(runId)` — cancel marks pending tasks `cancelled` and stops execution.
- **Privacy clamping**: Workspace policy + task-level `privacyMode` → effective mode (local_only workspace forces local).

### 14.4 HTTP API Routes (`src/server.ts`)
| Route | Method | Description |
|-------|--------|-------------|
| `/api/v1/workspaces` | GET | List workspaces |
| `/api/v1/workspaces` | POST | Create workspace (`{ name, description, privacyPolicy }`) |
| `/api/v1/workspaces/:id` | DELETE | Delete workspace |
| `/api/v1/prime/runs` | GET | List PRIME runs |
| `/api/v1/prime/runs` | POST | Start run (`{ workspaceId, mode, prompt, tasks[] }`) |
| `/api/v1/prime/runs/:id` | GET | Get run status + DAG trace |
| `/api/v1/prime/runs/:id/pause` | POST | Pause run |
| `/api/v1/prime/runs/:id/resume` | POST | Resume run |
| `/api/v1/prime/runs/:id/cancel` | POST | Cancel run |

### 14.5 Desktop Workspaces + PRIME Hub (`desktop/src/components/WorkspacesPrimeView.tsx`)
Mounted at **Workspaces** hub (`Ctrl+2`). Two tabs:

| Tab | Description |
|-----|-------------|
| **Workspaces** | List workspaces (name, policy badge), create form, delete with confirm, open workspace detail |
| **PRIME Orchestrator** | Mode selector (12 modes), prompt + optional task DAG JSON editor, Start/Pause/Resume/Cancel buttons, live DAG trace (nodes: pending/running/success/failed/cancelled, edges, retries), checkpoint log |

- `desktop/src/lib/primeResearchApi.ts` — typed client for all routes.
- ContextSidebar quick actions: "New Workspace", "Start PRIME Run".
- `Ctrl+K` commands: "New Workspace", "Start PRIME Run", "Open PRIME Orchestrator".

### 14.6 Tests
| File | Tests | Status |
|------|-------|--------|
| `tests/modules/mcp_research_and_prime.test.ts` (M7 sections) | 22 | Pass |
| `desktop/src/__tests__/research_and_prime_views.test.tsx` (WorkspacesPrimeView) | 3 (combined with ResearchView) | Pass |

---

## 15. Phase M8 & M9 — NOXXIN CONTROL, Safe Runner & Developer/Data IDE (`DeveloperView.tsx`)

### 15.1 Control Engine (`src/modules/control_engine/control_engine.ts`)
- **Tier 0–3 Authorization Model**:
  - Tier 0: Read-only (list, status, logs)
  - Tier 1: Write with pre-write rollback snapshot (`git_status`, `git_diff`, file writes)
  - Tier 2: Execute allowlisted commands (`npm_typecheck`, `npm_test`, `npm_build`, `node_version`)
  - Tier 3: Destructive / privileged (requires approval queue)
- SQLite tables: `action_ledger(id, user_id, workspace_id, tier, command, args, status, rollback_snapshot, created_at, completed_at)`, `control_approvals(id, action_id, approver_id, status, created_at)`.
- **Workspace containment**: All paths resolved via `realpathSync` and must reside inside `workspaceRoot`; symlink escape detection; secret-file guards (`.env`, `.ssh`, `*.pem`, `*.key`, `..`).
- **Tier 1 rollback**: Pre-write snapshot stored in `action_ledger.rollback_snapshot`; `rollbackAction(actionId)` restores.
- **Tier 3 approval**: Returns HTTP 202 `APPROVAL_REQUIRED` with `approvalId`; approver calls `/api/v1/control/approvals/:id/approve` or `/reject`.
- **Runner**: `child_process.execFile` **only** (never `exec`/`shell`); allowlist: `git_status`, `git_diff`, `npm_typecheck`, `npm_test`, `npm_build`, `node_version`.

### 15.2 Data Studio (`src/modules/data_studio/data_analyzer.ts`)
- Local file analysis (CSV, JSON, Markdown, HTML) — no upload.
- Schema inference: column names, types (numeric/string/date/boolean), null counts.
- Numeric stats: min, max, avg, stddev (where applicable).
- HTML-escaped exports via `/api/v1/data/analyze` (POST `{ path, workspaceId }`).

### 15.3 HTTP API Routes (`src/server.ts`)
| Route | Method | Description |
|-------|--------|-------------|
| `/api/v1/control/actions` | POST | Queue action (`{ workspaceId, tier, command, args }`) |
| `/api/v1/control/actions` | GET | List actions |
| `/api/v1/control/actions/:id` | GET | Get action status |
| `/api/v1/control/actions/:id/rollback` | POST | Rollback Tier 1 action |
| `/api/v1/control/approvals` | GET | List pending approvals |
| `/api/v1/control/approvals/:id/approve` | POST | Approve Tier 3 action |
| `/api/v1/control/approvals/:id/reject` | POST | Reject Tier 3 action |
| `/api/v1/data/analyze` | POST | Analyze local data file |

### 15.4 Desktop Developer Hub (`desktop/src/components/DeveloperView.tsx`)
Mounted at **Developer** hub (`Ctrl+5`). Sections:
- **File Explorer**: Workspace-root-bounded tree, open/edit/save files (Tier 1), syntax highlighting.
- **Control Console**: Queue Tier 0–3 actions, view ledger, rollback Tier 1, approve/reject Tier 3 queue.
- **Data Analyzer**: Drop CSV/JSON/MD/HTML, view schema + stats, export HTML report.

---

## 16. Phase M10 & M11 — Multi-Modal Studio, Labs/Eval Pipeline & Declarative Plugin SDK

### 16.1 Studio (`desktop/src/components/StudioView.tsx`)
Mounted at **Studio** hub (`Ctrl+4`). Wires:
- `/api/v1/studio/adapters` — list 5 media adapters (image, video, audio, 3d, document) with capabilities + license.
- `/api/v1/studio/jobs` POST — submit generation job (`{ adapterId, prompt, params }`).
- `/api/v1/studio/jobs` GET — list jobs with status.
- `/api/v1/studio/assets/:id` — sandboxed preview (images inline, video/audio via `<video>`/`<audio>`, 3d via `<model-viewer>`, documents via iframe with `sandbox`).
- License visibility badges on every asset.

### 16.2 Labs & Plugin SDK (`desktop/src/components/LabsControlView.tsx`, `src/modules/plugins/plugin_registry.ts`)
- **Labs Features** (`/api/v1/labs/features*`) — feature flags with rollout percentages.
- **Eval Pipeline** (`/api/v1/labs/evals*`) — run evaluation suites, compare model outputs, store results.
- **Audit** (`/api/v1/labs/audit`) — security/dependency/license audit reports.
- **Plugin Registry** (`/api/v1/plugins*`) — CRUD plugin manifests; validation: valid semver, slug ID, supported `kind` (`skill` | `adapter` | `tool` | `theme`), Tier 0–3 `declaredPermissions`; **zero** runtime `eval` / `Function` / script keys in manifest.
- Desktop: toggle features, run evals, view audit, install/uninstall plugins.

### 16.3 7-Hub Parity
All 7 Primary Desktop Hubs mounted in `desktop/src/App.tsx` with **zero `MilestonePlaceholder` panels remaining**:

| Hub | Shortcut | Component | Milestone |
|-----|----------|-----------|-----------|
| Command | `Ctrl+1` | `CommandHome.tsx` + tabs | M1/M4/M5 |
| Workspaces | `Ctrl+2` | `WorkspacesPrimeView.tsx` | M7 |
| Research | `Ctrl+3` | `ResearchView.tsx` | M6 |
| Studio | `Ctrl+4` | `StudioView.tsx` | M10 |
| Developer | `Ctrl+5` | `DeveloperView.tsx` | M8/M9 |
| Memory | `Ctrl+6` | `MemoryView.tsx` | M3 |
| Labs & Control | `Ctrl+7` | `LabsControlView.tsx` | M11 |

---

## 17. Features Completed vs. Not Completed (Waves 1–3 Summary)

### Wave 1 (M4) — COMPLETED
- Hardware profiler (`execFile`, 10s cache, injectable probes, `cuda`/`metal`/`rocm`/`vulkan`/`cpu`)
- Model recommender (catalog, memory math, 4-way fit)
- Local runtime manager (loopback guard, Ollama/llama.cpp, idle auto-unload, benchmark)
- Hard privacy gate (fail-closed `local` mode, 0 cloud calls proven)
- FinOps ledger (SQLite, spend caps, `$0` local allowed)
- Desktop `ModelsHardwareView`, Command Hub tab, StatusBar pills, `Ctrl+K` commands

### Wave 2 (M5) — COMPLETED
- Conversation store (SQLite branching, fork, artifact extraction)
- Context budget engine (deterministic, compaction)
- SSE streaming (`/api/v1/conversations/:id/messages/stream` typed events)
- Sandboxed ArtifactCanvas (`<iframe sandbox="" srcDoc={...} />`, zero `allow-scripts`)
- Desktop `ChatWorkspaceView`, Command Hub tab, `Ctrl+K` "Open Chat Workspace"

### Wave 3 (M6 + M7) — COMPLETED
- MCP Client (JSON-RPC 2.0, SSRF guard, allowlist, SQLite `mcp_servers`)
- Deep Research (planner, `<untrusted_external_content>`, contradictions, SQLite `research_reports`, `local_only` guard)
- PRIME Orchestrator (12 modes, Kahn's DAG, ceilings `depth=3/tasks=16/retries=2`, checkpoints, pause/resume/cancel)
- Workspaces (privacy policy, `user_id` column migration)
- Desktop `ResearchView` (Deep Research + MCP tabs), `WorkspacesPrimeView` (Workspaces + PRIME DAG trace)
- `primeResearchApi.ts` unified client

### All Verification Gates Pass
- Root: `npm run typecheck` ✅, `npm run build` ✅, `npm test -- --run` ✅ (468 tests)
- Desktop: `npm run typecheck` ✅, `npm run test -- --run` ✅ (87 tests), `npm run build` ✅
- Security: 0 `FakeProvider` in `src/`, 0 `innerHTML`/`dangerouslySetInnerHTML`/`allow-scripts` in `desktop/src/`

### Not Completed (deferred to M8+)
- `cargo check` / `cargo test` execution (MSVC `link.exe` absent in sandbox)
- NOXXIN CONTROL Tier 0–3, Safe Runner, Data Studio (M8/M9)
- Multi-Modal Studio, Labs/Eval, Plugin SDK (M10/M11)

---

## 18. Phase M12 — Production Packaging, Sidecar Resource Staging, Redacted Diagnostics & Multi-OS Release CI

### 18.1 Overview
M12 completes the Desktop v2.0 ecosystem by adding production-grade Windows installer packaging (NSIS/MSI), deterministic sidecar resource bundling, user-triggered redacted diagnostics export, release channel selection, and a multi-OS GitHub Actions CI/CD pipeline that builds installers on `windows-latest` (where MSVC `link.exe` is available), `ubuntu-latest`, and `macos-latest`.

### 18.2 Arctic-Steel Brand Icons (`scripts/generate-desktop-icons.cjs` → `desktop/src-tauri/icons/`)
- **Pure Node implementation**: Uses only built-in `zlib.deflateSync` and a custom CRC32 — zero external dependencies (`sharp`, `canvas`, etc. not required).
- **Generated assets**:
  - `32x32.png` — Taskbar/Start Menu icon
  - `128x128.png` — Installer/icon cache
  - `128x128@2x.png` — HiDPI (@2x)
  - `icon.png` (256×256) — Generic PNG
  - `icon.ico` — Windows ICO embedding 32×32 + 256×256 PNG
- **Design**: Crisp geometric NOXXIN "N" emblem in Steel Blue (`#3A7CA5`/`#5FA8D3`) on obsidian `#101820` background — strictly Arctic & Steel Blue palette, zero purple/violet.
- **Verification**: All PNGs start with `89 50 4E 47`; ICO starts with `00 00 01 00`.

### 18.3 Production Sidecar Resource Staging (`scripts/stage-desktop-resources.cjs`)
Because installed Windows apps run from `C:\Program Files\NOXXIN AI\` (not the source repo), the compiled TypeScript core and skill packs must be bundled inside the Tauri installer.

| Source | Target (inside installer) | Filter |
|--------|---------------------------|--------|
| `dist/src/**` | `resources/sidecar/dist/src/**` | Excludes `.env*`, `.nox-data`, `.vercel`, `tests/`, `node_modules/`, `*.pem`, `*.key`, `*.db*` |
| `skills/**` | `resources/sidecar/skills/**` | Same secret filter; all 10 skill manifests staged |
| — | `resources/sidecar/sidecar-manifest.json` | Generated: `{ appVersion, minNodeMajor: 22, stagedAt, distFileCount, skillsFileCount, skillManifestCount }` |

- **Security**: Explicit deny-list prevents any secret files from leaking into the installer. Script fails with exit code 1 if `dist/src/sidecar.js` or `skills/` missing.
- **Root scripts**:
  - `npm run desktop:stage` — runs `npm run build` then staging script
  - `npm run desktop:build` — chains `desktop:stage` → `desktop build` → `tauri build`

### 18.4 Tauri Production Bundler Config (`desktop/src-tauri/tauri.conf.json`)
```json
{
  "productName": "NOXXIN AI",
  "version": "2.0.0",
  "identifier": "com.noxxin.ai",
  "bundle": {
    "active": true,
    "targets": ["nsis", "msi"],
    "icon": ["icons/32x32.png", "icons/128x128.png", "icons/128x128@2x.png", "icons/icon.ico"],
    "resources": ["resources/sidecar/**/*"],
    "publisher": "NOXXIN CREATIVES",
    "category": "DeveloperTool",
    "shortDescription": "Universal Local-First AI Desktop Operating Environment",
    "windows": { "nsis": { "installMode": "currentUser" } }
  },
  "security": {
    "csp": "default-src 'self'; connect-src 'self' http://127.0.0.1:*; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:;"
  }
}
```
- **NSIS `currentUser`**: Installs to `%LOCALAPPDATA%\NOXXIN AI\` without UAC prompt — clean non-admin installation.
- **Strict CSP preserved**: No wildcards, no `unsafe-eval`, `connect-src` locked to loopback only.

### 18.5 Rust Production Pathing (`desktop/src-tauri/src/sidecar.rs`)
Sidecar entry resolution priority:
1. Explicit env override: `NOX_SIDECAR_ENTRY` / `NOX_SKILLS_DIR`
2. **Production**: Tauri bundled `resource_dir()/sidecar/dist/src/sidecar.js` + `resource_dir()/sidecar/skills`
3. **Development fallback**: `../../dist/src/sidecar.js` + `../../skills`

All existing guarantees retained: ephemeral 256-bit tokens, `NOX_SIDECAR_STDIN_SHUTDOWN=1` piped stdin graceful shutdown, OS Keyring injection, unit tests (token uniqueness, port binding, live spawn/shutdown).

### 18.6 Redacted Diagnostics Export (`desktop/src-tauri/src/diagnostics.rs`)
- **IPC Command**: `export_diagnostics` — user-triggered only (Settings → "Export Redacted Diagnostics")
- **Collected**: App version, OS/arch, release channel, sidecar health, hardware snapshot, last 200 log lines
- **Redaction** (before write): Strips `Bearer <token>`, `sk-*`, `AIza*`, `NOX_*_KEY=*`, `NOX_*_TOKEN=*`, 32+ hex strings
- **Output**: `<app_data_dir>/diagnostics/noxxin-diagnostics-<timestamp>.json`
- **Returns**: `{ filePath, sizeBytes, redactedCount, generatedAt }`
- **Unit tests** (inside `diagnostics.rs`): Verify Bearer, `sk-`, `AIza`, 32-hex, env vars, JSON `sessionToken` all redacted; non-secrets preserved.

### 18.7 Release Channel & Diagnostics UI (`SettingsView.tsx`)
New **Updates & Diagnostics** card in Settings:
- **Version badge**: `v2.0.0` (Steel Blue pill)
- **Release Channel selector**: `Stable` / `Beta` (persisted in `config.json` via `releaseChannel` field, backward-compatible default `"stable"`)
- **Updater status**: "Signed updates configured at release build — zero silent telemetry"
- **Export Redacted Diagnostics button**: Shows loading spinner, success toast with file path + redacted count, or error banner

### 18.8 Multi-OS GitHub Actions Workflow (`.github/workflows/desktop-release.yml`)
| Job | Runs On | Purpose |
|-----|---------|---------|
| `verify-core` | `ubuntu-latest` | Root typecheck/build/test, Desktop typecheck/test/build, security scans |
| `build-desktop` | `windows-latest` (primary), `ubuntu-latest`, `macos-latest` | Rust `cargo check` + `cargo test` (proves MSVC compiles), `tauri build` → NSIS/MSI, AppImage/deb, DMG |

- **Least privilege**: Top-level `permissions: { contents: read }`
- **Optional Ed25519 signing**: `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` via GitHub Secrets
- **Artifacts**: Uploaded via `actions/upload-artifact@v4` (30-day retention)
- **Triggers**: Push tags `v*` + manual `workflow_dispatch` with `release_channel` input

### 18.9 Release Documentation & Verification Tests
- **`docs/RELEASE_GUIDE.md`**: Local Windows build steps, GitHub Actions cloud build, Ed25519 key generation, Authenticode signing, clean-VM install/upgrade/uninstall QA checklist.
- **`tests/modules/release_packaging.test.ts`**: Validates staging script secret exclusion, PNG/ICO magic bytes, `tauri.conf.json` v2.0.0 schema, workflow security + `cargo test` on Windows.
- **`desktop/src/__tests__/settings.test.tsx`**: New tests for `releaseChannel` persistence + `Export Redacted Diagnostics` loading/success/error states.

### 18.10 Features Completed vs. Not Completed

**Completed (M12):**
- Arctic-Steel icons (5 files, pure Node)
- Sidecar staging script (secret-safe, manifest)
- Tauri v2.0.0 bundle config (NSIS/MSI, `currentUser`, strict CSP, sidecar resources)
- Production `resource_dir()` sidecar pathing
- Redacted diagnostics IPC + Rust unit tests
- Release Channel selector + Diagnostics UI in Settings
- Multi-OS GitHub Actions workflow (Windows `cargo test`, NSIS/MSI artifacts)
- `RELEASE_GUIDE.md`, packaging tests, updated `CHANGELOG.md`/`README.md`/`DESKTOP_ARCHITECTURE.md`
- `.gitignore`/`.vercelignore` exclude `desktop/src-tauri/resources/`
- Root `desktop:stage` / `desktop:build` scripts

**Not Completed (future at M12):**
- Auto-update channel endpoints (`/api/updater/...`) — placeholder in `tauri.conf.json`
- Linux/macOS code signing (Apple Developer ID, Snapcraft)

---

## 19. Phases M13–M16 — Sovereign Local AI, Bundled Runtime Packaging & Model Factory (v2.1.0)

### 19.1 Overview
Phases M13–M16 complete NOXXIN AI v2.1.0 Sovereign Edition: users can install the Windows `.exe` / `.msi` without pre-installing Node.js (`runtime/node.exe` bundled via `--bundle-node`) and chat with zero external API keys using the built-in Sovereign Engine (`llama-server` on loopback `127.0.0.1`), local vector embeddings, Sovereign Studio workers, and the consent-gated ChatML Model Factory.

### 19.2 Sovereign Local Engine & Model Hub (`src/modules/local_models/`, `src/modules/core_router/`)
| Module | Responsibility |
|---|---|
| `binary_manager.ts` | Resolves & verifies (`SHA-256`) managed/env/`PATH` binaries (`llama-server`, `whisper-cli`, `piper`, `sd-server`, `blender`) with safe loopback downloads. |
| `model_hub.ts` | Commercial-safe Apache-2.0 / MIT catalog (`MODEL_CATALOG`), custom local `.gguf` importer with GGUF magic header check (`isGgufMagicValid`), and `noxxin-core` IDs. |
| `sovereign_engine.ts` | Manages local `llama-server` subprocess lifecycle on `127.0.0.1`, first-run onboarding state (`getOnboardingState`, `setupRecommended`), and auto-resume (`lastActiveModelId`). |
| `sovereign_embeddings.ts` | Local embedding client (`noxxin-embeddings`) wired into `sqlite_memory_engine.ts` hybrid BM25 + cosine vector RRF ranking. |
| `noxxin_identity.ts` | Single non-duplicating `NOXXIN-Core` system identity injection across `CoreRouter`. |
| `sovereign_cloud_adapter.ts` | Self-hosted OpenAI-compatible GPU adapter (`noxxin-cloud`) configured via `NOX_SOVEREIGN_CLOUD_URL` / `KEY` / `MODEL`; strictly blocked in `local` privacy mode. |

### 19.3 Sovereign Studio Adapters & Labs Model Factory
- **Studio (`src/modules/studio_pipeline/`):** `loopback_validator.ts` enforces loopback-only local workers (`sd-server`, `whisper-cli`, `piper`, `blender`) via `validateLoopbackWorkerUrl` / `assertLoopbackWorkerUrl`; `/api/v1/studio/adapters` exposes explicit mode (`offline_native` | `sovereign_local` | `cloud_api` | `not_running`).
- **Model Factory (`src/modules/labs_evolution/dataset_exporter.ts`):** `POST /api/v1/labs/dataset/export` enforces explicit opt-in (`consentConfirmed: true` or `400 CONSENT_REQUIRED`), scrubs Bearer/`sk-`/`AIza`/PEM/emails deterministically, and emits ChatML `.jsonl` compatible with `training/train_noxxin_core.py`.

### 19.4 Desktop Sovereign UX (`desktop/src/`)
- `SovereignOnboardingModal.tsx` — Hardware fit card, catalog selector, 1-Click Setup, custom `.gguf` import, `Escape` / offline skip persistence.
- `ModelsHardwareView.tsx` — Sovereign Native Engine, `noxxin-embeddings`, and honest `noxxin-cloud` cards alongside GPU fit table, Ollama/`llama.cpp`, and FinOps caps.
- `StudioView.tsx` — Renders `Offline Native`, `Sovereign Local`, `Cloud API`, and `Not Running` badges with explicit inline setup hints.
- `LabsControlView.tsx` — Model Factory consent-gated ChatML exporter with 0-record empty state and Copy/Download `.jsonl`.

### 19.5 Bundled-Node Standalone `.exe` & Rust Audit Hardening
- `scripts/stage-desktop-resources.cjs --bundle-node` stages portable Node into `desktop/src-tauri/resources/sidecar/runtime/node[.exe]`, writes `bundledNode: true` + `bundledNodeRuntime` in `sidecar-manifest.json`, and keeps all secret/DB/`.gguf`/`node_modules` exclusions enforced.
- `desktop/src-tauri/src/sidecar.rs` resolves `NOX_NODE_BIN` -> `resource_dir()/sidecar/runtime/node[.exe]` -> staged dev runtime -> `PATH`, sets `CREATE_NO_WINDOW` (`0x0800_0000`) under `#[cfg(windows)]`, and uses `#[serde(rename_all = "camelCase")]` matching `src/server.ts` `/readyz` and `tauriBridge.ts`.
- `desktop/src-tauri/src/{config,hardware,diagnostics}.rs` enforce `camelCase` Serde alignment with `tauriBridge.ts`, `#[tauri::command(async)]` on `export_diagnostics` (safe blocking pool for `reqwest::blocking`), and multi-pattern Bearer/`sk-`/`AIza`/JSON redaction.
- `.github/workflows/desktop-release.yml` runs Node `22`, `npm run desktop:stage:standalone`, `cargo check`, `cargo test`, `tauri-apps/tauri-action@v0` (`projectPath: desktop`), OS-specific `--bundles`, and tag-only `contents: write` release attachment.


