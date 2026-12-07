#!/usr/bin/env python3
"""
NOXXIN-Core Model Factory — Sovereign QLoRA / GRPO Fine-Tuning & GGUF Exporter.

Fine-tunes a commercial-safe Apache-2.0 / MIT base model (default: Qwen/Qwen2.5-3B-Instruct)
on ChatML JSONL datasets (including training/seed_noxxin_identity.jsonl and consent-exported
NOXXIN Labs JSONL), saves LoRA + merged HuggingFace weights, converts & quantizes to GGUF
(via Unsloth native GGUF export with llama.cpp CLI fallback), and writes a .sha256 digest.

Usage:
  python training/train_noxxin_core.py \
    --dataset training/seed_noxxin_identity.jsonl \
    --extra-dataset ./my_labs_export.jsonl \
    --base-model Qwen/Qwen2.5-3B-Instruct \
    --output-dir ./exports/noxxin-core-v1 \
    --quantization q4_k_m \
    --mode sft
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any


def compute_sha256(file_path: Path) -> str:
    digest = hashlib.sha256()
    with file_path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def write_sha256_sidecar(gguf_path: Path) -> Path:
    sha = compute_sha256(gguf_path)
    sidecar = gguf_path.with_suffix(gguf_path.suffix + ".sha256")
    sidecar.write_text(f"{sha}  {gguf_path.name}\n", encoding="utf-8")
    return sidecar


def load_chatml_records(paths: list[Path]) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    for path in paths:
        if not path.is_file():
            raise FileNotFoundError(f"Dataset file not found: {path}")
        with path.open("r", encoding="utf-8") as handle:
            for line_num, raw in enumerate(handle, start=1):
                stripped = raw.strip()
                if not stripped:
                    continue
                obj = json.loads(stripped)
                messages = obj.get("messages")
                if not isinstance(messages, list) or len(messages) == 0:
                    raise ValueError(f"{path}:{line_num}: expected non-empty 'messages' list")
                for msg in messages:
                    if not isinstance(msg, dict) or "role" not in msg or "content" not in msg:
                        raise ValueError(f"{path}:{line_num}: each message requires 'role' and 'content'")
                records.append({"messages": messages})
    if not records:
        raise ValueError("Loaded dataset contains 0 valid ChatML records.")
    return records


def format_chatml(tokenizer: Any, record: dict[str, Any]) -> str:
    if hasattr(tokenizer, "apply_chat_template"):
        try:
            return tokenizer.apply_chat_template(
                record["messages"],
                tokenize=False,
                add_generation_prompt=False,
            )
        except Exception:
            pass
    parts: list[str] = []
    for msg in record["messages"]:
        parts.append(f"<|im_start|>{msg['role']}\n{msg['content']}<|im_end|>")
    return "\n".join(parts)


def convert_with_llamacpp_fallback(
    merged_hf_dir: Path,
    gguf_out_dir: Path,
    quantization: str,
    llama_cpp_dir: Path | None,
) -> Path:
    gguf_out_dir.mkdir(parents=True, exist_ok=True)
    convert_script = None
    candidates = [
        llama_cpp_dir / "convert_hf_to_gguf.py" if llama_cpp_dir else None,
        Path(os.environ.get("LLAMA_CPP_DIR", "")) / "convert_hf_to_gguf.py"
        if os.environ.get("LLAMA_CPP_DIR")
        else None,
        Path("./llama.cpp/convert_hf_to_gguf.py"),
    ]
    for candidate in candidates:
        if candidate and candidate.is_file():
            convert_script = candidate
            break

    if convert_script is None:
        raise RuntimeError(
            "Unable to locate llama.cpp convert_hf_to_gguf.py. "
            "Pass --llama-cpp-dir or set LLAMA_CPP_DIR, or install Unsloth GGUF export support."
        )

    f16_gguf = gguf_out_dir / "noxxin-core-f16.gguf"
    subprocess.run(
        [sys.executable, str(convert_script), str(merged_hf_dir), "--outfile", str(f16_gguf), "--outtype", "f16"],
        check=True,
        shell=False,
    )

    quant_method = quantization.lower()
    if quant_method in {"f16", "fp16", "f32"}:
        final_gguf = gguf_out_dir / f"noxxin-core-{quant_method}.gguf"
        if f16_gguf != final_gguf:
            shutil.move(str(f16_gguf), str(final_gguf))
        return final_gguf

    quantize_bin = shutil.which("llama-quantize")
    if quantize_bin is None and llama_cpp_dir is not None:
        for name in ("llama-quantize.exe", "llama-quantize", "build/bin/llama-quantize", "build/bin/llama-quantize.exe"):
            probe = llama_cpp_dir / name
            if probe.is_file():
                quantize_bin = str(probe)
                break

    if not quantize_bin:
        print(
            f"[WARN] llama-quantize binary not found; keeping unquantized {f16_gguf.name}.",
            file=sys.stderr,
        )
        return f16_gguf

    quant_upper = quantization.upper()
    final_gguf = gguf_out_dir / f"noxxin-core-{quant_method}.gguf"
    subprocess.run(
        [quantize_bin, str(f16_gguf), str(final_gguf), quant_upper],
        check=True,
        shell=False,
    )
    f16_gguf.unlink(missing_ok=True)
    return final_gguf


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Train and quantize NOXXIN-Core GGUF with QLoRA/GRPO.")
    parser.add_argument("--dataset", type=Path, default=Path("training/seed_noxxin_identity.jsonl"), help="Primary ChatML JSONL path.")
    parser.add_argument("--extra-dataset", type=Path, action="append", default=[], help="Optional extra ChatML JSONL path(s) exported from NOXXIN Labs.")
    parser.add_argument("--base-model", type=str, default="Qwen/Qwen2.5-3B-Instruct", help="Apache-2.0/MIT base model ID or local path.")
    parser.add_argument("--output-dir", type=Path, default=Path("exports/noxxin-core-v1"), help="Output directory for checkpoints and GGUF.")
    parser.add_argument("--mode", choices=["sft", "grpo"], default="sft", help="Training objective: supervised fine-tuning (sft) or GRPO reinforcement.")
    parser.add_argument("--quantization", type=str, default="q4_k_m", help="GGUF quantization method (e.g., q4_k_m, q5_k_m, q8_0, f16).")
    parser.add_argument("--epochs", type=float, default=2.0, help="Number of training epochs.")
    parser.add_argument("--batch-size", type=int, default=2, help="Per-device batch size.")
    parser.add_argument("--grad-accum", type=int, default=4, help="Gradient accumulation steps.")
    parser.add_argument("--lr", type=float, default=2e-4, help="Learning rate.")
    parser.add_argument("--lora-r", type=int, default=16, help="LoRA rank.")
    parser.add_argument("--lora-alpha", type=int, default=16, help="LoRA alpha.")
    parser.add_argument("--max-seq-length", type=int, default=4096, help="Maximum sequence length.")
    parser.add_argument("--llama-cpp-dir", type=Path, default=None, help="Optional path to llama.cpp checkout for fallback conversion.")
    parser.add_argument("--dry-run", action="store_true", help="Validate dataset formatting and config without allocating GPU memory.")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    dataset_paths = [args.dataset, *args.extra_dataset]
    records = load_chatml_records(dataset_paths)
    print(f"[NOXXIN Model Factory] Loaded {len(records)} ChatML records from {len(dataset_paths)} file(s).")

    if args.dry_run:
        print(f"[NOXXIN Model Factory] Dry run passed. Base model={args.base_model}, mode={args.mode}, quant={args.quantization}")
        return 0

    try:
        import torch  # type: ignore
        from datasets import Dataset  # type: ignore
        from transformers import TrainingArguments  # type: ignore
    except ImportError as exc:
        print(
            f"[ERROR] Missing training dependencies ({exc}). Install with:\n"
            "  pip install unsloth datasets trl transformers accelerate bitsandbytes peft torch",
            file=sys.stderr,
        )
        return 2

    args.output_dir.mkdir(parents=True, exist_ok=True)
    merged_dir = args.output_dir / "merged-hf"
    gguf_dir = args.output_dir / "gguf"

    use_unsloth = False
    model: Any = None
    tokenizer: Any = None

    try:
        from unsloth import FastLanguageModel  # type: ignore

        model, tokenizer = FastLanguageModel.from_pretrained(
            model_name=args.base_model,
            max_seq_length=args.max_seq_length,
            dtype=None,
            load_in_4bit=True,
        )
        model = FastLanguageModel.get_peft_model(
            model,
            r=args.lora_r,
            target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
            lora_alpha=args.lora_alpha,
            lora_dropout=0,
            bias="none",
            use_gradient_checkpointing="unsloth",
        )
        use_unsloth = True
        print("[NOXXIN Model Factory] Initialized Unsloth 4-bit QLoRA pipeline.")
    except ImportError:
        from peft import LoraConfig, get_peft_model  # type: ignore
        from transformers import AutoModelForCausalLM, AutoTokenizer  # type: ignore

        print("[NOXXIN Model Factory] Unsloth unavailable; falling back to Transformers + PEFT.")
        tokenizer = AutoTokenizer.from_pretrained(args.base_model)
        if tokenizer.pad_token is None:
            tokenizer.pad_token = tokenizer.eos_token
        dtype = torch.bfloat16 if torch.cuda.is_available() else torch.float32
        model = AutoModelForCausalLM.from_pretrained(args.base_model, torch_dtype=dtype, device_map="auto")
        lora_cfg = LoraConfig(
            r=args.lora_r,
            lora_alpha=args.lora_alpha,
            target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
            lora_dropout=0.05,
            bias="none",
            task_type="CAUSAL_LM",
        )
        model = get_peft_model(model, lora_cfg)

    formatted = [{"text": format_chatml(tokenizer, rec), "prompt": rec["messages"][-2]["content"] if len(rec["messages"]) >= 2 else ""} for rec in records]
    hf_dataset = Dataset.from_list(formatted)

    if args.mode == "grpo":
        try:
            from trl import GRPOConfig, GRPOTrainer  # type: ignore

            def concise_sovereign_reward(completions: list[str], **_: Any) -> list[float]:
                scores: list[float] = []
                for text in completions:
                    score = 0.0
                    if 20 <= len(text.strip()) <= 2400:
                        score += 0.5
                    if "API key" not in text or "zero" in text.lower() or "never" in text.lower():
                        score += 0.5
                    scores.append(score)
                return scores

            grpo_args = GRPOConfig(
                output_dir=str(args.output_dir / "checkpoints"),
                per_device_train_batch_size=args.batch_size,
                gradient_accumulation_steps=args.grad_accum,
                learning_rate=args.lr,
                num_train_epochs=args.epochs,
                logging_steps=5,
                save_strategy="no",
                report_to="none",
            )
            trainer = GRPOTrainer(
                model=model,
                processing_class=tokenizer,
                reward_funcs=[concise_sovereign_reward],
                args=grpo_args,
                train_dataset=hf_dataset,
            )
            trainer.train()
        except ImportError as exc:
            raise RuntimeError(f"GRPO mode requires trl>=0.12 with GRPOTrainer: {exc}") from exc
    else:
        from trl import SFTTrainer  # type: ignore

        sft_args = TrainingArguments(
            output_dir=str(args.output_dir / "checkpoints"),
            per_device_train_batch_size=args.batch_size,
            gradient_accumulation_steps=args.grad_accum,
            learning_rate=args.lr,
            num_train_epochs=args.epochs,
            bf16=torch.cuda.is_available() and torch.cuda.is_bf16_supported(),
            fp16=torch.cuda.is_available() and not torch.cuda.is_bf16_supported(),
            logging_steps=5,
            save_strategy="no",
            report_to="none",
        )
        trainer = SFTTrainer(
            model=model,
            tokenizer=tokenizer,
            train_dataset=hf_dataset,
            dataset_text_field="text",
            max_seq_length=args.max_seq_length,
            args=sft_args,
        )
        trainer.train()

    gguf_file: Path | None = None
    if use_unsloth:
        try:
            print(f"[NOXXIN Model Factory] Exporting GGUF ({args.quantization}) via Unsloth...")
            model.save_pretrained_gguf(str(gguf_dir), tokenizer, quantization_method=args.quantization)
            candidates = sorted(gguf_dir.glob("*.gguf"), key=lambda p: p.stat().st_mtime, reverse=True)
            if candidates:
                gguf_file = candidates[0]
        except Exception as exc:
            print(f"[WARN] Unsloth GGUF export failed ({exc}); using llama.cpp fallback.", file=sys.stderr)

    if gguf_file is None:
        merged = model.merge_and_unload() if hasattr(model, "merge_and_unload") else model
        merged_dir.mkdir(parents=True, exist_ok=True)
        merged.save_pretrained(str(merged_dir), safe_serialization=True)
        tokenizer.save_pretrained(str(merged_dir))
        gguf_file = convert_with_llamacpp_fallback(merged_dir, gguf_dir, args.quantization, args.llama_cpp_dir)

    sidecar = write_sha256_sidecar(gguf_file)
    print(f"[NOXXIN Model Factory] Done! GGUF ready: {gguf_file}")
    print(f"[NOXXIN Model Factory] SHA-256 sidecar: {sidecar}")
    print("[NOXXIN Model Factory] Next: evaluate with training/evaluate_noxxin_core.py, then import the .gguf inside NOXXIN Desktop -> Models & Hardware.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
