#!/usr/bin/env node
/**
 * src/sidecar.ts — Minimal entry point for the NOXXIN AI managed sidecar.
 *
 * Launches the shared `NoxServer` HTTP class directly (not the CLI) bound
 * strictly to `127.0.0.1` on an OS-assigned ephemeral port (`NOX_PORT=0`),
 * with `skipBrowserGuard: true` so the trusted Tauri WebView can call the
 * loopback API directly with auth headers (zero CORS friction).
 *
 * The Tauri Rust host spawns `node dist/src/sidecar.js` as a child process,
 * passing all secrets and config via child-process environment variables only
 * (never CLI args or disk). After `start()` the server writes
 * `backend-instance.json` ({ pid, port, token }) into `NOX_DATA_DIR`, which
 * the Rust host reads to discover the bound port and session token.
 *
 * SIGTERM/SIGINT trigger graceful shutdown so zero orphaned node.exe
 * processes remain after the desktop app exits.
 */

import { NoxServer } from './server.js';

const DATA_DIR = process.env.NOX_DATA_DIR;
const PORT = Number(process.env.NOX_PORT ?? 0);
const HOST = process.env.NOX_HOST ?? '127.0.0.1';

async function main(): Promise<void> {
  const server = new NoxServer({
    dataDirectory: DATA_DIR,
    port: PORT,
    host: HOST,
    skipBrowserGuard: true,
    serverlessSync: false,
  });

  await server.start();
  const { host, port } = server.address;
  console.log(
    `Nox AI sidecar listening at http://${host}:${port} (pid ${process.pid})`,
  );

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    console.log(`Nox AI sidecar received ${signal}, shutting down…`);
    try {
      await server.gracefulShutdown();
      await server.stop();
    } catch (error) {
      console.error(`Nox AI sidecar shutdown failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    process.exit(0);
  };

  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((error: unknown) => {
  console.error(
    `Nox AI sidecar failed to start: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
});
