# Nox-AI Deployment Guide

## 1. Local Laptop Dev (offline, GPU)

Run Ollama or LM Studio locally with a small quantised model. All data stays on disk.

```env
NODE_ENV=development
NOX_PROVIDER=ollama
NOX_BASE_URL=http://localhost:11434
NOX_MODEL=llama3.1
NOX_DATA_DIR=./.nox-data
NOX_AUTH_MODE=local
NOX_STRICT_PROD=false
```

Start: `npm run build && npm start`

## 2. Hybrid Local/Cloud API

Use an OpenAI-compatible LLM with optional search, embeddings, and Studio adapters.

```env
NODE_ENV=production
NOX_PROVIDER=openai
NOX_BASE_URL=https://api.openai.com
NOX_MODEL=gpt-4o
NOX_API_KEY=sk-...
NOX_DATA_DIR=/var/lib/nox-ai
NOX_AUTH_MODE=token
NOX_API_TOKENS=client-token-1:alice,client-token-2:bob
NOX_ADMIN_TOKENS=admin-token-1:operator
BRAVE_SEARCH_API_KEY=...
NOX_EMBEDDING_BASE_URL=https://api.openai.com
NOX_EMBEDDING_MODEL=text-embedding-3-small
NOX_IMAGE_BASE_URL=https://api.openai.com
NOX_IMAGE_MODEL=dall-e-3
NOX_AUDIO_BASE_URL=https://api.openai.com
NOX_VIDEO_BASE_URL=https://api.openai.com
NOX_3D_BASE_URL=https://api.openai.com
```

## 3. Public Docker + Reverse-Proxy TLS

Use `NOX_STRICT_PROD=true` to fail fast on misconfiguration.

```env
NODE_ENV=production
NOX_STRICT_PROD=true
NOX_AUTH_MODE=token
NOX_API_TOKENS=client-token-1:alice
NOX_ADMIN_TOKENS=admin-token-1:operator
NOX_TRUST_PROXY=true
NOX_CORS_ORIGINS=https://nox.example.com
NOX_DAILY_QUOTA_UNITS=1000
NOX_DATA_DIR=/app/data
NOX_SHUTDOWN_TIMEOUT_MS=15000
```

```bash
docker compose up -d
```

Put a reverse proxy (Caddy, nginx, Traefik) in front for TLS termination.
Set `NOX_TRUST_PROXY=true` only when behind a trusted proxy.

### Egress / DNS Rebinding Note

Nox-AI's `safeBinaryFetch` validates DNS per-hop and blocks private IPs. In
containers, configure an egress proxy or firewall to restrict outbound traffic
to approved provider endpoints to mitigate TOCTOU DNS rebinding.

### Backups

`NOX_DATA_DIR` contains memory, audit logs, quotas, evolution registry, and
Studio assets. Back up this volume regularly (`docker run --rm -v nox_data:/data -v $(pwd):/backup alpine tar czf /backup/nox-backup.tgz -C /data .`).

## 4. Vercel Deployment

NOXXIN AI ships with a dedicated landing site (`src/web/landing.html`), the
workspace at `/app`, and a serverless request adapter (`src/vercel_handler.ts`
+ `api/index.js`). `vercel.json` builds with `npm run build`, serves the static
site from `public/`, and routes `/api/*`, `/v1/*`, `/healthz`, and `/readyz` to
the serverless function (with `dist/**` and `skills/**` bundled).

### Mode 1 — 100% Vercel serverless (zero infrastructure)

Import the repository into Vercel and deploy. No backend to manage.

- Storage is ephemeral: the function defaults `NOX_DATA_DIR` to `/tmp/nox-data`
  when `process.env.VERCEL === "1"`, and `/api/v1/platform/status` reports
  `ephemeralStorage: true` so the UI shows a "Serverless mode · ephemeral
  storage" pill. Memory, audit logs, and Studio assets reset on cold starts.
- Configure provider keys as Vercel environment variables (for example
  `NOX_PROVIDER`, `NOX_BASE_URL`, `NOX_MODEL`, `NOX_API_KEY`,
  `NOX_GEMINI_API_KEY`, `NOX_ANTHROPIC_API_KEY`). Keys are never written to the
  client or disk.

### Mode 2 — Vercel frontend + persistent Docker backend

Keep the Vercel landing site and `/app` frontend, but point the workspace at a
persistent backend (Railway/Render/Fly.io) running the Docker image with a
durable `NOX_DATA_DIR` volume.

- Set `window.__NOX_API_BASE__` to the backend's `https:` origin (validated by
  `isSafeHttpUrl`, in-memory only) so `/app` calls the split backend instead of
  same-origin serverless.
- On the backend, use the token auth + operator RBAC recipe from section 3 and
  provide `NOX_CORS_ORIGINS` for the Vercel domain.

### Local preview of the site routes

`npm run build` then `npm start`, and open `/` (workspace), `/app` (workspace),
or `/site` (landing page). `GET /` continues to serve the workspace unchanged.