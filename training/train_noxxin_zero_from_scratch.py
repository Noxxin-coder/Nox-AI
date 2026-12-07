#!/usr/bin/env python3
"""
NOXXIN-Zero — Experimental Pure PyTorch Decoder Transformer Trained From Random Weights.

Honest engineering note:
  This script demonstrates true sovereign from-scratch pretraining from randomly initialized
  weights (RoPE + RMSNorm + SwiGLU + Causal Attention). Training a competitive general-purpose
  assistant from zero weights requires hundreds of billions of clean tokens and large multi-GPU
  clusters. For practical custom models on consumer/workstation GPUs, prefer QLoRA fine-tuning
  with training/train_noxxin_core.py on an Apache-2.0/MIT base model.

Usage:
  python training/train_noxxin_zero_from_scratch.py \
    --corpus training/seed_noxxin_identity.jsonl \
    --output-dir ./exports/noxxin-zero \
    --steps 200 \
    --dim 256 --layers 4 --heads 4
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
from dataclasses import asdict, dataclass
from pathlib import Path

import torch
import torch.nn as nn
import torch.nn.functional as F


@dataclass
class NoxxinZeroConfig:
    vocab_size: int = 259  # 256 raw UTF-8 bytes + <bos>=256, <eos>=257, <pad>=258
    dim: int = 256
    n_layers: int = 4
    n_heads: int = 4
    max_seq_len: int = 512
    dropout: float = 0.05


class RMSNorm(nn.Module):
    def __init__(self, dim: int, eps: float = 1e-6) -> None:
        super().__init__()
        self.eps = eps
        self.weight = nn.Parameter(torch.ones(dim))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        rms = x.pow(2).mean(-1, keepdim=True)
        return x * torch.rsqrt(rms + self.eps) * self.weight


def precompute_rope(head_dim: int, max_seq_len: int, theta: float = 10000.0) -> tuple[torch.Tensor, torch.Tensor]:
    pos = torch.arange(max_seq_len, dtype=torch.float32)
    freqs = 1.0 / (theta ** (torch.arange(0, head_dim, 2, dtype=torch.float32) / head_dim))
    angles = torch.outer(pos, freqs)
    return torch.cos(angles), torch.sin(angles)


def apply_rope(x: torch.Tensor, cos: torch.Tensor, sin: torch.Tensor) -> torch.Tensor:
    # x: [B, H, T, D]
    seq_len = x.shape[2]
    cos_slice = cos[:seq_len].unsqueeze(0).unsqueeze(0)
    sin_slice = sin[:seq_len].unsqueeze(0).unsqueeze(0)
    x_even = x[..., 0::2]
    x_odd = x[..., 1::2]
    out_even = x_even * cos_slice - x_odd * sin_slice
    out_odd = x_even * sin_slice + x_odd * cos_slice
    return torch.stack((out_even, out_odd), dim=-1).flatten(-2)


class CausalSelfAttention(nn.Module):
    def __init__(self, cfg: NoxxinZeroConfig) -> None:
        super().__init__()
        assert cfg.dim % cfg.n_heads == 0, "dim must be divisible by n_heads"
        self.n_heads = cfg.n_heads
        self.head_dim = cfg.dim // cfg.n_heads
        self.qkv = nn.Linear(cfg.dim, 3 * cfg.dim, bias=False)
        self.proj = nn.Linear(cfg.dim, cfg.dim, bias=False)
        self.dropout = cfg.dropout
        cos, sin = precompute_rope(self.head_dim, cfg.max_seq_len)
        self.register_buffer("rope_cos", cos, persistent=False)
        self.register_buffer("rope_sin", sin, persistent=False)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        bsz, seq_len, dim = x.shape
        q, k, v = self.qkv(x).chunk(3, dim=-1)
        q = q.view(bsz, seq_len, self.n_heads, self.head_dim).transpose(1, 2)
        k = k.view(bsz, seq_len, self.n_heads, self.head_dim).transpose(1, 2)
        v = v.view(bsz, seq_len, self.n_heads, self.head_dim).transpose(1, 2)

        q = apply_rope(q, self.rope_cos, self.rope_sin)
        k = apply_rope(k, self.rope_cos, self.rope_sin)

        attn = F.scaled_dot_product_attention(
            q,
            k,
            v,
            dropout_p=self.dropout if self.training else 0.0,
            is_causal=True,
        )
        out = attn.transpose(1, 2).contiguous().view(bsz, seq_len, dim)
        return self.proj(out)


class SwiGLUMlp(nn.Module):
    def __init__(self, dim: int) -> None:
        super().__init__()
        hidden = int((dim * 8) / 3)
        hidden = ((hidden + 63) // 64) * 64
        self.gate = nn.Linear(dim, hidden, bias=False)
        self.up = nn.Linear(dim, hidden, bias=False)
        self.down = nn.Linear(hidden, dim, bias=False)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.down(F.silu(self.gate(x)) * self.up(x))


class TransformerBlock(nn.Module):
    def __init__(self, cfg: NoxxinZeroConfig) -> None:
        super().__init__()
        self.norm1 = RMSNorm(cfg.dim)
        self.attn = CausalSelfAttention(cfg)
        self.norm2 = RMSNorm(cfg.dim)
        self.mlp = SwiGLUMlp(cfg.dim)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = x + self.attn(self.norm1(x))
        x = x + self.mlp(self.norm2(x))
        return x


class NoxxinZeroTransformer(nn.Module):
    def __init__(self, cfg: NoxxinZeroConfig) -> None:
        super().__init__()
        self.cfg = cfg
        self.tok_emb = nn.Embedding(cfg.vocab_size, cfg.dim)
        self.blocks = nn.ModuleList([TransformerBlock(cfg) for _ in range(cfg.n_layers)])
        self.norm_f = RMSNorm(cfg.dim)
        self.lm_head = nn.Linear(cfg.dim, cfg.vocab_size, bias=False)
        self.lm_head.weight = self.tok_emb.weight  # weight tying
        self.apply(self._init_weights)

    @staticmethod
    def _init_weights(module: nn.Module) -> None:
        if isinstance(module, (nn.Linear, nn.Embedding)):
            nn.init.normal_(module.weight, mean=0.0, std=0.02)

    def forward(self, idx: torch.Tensor, targets: torch.Tensor | None = None) -> tuple[torch.Tensor, torch.Tensor | None]:
        x = self.tok_emb(idx)
        for block in self.blocks:
            x = block(x)
        logits = self.lm_head(self.norm_f(x))
        loss = None
        if targets is not None:
            loss = F.cross_entropy(logits.view(-1, logits.size(-1)), targets.view(-1), ignore_index=258)
        return logits, loss


def load_corpus_tokens(path: Path) -> torch.Tensor:
    text_chunks: list[str] = []
    if path.suffix.lower() == ".jsonl":
        for line in path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            obj = json.loads(line)
            if isinstance(obj.get("messages"), list):
                for msg in obj["messages"]:
                    text_chunks.append(f"<|im_start|>{msg['role']}\n{msg['content']}<|im_end|>\n")
            elif isinstance(obj.get("text"), str):
                text_chunks.append(obj["text"] + "\n")
    else:
        text_chunks.append(path.read_text(encoding="utf-8"))

    ids: list[int] = [256]
    for chunk in text_chunks:
        ids.extend(chunk.encode("utf-8", errors="replace"))
        ids.append(257)
    if len(ids) < 64:
        raise ValueError("Corpus is too small to construct training batches.")
    return torch.tensor(ids, dtype=torch.long)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Train experimental NOXXIN-Zero transformer from scratch.")
    parser.add_argument("--corpus", type=Path, default=Path("training/seed_noxxin_identity.jsonl"), help="Text or ChatML JSONL training corpus.")
    parser.add_argument("--output-dir", type=Path, default=Path("exports/noxxin-zero"), help="Directory for PyTorch checkpoints.")
    parser.add_argument("--steps", type=int, default=200, help="Optimization steps.")
    parser.add_argument("--batch-size", type=int, default=8, help="Batch size.")
    parser.add_argument("--seq-len", type=int, default=128, help="Context window per training sequence.")
    parser.add_argument("--dim", type=int, default=256, help="Model embedding dimension.")
    parser.add_argument("--layers", type=int, default=4, help="Number of Transformer blocks.")
    parser.add_argument("--heads", type=int, default=4, help="Number of attention heads.")
    parser.add_argument("--lr", type=float, default=3e-4, help="Peak learning rate.")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    tokens = load_corpus_tokens(args.corpus)
    seq_len = min(args.seq_len, len(tokens) - 2)
    cfg = NoxxinZeroConfig(dim=args.dim, n_layers=args.layers, n_heads=args.heads, max_seq_len=seq_len)

    model = NoxxinZeroTransformer(cfg).to(device)
    param_count = sum(p.numel() for p in model.parameters())
    print(f"[NOXXIN-Zero] Initialized {param_count:,} parameters from scratch on {device} ({len(tokens):,} tokens).")

    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=0.1)
    model.train()

    for step in range(1, args.steps + 1):
        starts = torch.randint(0, len(tokens) - seq_len - 1, (args.batch_size,))
        x = torch.stack([tokens[s : s + seq_len] for s in starts]).to(device)
        y = torch.stack([tokens[s + 1 : s + 1 + seq_len] for s in starts]).to(device)

        lr_factor = 0.1 + 0.9 * 0.5 * (1.0 + math.cos(math.pi * step / max(1, args.steps)))
        for group in optimizer.param_groups:
            group["lr"] = args.lr * lr_factor

        optimizer.zero_grad(set_to_none=True)
        _, loss = model(x, y)
        assert loss is not None
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        optimizer.step()

        if step == 1 or step % 25 == 0 or step == args.steps:
            print(f"[NOXXIN-Zero] step {step:>4}/{args.steps}  loss={loss.item():.4f}")

    args.output_dir.mkdir(parents=True, exist_ok=True)
    ckpt_path = args.output_dir / "noxxin-zero-latest.pt"
    torch.save({"config": asdict(cfg), "model_state_dict": model.state_dict()}, ckpt_path)
    sha = hashlib.sha256(ckpt_path.read_bytes()).hexdigest()
    (args.output_dir / "noxxin-zero-latest.pt.sha256").write_text(f"{sha}  {ckpt_path.name}\n", encoding="utf-8")
    print(f"[NOXXIN-Zero] Saved checkpoint: {ckpt_path} (sha256={sha[:16]}...)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
