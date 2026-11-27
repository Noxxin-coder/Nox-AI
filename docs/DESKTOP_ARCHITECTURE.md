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

- Auto-started on app launch; health-polls `/healthz` + `/readyz` (expects `skillsLoaded: 10`, `modulesReady: 8`).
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
