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
 * Graceful shutdown:
 * - SIGTERM / SIGINT always trigger graceful shutdown.
 * - On Windows, `Child::kill()` does not send POSIX SIGTERM. When the Rust
 *   host sets NOX_SIDECAR_STDIN_SHUTDOWN=1 and spawns with piped stdin,
 *   dropping the stdin handle (closing the pipe) emits an "end" event here,
 *   which triggers the same graceful shutdown path with exit code 0.
 * - NOX_SIDECAR_STDIN_SHUTDOWN is opt-in so manual terminal runs don't exit
 *   prematurely when stdin is closed/EOF.
 */

import { NoxServer } from './server.js';

const DATA_DIR = process.env.NOX_DATA_DIR;
const PORT = Number(process.env.NOX_PORT ?? 0);
const HOST = process.env.NOX_HOST ?? '127.0.0.1';
const STDIN_SHUTDOWN = process.env.NOX_SIDECAR_STDIN_SHUTDOWN === '1';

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

  const shutdown = async (reason: string): Promise<void> => {
    console.log(`Nox AI sidecar ${reason}, shutting down…`);
    try {
      await server.gracefulShutdown();
      await server.stop();
    } catch (error) {
      console.error(`Nox AI sidecar shutdown failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    process.exit(0);
  };

  process.once('SIGTERM', () => void shutdown('received SIGTERM'));
  process.once('SIGINT', () => void shutdown('received SIGINT'));

  // Windows-safe stdin EOF shutdown (opt-in via NOX_SIDECAR_STDIN_SHUTDOWN=1).
  if (STDIN_SHUTDOWN && process.stdin) {
    process.stdin.resume();
    process.stdin.on('end', () => void shutdown('stdin EOF'));
    process.stdin.on('close', () => void shutdown('stdin closed'));
  }
}

main().catch((error: unknown) => {
  console.error(
    `Nox AI sidecar failed to start: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
});
