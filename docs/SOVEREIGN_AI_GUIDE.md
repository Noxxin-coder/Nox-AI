# NOXXIN AI v2.1.0 — Sovereign Local AI Guide

NOXXIN AI Sovereign Edition lets you run chat, code assistance, semantic memory, research, multimodal creation, and custom model training **100% locally on your own hardware with zero external AI API keys**.

---

## 1. Zero-API-Key 1-Click Onboarding Wizard

On first launch, NOXXIN AI automatically detects your CPU, RAM, disk space, and GPU VRAM, then opens the **1-Click Sovereign Setup Wizard** (`SovereignOnboardingModal`):

1. **Hardware Fit Check:** Displays detected hardware (e.g., NVIDIA CUDA / Apple Metal / CPU fallback) and recommends an **Apache-2.0 / MIT** licensed GGUF bundle sized to your machine.
2. **Download & Start (1-Click Setup):** Downloads the managed `llama-server` engine (SHA-256 verified) and your selected GGUF model, then boots `noxxin-native` bound strictly to `127.0.0.1` on an ephemeral port (`POST /api/v1/sovereign/setup`).
3. **Bring Your Own `.gguf`:** Already have a local `.gguf` file? Click **Import Local .gguf** and NOXXIN validates the GGUF magic header (`GGUF`), registers it in the Model Hub (`POST /api/v1/sovereign/models/import`), and launches it locally.
4. **Auto-Resume:** On subsequent launches, if a previously active model is still installed locally, `SovereignEngine` can resume it seamlessly without extra setup steps.
5. **Skip Option:** Click **Use Offline Tools Only** anytime to use offline Document Studio, SQLite Memory, CSV/JSON Data Analyzer, and Labs Dry-Run Evals before installing a model.

---

## 2. Sovereign Engine, Model Hub & Embeddings

Manage all local models in **Command → Models & Hardware** (or `Ctrl+K` → *Open Models & Hardware*):

| Component | Purpose | Location / API |
|---|---|---|
| **Managed Binaries (`BinaryManager`)** | Resolves `NOX_*_BIN`, managed binary directory, or `PATH` for `llama-server`, `whisper-cli`, `piper`, `sd-server`, `blender` with SHA-256 checks | `/api/v1/sovereign/status`, `/api/v1/sovereign/binaries/download` |
| **Model Hub (`ModelHub`)** | Curated commercial-safe Apache-2.0 / MIT catalog + custom local `.gguf` importer with GGUF magic-byte validation | `/api/v1/sovereign/catalog`, `/api/v1/sovereign/models/*` |
| **Sovereign Engine (`SovereignEngine`)** | Starts/stops local `llama-server` strictly on `127.0.0.1` using `execFile`/`spawn` without shell interpolation | `/api/v1/sovereign/models/start`, `/api/v1/sovereign/models/stop` |
| **NOXXIN Core Identity (`noxxin_identity.ts`)** | Injects the consistent `NOXXIN-Core` system identity once without duplicating caller prompts | Applied automatically in `CoreRouter` |
| **Sovereign Embeddings (`SovereignEmbeddings`)** | Local vector embeddings via loopback `llama-server` / Ollama stored in `memory_items.embedding` and ranked via cosine + BM25 RRF fusion | Enabled in Memory v2 & Hybrid RAG |

---

## 3. Privacy Modes (`Local` | `Hybrid` | `Cloud`)

Switch modes in Settings (`Ctrl+,`) or the **Command Palette** (`Ctrl+K`):

- **Local Only (`privacyMode: "local"`):** **Fail-closed privacy gate.** Only loopback adapters (`noxxin-native`, local Ollama, local `llama.cpp`, loopback Studio workers) are permitted. All cloud providers (`gemini`, `anthropic`, `noxxin-cloud`, cloud Studio endpoints) are blocked with HTTP `403` (`PRIVACY_POLICY_BLOCKED` / `PRIVACY_POLICY_VIOLATION`) and `0` outbound requests.
- **Hybrid (`privacyMode: "hybrid"`):** Prefers local sovereign models; permits configured cloud adapters or your self-hosted GPU cluster (`noxxin-cloud`) when needed.
- **Cloud (`privacyMode: "cloud"`):** Uses configured cloud or self-hosted endpoints subject to FinOps daily/monthly USD caps.

---

## 4. Sovereign Multimodal Studio (`Ctrl+4`)

Studio renders **honest mode badges** for all 5 media adapters so you always see what runs offline vs. what requires an external worker:

| Badge | Meaning |
|---|---|
| **Offline Native** | Works 100% locally out of the box (e.g., Markdown, sandboxed HTML, plain text documents) |
| **Sovereign Local** | Connected to a local loopback worker (`sd-server`, `whisper-cli`, `piper`, `blender`) validated by `assertLoopbackWorkerUrl` |
| **Cloud API** | Configured via cloud API key; automatically blocked when **Local Only** mode is active |
| **Not Running** | Adapter not yet started — shows an inline setup hint and fails cleanly rather than faking outputs |

---

## 5. Labs Model Factory & Self-Hosted `noxxin-cloud`

1. **Export Consent-Gated Training Data:** Open **Labs & Control (`Ctrl+7`) → Model Factory**. The export button stays disabled until you explicitly check the consent confirmation box. Every export deterministically scrubs API keys, Bearer tokens, private keys, and emails (`redactedCount` reported) before writing ChatML `.jsonl`.
2. **Fine-Tune Your Own `NOXXIN-Core`:** Run [`training/train_noxxin_core.py`](../training/train_noxxin_core.py) (`--mode sft` or `--mode grpo`) and verify quality/safety with [`training/evaluate_noxxin_core.py`](../training/evaluate_noxxin_core.py). See [`training/README.md`](../training/README.md).
3. **Self-Host on Your Own GPU Cluster (`noxxin-cloud`):** Launch [`training/docker-compose.vllm.yml`](../training/docker-compose.vllm.yml) on your own server behind TLS with `VLLM_API_KEY`, then configure `NOX_SOVEREIGN_CLOUD_URL`, `NOX_SOVEREIGN_CLOUD_KEY`, and `NOX_SOVEREIGN_CLOUD_MODEL`. Keep `privacyMode` in `hybrid` or `cloud` when targeting `noxxin-cloud`.
