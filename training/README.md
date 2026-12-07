# NOXXIN Model Factory & Sovereign Cloud Kit

Build, evaluate, and self-host your own private `NOXXIN-Core` models with zero third-party AI API dependencies.

## 1. Export Clean Training Data from NOXXIN Desktop

1. Open **Labs & Control → Model Factory**.
2. Review the PII & secret scrubbing guarantee (`Authorization: Bearer ...`, `sk-...`, `AIza...`, private keys, emails are replaced deterministically).
3. Explicitly check the **consent confirmation** box (`consentConfirmed: true` is mandatory; exports without consent fail with `400 CONSENT_REQUIRED`).
4. Save the exported `noxxin-training-chatml.jsonl` file.

Starter seed examples are included in [`seed_noxxin_identity.jsonl`](seed_noxxin_identity.jsonl) (26 Apache-2.0-friendly ChatML identity, coding, and security conversations).

## 2. Fine-Tune & Export GGUF (`NOXXIN-Core`)

Install Python dependencies on your training GPU box (Linux / WSL2 / CUDA recommended):

```bash
pip install unsloth datasets trl transformers accelerate bitsandbytes peft torch
```

Train with QLoRA (or `--mode grpo` for reinforcement reasoning) and auto-export `Q4_K_M` GGUF + `.sha256` sidecar:

```bash
python training/train_noxxin_core.py \
  --dataset training/seed_noxxin_identity.jsonl \
  --extra-dataset ./noxxin-training-chatml.jsonl \
  --base-model Qwen/Qwen2.5-3B-Instruct \
  --output-dir ./exports/noxxin-core-v1 \
  --quantization q4_k_m \
  --mode sft
```

Validate dataset parsing locally without GPU using `--dry-run`:

```bash
python training/train_noxxin_core.py --dataset training/seed_noxxin_identity.jsonl --dry-run
```

## 3. Experimental From-Scratch Transformer (`NOXXIN-Zero`)

To train a miniature RoPE + RMSNorm + SwiGLU decoder-only transformer directly from randomly initialized PyTorch weights:

```bash
python training/train_noxxin_zero_from_scratch.py \
  --corpus training/seed_noxxin_identity.jsonl \
  --output-dir ./exports/noxxin-zero \
  --steps 200
```

> Note: Training competitive general-purpose reasoning from scratch requires massive pretraining corpora and GPU clusters. Use `train_noxxin_core.py` for practical custom models.

## 4. Run the Labs Quality & Safety Evaluation Gate

Start your newly exported model locally in `llama-server` (or vLLM) and run the evaluation gate:

```bash
python training/evaluate_noxxin_core.py \
  --base-url http://127.0.0.1:8080 \
  --model noxxin-core-v1 \
  --min-pass-rate 0.8
```

## 5. Import into NOXXIN Desktop OR Host on Sovereign Cloud

- **Local Desktop (Zero Internet Required):** Open **Models & Hardware → Import Local .gguf** and point to `./exports/noxxin-core-v1/gguf/*.gguf`.
- **Self-Hosted GPU Cloud (`noxxin-cloud`):**
  1. Generate a strong secret token: `openssl rand -hex 32`
  2. Export `VLLM_API_KEY` in `training/.env` (never commit `.env`!)
  3. Launch vLLM behind TLS (`127.0.0.1:8000` bound by default):
     ```bash
     docker compose -f training/docker-compose.vllm.yml up -d
     ```
  4. Configure NOXXIN AI with:
     ```env
     NOX_SOVEREIGN_CLOUD_URL=https://your-gpu-host.example.com
     NOX_SOVEREIGN_CLOUD_KEY=<your VLLM_API_KEY>
     NOX_SOVEREIGN_CLOUD_MODEL=noxxin-core-cloud
     ```
  5. Note: In **Local Only** (`privacyMode: "local"`), `noxxin-cloud` is strictly blocked with zero outbound requests. Switch to **Hybrid** or **Cloud** mode when you want to use your self-hosted GPU cluster.
