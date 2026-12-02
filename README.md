# NOXXIN AI

**Your all-in-one AI desktop helper. Chat, remember your notes, research the web, write code, and build documents — right on your computer, with your data staying yours.**

[![Releases](https://img.shields.io/github/v/release/Noxxin-coder/Nox-AI?label=Latest%20Release&color=3A7CA5)](https://github.com/Noxxin-coder/Nox-AI/releases)
[![Node](https://img.shields.io/badge/Node-22.5%2B-3A7CA5)](https://nodejs.org)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-5FA8D3)](https://github.com/Noxxin-coder/Nox-AI)
[![License](https://img.shields.io/badge/License-MIT-F0F2F4)](https://github.com/Noxxin-coder/Nox-AI/blob/main/LICENSE)

---

## Choose the Easiest Way to Start

| Way | What You Get | Best For |
|-----|--------------|----------|
| **1. Windows App Installer** | Double-click to install, open from Start Menu | Windows users who want the simplest path |
| **2. Try Online** | Nothing to install, opens in browser | Quick test, any device with internet |
| **3. Run Locally (4 Steps)** | Full control, works offline, all platforms | Mac, Linux, or Windows power users |

---

## Way 1 — Windows App Installer (Easiest, Just Click!)

1. Go to the **Releases** page: [https://github.com/Noxxin-coder/Nox-AI/releases](https://github.com/Noxxin-coder/Nox-AI/releases)
2. Download the latest `NOXXIN AI_2.0.0_x64-setup.exe` (or `.msi`)
3. Double-click the file → click **Next** → click **Install**
4. Open **NOXXIN AI** from your Start Menu

> **Note:** If Windows shows a blue *"Windows protected your PC"* popup, click **More info → Run anyway**. (This happens on early preview builds without a code-signing certificate.)

> **No release uploaded yet?** No problem — use **Way 2** or **Way 3** below.

---

## Way 2 — Try Online Right Now (Nothing to Install)

- **Landing page:** [https://noxxin-ai.vercel.app](https://noxxin-ai.vercel.app)
- **Workspace (start here):** [https://noxxin-ai.vercel.app/app](https://noxxin-ai.vercel.app/app)

> **Heads up:** The online version stores data in your browser only. Refreshing the page clears your chat history. Offline Document Studio and Labs Dry-Run work right away.

---

## Way 3 — Run on Your Computer in 4 Copy-Paste Steps (Windows / Mac / Linux)

### Step 1 — Install Node.js 22 or Newer

Go to [https://nodejs.org](https://nodejs.org) and download the **LTS** version.

**Check it worked:**
```bash
node -v
```
**What you should see:** `v22.5.0` or higher (e.g., `v22.14.0`)

---

### Step 2 — Download NOXXIN AI

**Option A — With Git (if you have it):**
```bash
git clone https://github.com/Noxxin-coder/Nox-AI.git
cd Nox-AI
```

**Option B — Without Git (download ZIP):**
1. Open [https://github.com/Noxxin-coder/Nox-AI](https://github.com/Noxxin-coder/Nox-AI) in your browser
2. Click the green **Code** button → **Download ZIP**
3. Unzip the folder
4. Open a terminal/command prompt in that folder:
```bash
cd Nox-AI
```

---

### Step 3 — Build It

```bash
npm install
npm run build
```
**What you should see:** The command finishes without errors. You'll see a `dist/` folder created.

---

### Step 4 — Turn It On

```bash
npm run start
```
**What you should see:**
```
NOXXIN AI backend started on http://127.0.0.1:4317
```
Open your browser and go to **[http://127.0.0.1:4317](http://127.0.0.1:4317)** — you'll see the NOXXIN AI workspace!

---

## Give NOXXIN a Brain (60 Seconds — Pick Free Offline OR Cloud)

NOXXIN AI needs an AI model to think. Choose **one**:

### Option A — 100% Free & Private on Your PC (Ollama)

1. Install Ollama from [https://ollama.com](https://ollama.com)
2. Open a terminal and run:
   ```bash
   ollama pull llama3.2
   ```
3. Open NOXXIN AI → press `Ctrl+,` (Settings) → switch to **Local Mode**

**That's it! Works even with Wi-Fi turned off.**

---

### Option B — Use a Cloud AI (Gemini, Claude, or OpenAI)

1. Get an API key:
   - **Gemini (Google):** [aistudio.google.com](https://aistudio.google.com) → Get API Key
   - **Claude (Anthropic):** [console.anthropic.com](https://console.anthropic.com) → API Keys
   - **OpenAI:** [platform.openai.com](https://platform.openai.com) → API Keys
2. Open NOXXIN AI → press `Ctrl+,` (Settings) → **Provider API Keys** section
3. Paste your key next to the matching provider → click **Save**

> **Your key is saved safely in Windows Credential Manager (or macOS Keychain / Linux Secret Service). It never leaves your computer.**

---

### No Key Yet? Try These Free Offline Features Right Away

- **Document Studio** (`Ctrl+4`) — Generate HTML, Markdown, and code files
- **Local Memory & Authorized Folders** (`Ctrl+6`) — Search your own notes and folders
- **CSV/JSON Data Analyzer** (`Ctrl+5` → Data Studio) — Analyze spreadsheets locally
- **Labs Dry-Run Skill Evals** (`Ctrl+7`) — Test AI skills without any API key

---

## Meet the 7 Rooms (Hubs) Inside NOXXIN AI

Press `Ctrl+1` through `Ctrl+7` to jump instantly:

| Hub | Shortcut | What It Does |
|-----|----------|--------------|
| **Command** | `Ctrl+1` | Home base — see system health, chat with AI, draw on a live canvas |
| **Workspaces** | `Ctrl+2` | Organize projects, run multi-step AI workflows (PRIME orchestrator) |
| **Research** | `Ctrl+3` | Deep web research with citations, contradictions, and MCP tools |
| **Studio** | `Ctrl+4` | Generate documents, images, audio, video, and 3D models |
| **Developer** | `Ctrl+5` | Browse files, run safe commands, analyze CSV/JSON data |
| **Memory** | `Ctrl+6` | Search your notes, folders, and knowledge graph |
| **Labs & Control** | `Ctrl+7` | Propose new features, run skill tests, manage plugins |

---

## Super Handy Shortcuts (Cheat Sheet)

| Keys | Action |
|------|--------|
| `Ctrl+K` | Quick search / do anything (Command Palette) |
| `Ctrl+1`–`Ctrl+7` | Jump to any hub |
| `Ctrl+B` | Hide/show sidebar |
| `Ctrl+\` | Open/close side inspector |
| `Ctrl+,` | Open Settings |

---

## Stuck? Quick Fixes ("Oops, Something Didn't Work!")

| Problem | Fix |
|---------|-----|
| **"It says Node is too old" or "SQLite failed"** | Install Node.js 22.5+ LTS from [nodejs.org](https://nodejs.org) |
| **"Chat says no AI provider is configured"** | Install Ollama (`ollama pull llama3.2`) **or** paste an API key in Settings (`Ctrl+,`) |
| **"Windows SmartScreen popped up"** | Click **More info → Run anyway** (early unsigned release) |
| **"How do I keep my private files safe?"** | NOXXIN only reads folders you explicitly add in **Memory** (`Ctrl+6`). It blocks `.env`/keys automatically. **Local Mode** never sends your chats to the internet. |
| **"Where do I ask for help or report a bug?"** | [Open an issue](https://github.com/Noxxin-coder/Nox-AI/issues) — we're friendly! |

---

## For Developers & Power Users (Collapsed Sections)

<details>
<summary><strong>Build the Native Windows Desktop App Locally (Tauri 2 + Rust)</strong></summary>

**Prerequisites (Windows):**
- Visual Studio 2022 Build Tools with **C++ Desktop Development** workload (provides `link.exe`)
- Rust stable: `rustup default stable`
- Node.js 22+ and npm

**Commands (from repository root):**
```powershell
# Development (hot reload)
npm run tauri:dev

# Build installers (NSIS .exe + MSI)
npm run desktop:build
```

**Output:** `desktop/src-tauri/target/release/bundle/nsis/NOXXIN AI_2.0.0_x64-setup.exe` and `.../msi/NOXXIN AI_2.0.0_x64.msi`

</details>

<details>
<summary><strong>Run Tests, Docker, Vercel & Architecture Docs</strong></summary>

**Root (TypeScript Core):**
```bash
npm run typecheck   # TypeScript strict check
npm run build       # Compile to dist/
npm test -- --run   # 48 test files, 491+ tests
```

**Desktop (React + Tauri):**
```bash
cd desktop
npm run typecheck
npm run test -- --run   # 9 test files, 91+ tests
npm run build
```

**Docker:**
```bash
docker build -t noxxin-ai .
docker run -p 4317:4317 -e NOX_DATA_DIR=/app/data noxxin-ai
```

**Architecture & Release Docs:**
- [docs/DESKTOP_ARCHITECTURE.md](docs/DESKTOP_ARCHITECTURE.md) — Full desktop architecture
- [docs/RELEASE_GUIDE.md](docs/RELEASE_GUIDE.md) — Signing, CI, VM QA checklist
- [CHANGELOG.md](CHANGELOG.md) — All release notes

</details>

---

## Safety Reminder

> **Never commit or share your API keys, `.env` files, or `data/` folder.** NOXXIN AI stores keys in your OS keyring — not in the code.

---

## Links

- **GitHub Repository:** [https://github.com/Noxxin-coder/Nox-AI](https://github.com/Noxxin-coder/Nox-AI)
- **Releases (Installers):** [https://github.com/Noxxin-coder/Nox-AI/releases](https://github.com/Noxxin-coder/Nox-AI/releases)
- **Online Demo:** [https://noxxin-ai.vercel.app/app](https://noxxin-ai.vercel.app/app)
- **Issues & Help:** [https://github.com/Noxxin-coder/Nox-AI/issues](https://github.com/Noxxin-coder/Nox-AI/issues)
- **Security:** security@noxxin.ai