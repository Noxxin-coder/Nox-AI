import type { IncomingMessage, ServerResponse } from 'node:http';
import { NoxServer } from './server.js';

export type VercelRequestHandler = (
  request: IncomingMessage,
  response: ServerResponse,
) => Promise<void>;

export interface VercelHandlerOptions {
  readonly dataDir?: string;
}

function resolveDataDir(explicit?: string): string | undefined {
  if (explicit) return explicit;
  if (process.env.NOX_DATA_DIR) return process.env.NOX_DATA_DIR;
  if (process.env.VERCEL === '1') return '/tmp/nox-data';
  return undefined;
}

/**
 * Creates a non-listening request handler backed by a NoxServer instance.
 * The server never binds a TCP port; requests are forwarded to the shared
 * internal handler. On Vercel the data directory defaults to /tmp/nox-data
 * because serverless filesystems are ephemeral.
 */
export function createVercelHandler(options: VercelHandlerOptions = {}): VercelRequestHandler {
  const dataDir = resolveDataDir(options.dataDir);
  const server = new NoxServer({
    ...(dataDir ? { dataDirectory: dataDir } : {}),
    port: 0,
  });
  return async (request, response) => {
    await server.handleNodeRequest(request, response);
  };
}

let cachedHandler: VercelRequestHandler | undefined;

/** Cached singleton handler so warm serverless instances reuse one backend. */
export function getVercelHandler(): VercelRequestHandler {
  if (!cachedHandler) {
    cachedHandler = createVercelHandler();
  }
  return cachedHandler;
}