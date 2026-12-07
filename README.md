# NOXXIN AI — Sovereign Edition (`v2.1.0`)

**Your private all-in-one AI desktop helper. Download, double-click, run AI locally with zero API keys — or connect your favorite cloud models whenever you choose.**

[![Releases](https://img.shields.io/github/v/release/Noxxin-coder/Nox-AI?label=Latest%20Release&color=3A7CA5)](https://github.com/Noxxin-coder/Nox-AI/releases)
[![Node](https://img.shields.io/badge/Node-22%2B-3A7CA5)](https://nodejs.org)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-5FA8D3)](https://github.com/Noxxin-coder/Nox-AI)
[![License](https://img.shields.io/badge/License-MIT-F0F2F4)](https://github.com/Noxxin-coder/Nox-AI/blob/main/LICENSE)

---

## Choose the Easiest Way to Start

| Way | What You Need | Best For |
|---|---|---|
| **1. Windows App Installer (`.exe`)** | **Nothing pre-installed** (bundles Node runtime + 1-Click Local AI Setup) | Most Windows users — easiest start |
| **2. Try Online** | Just a web browser | Instant preview without installing anything |
| **3. Run Locally from Source** | Node.js 22+ | Mac, Linux, developers, and self-hosters |

---

## Way 1 — Download `.exe` & Chat with Zero API Keys (Recommended)

1. Go to the **Releases** page: [https://github.com/Noxxin-coder/Nox-AI/releases](https://github.com/Noxxin-coder/Nox-AI/releases)
2. Download `NOXXIN AI_2.1.0_x64-setup.exe` (or `.msi`)
3. Double-click the installer → click **Next** → click **Install** (no Node.js installation needed!)
4. Open **NOXXIN AI** from your Start Menu
5. In the **1-Click Sovereign Setup Wizard**, click **Download & Start (1-Click Setup)** (or import any local `.gguf` model) — **no account and zero API keys required**

> **SmartScreen popup on Windows?** Unsigned community builds can show *"Windows protected your PC"*. Click **More info → Run anyway** (or build locally from source below).

> **Prefer to skip model download for now?** Click **Use Offline Tools Only** inside the wizard to immediately use Document Studio, SQLite Memory, CSV/JSON Data Analyzer, and Skill Evals.

---

## Way 2 — Try Online (Nothing to Install)

- **Landing page:** [https://noxxin-ai.vercel.app](https://noxxin-ai.vercel.app)
- **Workspace:** [https://noxxin-ai.vercel.app/app](https://noxxin-ai.vercel.app/app)

> **Note:** The online web app runs in browser/serverless mode without local filesystem storage. For full private SQLite memory, `.gguf` local inference, and OS Keyring secrets, use the Desktop app or Way 3 below.

---

## Way 3 — Run Locally from Source (Windows / macOS / Linux)

### Step 1 — Install Node.js 22+

Download Node.js LTS (`v22+`) from [https://nodejs.org](https://nodejs.org) and verify:

```bash
node -v
```

### Step 2 — Download NOXXIN AI

```bash
git clone https://github.com/Noxxin-coder/Nox-AI.git
cd Nox-AI
```

*(No Git? Open [https://github.com/Noxxin-coder/Nox-AI](https://github.com/Noxxin-coder/Nox-AI) → click **Code → Download ZIP**, unzip, and `cd Nox-AI`.)*

### Step 3 — Install, Build & Start

```bash
npm install
npm run build
npm run start
```

Open **[http://127.0.0.1:4317](http://127.0.0.1:4317)** in your browser!

---

## Choose Your AI Brain Anytime

Inside NOXXIN Desktop (`Ctrl+1` → **Models & Hardware**, or **Settings** `Ctrl+,`), you can switch seamlessly between:

- **Sovereign Local Engine (`noxxin-native`):** Built-in `llama-server` on `127.0.0.1` running Apache-2.0 / MIT GGUF models or your own `.gguf` file, paired with local `noxxin-embeddings`. Works 100% offline.
- **Ollama / `llama.cpp` Runtimes:** Auto-detects existing models on `127.0.0.1:11434` / `:8080` with VRAM unload and tok/s + TTFT benchmarking.
- **Self-Hosted GPU Cluster (`noxxin-cloud`):** Connect your own vLLM/SGLang GPU server (see [training/README.md](training/README.md); blocked automatically in **Local Only** mode).
- **Cloud APIs (Optional):** Store Gemini, Anthropic Claude, OpenAI-compatible, Brave, or Tavily keys safely in your OS Keyring (`Windows Credential Manager` / `macOS Keychain` / `Linux Secret Service`).

---

## Meet the 7 Rooms (Hubs) Inside NOXXIN AI

| Hub | Shortcut | What You Can Do |
|---|---|---|
| **Command** | `Ctrl+1` | System Overview, Branching Streaming Chat + Live Canvas, Models, Hardware & FinOps |
| **Workspaces** | `Ctrl+2` | Multi-project privacy containers and NOXXIN PRIME 12-mode DAG orchestrator |
| **Research** | `Ctrl+3` | Multi-query Deep Research with contradiction checks and allowlisted MCP tools |
| **Studio** | `Ctrl+4` | Local Documents (Markdown / sandboxed HTML / text) + local/cloud Image, Audio, Video & 3D adapters |
| **Developer** | `Ctrl+5` | Workspace file editor, CONTROL Tier 0–3 ledger with rollback, safe command runner, CSV/JSON Data Studio |
| **Memory** | `Ctrl+6` | SQLite FTS5 + vector hybrid semantic memory, authorized folders, knowledge graph, backup/restore |
| **Labs & Control** | `Ctrl+7` | Feature pipeline, dry-run/live Skill Evals, **Model Factory (ChatML JSONL export)**, declarative Plugins |

---

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+K` | Open global Command Palette (search any hub or action) |
| `Ctrl+1`–`Ctrl+7` | Jump directly between the 7 hubs |
| `Ctrl+B` | Toggle Context Sidebar |
| `Ctrl+\` | Toggle Live Inspector Split Pane |
| `Ctrl+,` | Open Settings (Theme, Operating Mode, OS Keyring API Keys, Diagnostics) |
| `Escape` | Close dialogs / Command Palette |

---

## Stuck? Quick Fixes

| Problem | Fix |
|---|---|
| **Chat says no local model / provider configured** | Open **1-Click Sovereign Setup Wizard** (`Command` hub or `Ctrl+K`), import a `.gguf`, pull an Ollama model, or add an API key in **Settings (`Ctrl+,`)** |
| **Action blocked in Local Mode** | In **Local Only** privacy mode, external cloud AI, web research, and non-loopback workers are blocked on purpose. Switch to **Hybrid** in Settings or Command Palette (`Ctrl+K`) when you want external access |
| **Need to export a log safely without leaking keys** | Open **Settings (`Ctrl+,`) → Updates & Diagnostics → Export Redacted Diagnostics** |
| **Found a bug or need help** | Open an issue at [https://github.com/Noxxin-coder/Nox-AI/issues](https://github.com/Noxxin-coder/Nox-AI/issues) |

---

## For Developers & Power Users

<details>
<summary><strong>Build the Standalone Desktop Installer Locally (Tauri 2 + Bundled Node)</strong></summary>

**Prerequisites (Windows):**
- Visual Studio 2022 Build Tools (**Desktop development with C++** workload — provides MSVC `link.exe`)
- Rust stable (`rustup default stable-msvc`) + Node.js 22+ + WebView2

**Commands (from repository root):**

```powershell
# Development desktop window (hot reload)
npm run tauri:dev

# Stage TypeScript sidecar + 10 skills + portable Node runtime (no Rust build)
npm run desktop:stage:standalone

# Full standalone Windows installer build (.exe + .msi)
npm run desktop:build
```

</details>

<details>
<summary><strong>Verification Suites, Docker, Vercel & Technical Guides</strong></summary>

**Root Core (`nox-ai@2.1.0`):**

```bash
npm run typecheck
npm run build
npm test -- --run   # 52 test files, 579+ tests
```

**Desktop App (`noxxin-desktop@2.1.0`):**

```bash
cd desktop
npm run typecheck
npm run test -- --run   # 10 test files, 111+ tests
npm run build
```

**Docker:**

```bash
docker build -t noxxin-ai .
docker run -p 4317:4317 -e NOX_DATA_DIR=/app/data nox-ai
```

**Documentation & Guides:**
- [docs/SOVEREIGN_AI_GUIDE.md](docs/SOVEREIGN_AI_GUIDE.md) — Zero-API Sovereign Engine, Model Hub, Embeddings & `noxxin-cloud`
- [training/README.md](training/README.md) — Fine-tuning `NOXXIN-Core` (QLoRA/GRPO -> GGUF), `NOXXIN-Zero`, and vLLM setup
- [docs/DESKTOP_ARCHITECTURE.md](docs/DESKTOP_ARCHITECTURE.md) — Full Tauri 2 + Rust + Sidecar architecture (Phases M0–M16)
- [docs/RELEASE_GUIDE.md](docs/RELEASE_GUIDE.md) — Multi-OS builds, signing, GitHub Releases & VM QA checklist
- [CHANGELOG.md](CHANGELOG.md) — Release history

</details>

---

## Links

- **GitHub Repository:** [https://github.com/Noxxin-coder/Nox-AI](https://github.com/Noxxin-coder/Nox-AI)
- **Releases (Installers):** [https://github.com/Noxxin-coder/Nox-AI/releases](https://github.com/Noxxin-coder/Nox-AI/releases)
- **Online Workspace:** [https://noxxin-ai.vercel.app/app](https://noxxin-ai.vercel.app/app)
- **Issues & Support:** [https://github.com/Noxxin-coder/Nox-AI/issues](https://github.com/Noxxin-coder/Nox-AI/issues)
