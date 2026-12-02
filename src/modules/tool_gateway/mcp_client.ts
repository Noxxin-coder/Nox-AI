import { randomUUID } from 'node:crypto';
import type { SqliteDriver } from '../memory_system/sqlite_driver.js';
import { validateSurfaceUrl } from '../security_guard/url_validator.js';
import { SecurityError } from '../security_guard/errors.js';
import { PermissionRequiredError } from './errors.js';
import { isLoopbackHostname } from '../local_models/hardware_profiler.js';

export interface McpServerRecord {
  readonly id: string;
  readonly userId: string;
  readonly name: string;
  readonly url: string;
  readonly allowedTools: readonly string[];
  readonly enabled: boolean;
  readonly createdAt: string;
}

export interface McpDiscoveredTool {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: Record<string, unknown>;
}

export interface McpJsonRpcResponse {
  readonly jsonrpc: '2.0';
  readonly id: string | number;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

export type McpTransport = (url: string, body: Record<string, unknown>) => Promise<McpJsonRpcResponse>;

export interface McpClientManagerOptions {
  readonly driver?: SqliteDriver;
  readonly transport?: McpTransport;
  readonly allowLocalLoopback?: boolean;
  readonly now?: () => Date;
}

function defaultMcpTransport(allowLocalLoopback: boolean): McpTransport {
  return async (url: string, body: Record<string, unknown>): Promise<McpJsonRpcResponse> => {
    assertMcpServerUrl(url, allowLocalLoopback);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`MCP server responded with HTTP ${res.status}.`);
    }
    return (await res.json()) as McpJsonRpcResponse;
  };
}

/**
 * Validates an MCP Streamable HTTP endpoint URL. Allows public HTTPS URLs
 * (validated via `validateSurfaceUrl`) and optionally loopback HTTP URLs
 * (`127.0.0.1` / `localhost` / `::1`) for local developer MCP servers.
 */
export function assertMcpServerUrl(rawUrl: string, allowLocalLoopback = true): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SecurityError('Invalid MCP server URL.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new SecurityError(`Unsupported MCP URL scheme "${parsed.protocol}".`);
  }
  if (parsed.username || parsed.password) {
    throw new SecurityError('Credentials must not be embedded in MCP URLs.');
  }
  if (allowLocalLoopback && isLoopbackHostname(parsed.hostname)) {
    return parsed;
  }
  const check = validateSurfaceUrl(rawUrl, { allowHttp: false });
  if (!check.ok || !check.url) {
    throw new SecurityError(check.reason ?? 'MCP server URL rejected by SSRF guard.');
  }
  return check.url;
}

export class McpClientManager {
  private readonly driver: SqliteDriver | undefined;
  private readonly transport: McpTransport;
  private readonly allowLocalLoopback: boolean;
  private readonly now: () => Date;
  private readonly memServers = new Map<string, McpServerRecord>();
  private opened = false;

  constructor(options: McpClientManagerOptions = {}) {
    this.driver = options.driver;
    this.allowLocalLoopback = options.allowLocalLoopback ?? true;
    this.transport = options.transport ?? defaultMcpTransport(this.allowLocalLoopback);
    this.now = options.now ?? (() => new Date());
  }

  open(): void {
    if (this.opened) return;
    if (this.driver) {
      this.driver.exec(`
        CREATE TABLE IF NOT EXISTS mcp_servers (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          url TEXT NOT NULL,
          allowed_tools_json TEXT NOT NULL DEFAULT '[]',
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_mcp_servers_user ON mcp_servers (user_id, created_at DESC);
      `);
    }
    this.opened = true;
  }

  close(): void {
    this.opened = false;
  }

  registerServer(
    userId: string,
    input: { name: string; url: string; allowedTools?: readonly string[] },
  ): McpServerRecord {
    this.open();
    const name = input.name.trim();
    if (!name) throw new Error('MCP server name is required.');
    assertMcpServerUrl(input.url.trim(), this.allowLocalLoopback);
    const allowedTools = (input.allowedTools ?? []).map((t) => t.trim()).filter((t) => t.length > 0);
    const record: McpServerRecord = {
      id: randomUUID(),
      userId,
      name,
      url: input.url.trim(),
      allowedTools,
      enabled: true,
      createdAt: this.now().toISOString(),
    };
    if (this.driver) {
      this.driver.run(
        `INSERT INTO mcp_servers (id, user_id, name, url, allowed_tools_json, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [record.id, record.userId, record.name, record.url, JSON.stringify(record.allowedTools), 1, record.createdAt],
      );
    } else {
      this.memServers.set(record.id, record);
    }
    return record;
  }

  listServers(userId: string): McpServerRecord[] {
    this.open();
    if (this.driver) {
      const rows = this.driver.all<Record<string, unknown>>(
        `SELECT * FROM mcp_servers WHERE user_id = ? ORDER BY created_at DESC`,
        [userId],
      );
      return rows.map((r) => this.rowToServer(r));
    }
    return Array.from(this.memServers.values()).filter((s) => s.userId === userId);
  }

  getServer(userId: string, serverId: string): McpServerRecord | undefined {
    this.open();
    if (this.driver) {
      const row = this.driver.get<Record<string, unknown>>(
        `SELECT * FROM mcp_servers WHERE id = ? AND user_id = ? LIMIT 1`,
        [serverId, userId],
      );
      return row ? this.rowToServer(row) : undefined;
    }
    const existing = this.memServers.get(serverId);
    return existing && existing.userId === userId ? existing : undefined;
  }

  deleteServer(userId: string, serverId: string): boolean {
    this.open();
    if (this.driver) {
      const info = this.driver.run(`DELETE FROM mcp_servers WHERE id = ? AND user_id = ?`, [serverId, userId]);
      return info.changes > 0;
    }
    const existing = this.memServers.get(serverId);
    if (!existing || existing.userId !== userId) return false;
    this.memServers.delete(serverId);
    return true;
  }

  async initializeAndListTools(userId: string, serverId: string): Promise<{
    serverInfo: unknown;
    tools: McpDiscoveredTool[];
  }> {
    const server = this.getServer(userId, serverId);
    if (!server) {
      throw new Error(`MCP server "${serverId}" not found.`);
    }
    assertMcpServerUrl(server.url, this.allowLocalLoopback);

    const initRes = await this.transport(server.url, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        clientInfo: { name: 'noxxin-desktop', version: '2.0.0' },
        capabilities: {},
      },
    });
    if (initRes.error) {
      throw new Error(`MCP initialize failed: ${initRes.error.message}`);
    }

    const toolsRes = await this.transport(server.url, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: {},
    });
    if (toolsRes.error) {
      throw new Error(`MCP tools/list failed: ${toolsRes.error.message}`);
    }

    const rawTools = ((toolsRes.result as { tools?: unknown[] } | undefined)?.tools ?? []) as McpDiscoveredTool[];
    const filtered = server.allowedTools.length > 0
      ? rawTools.filter((t) => server.allowedTools.includes(t.name))
      : rawTools;

    return {
      serverInfo: (initRes.result as { serverInfo?: unknown } | undefined)?.serverInfo ?? {},
      tools: filtered,
    };
  }

  async callTool(
    userId: string,
    serverId: string,
    toolName: string,
    args: Record<string, unknown> = {},
  ): Promise<unknown> {
    const server = this.getServer(userId, serverId);
    if (!server) {
      throw new Error(`MCP server "${serverId}" not found.`);
    }
    if (server.allowedTools.length > 0 && !server.allowedTools.includes(toolName)) {
      throw new PermissionRequiredError(toolName, `Tool "${toolName}" is not in allowedTools for MCP server "${server.name}".`);
    }
    assertMcpServerUrl(server.url, this.allowLocalLoopback);

    const res = await this.transport(server.url, {
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'tools/call',
      params: { name: toolName, arguments: args },
    });
    if (res.error) {
      throw new Error(`MCP tools/call failed: ${res.error.message}`);
    }
    return res.result;
  }

  private rowToServer(row: Record<string, unknown>): McpServerRecord {
    let allowedTools: string[] = [];
    try {
      const parsed = JSON.parse(String(row.allowed_tools_json ?? '[]'));
      if (Array.isArray(parsed)) allowedTools = parsed.map(String);
    } catch { /* ignore */ }
    return {
      id: String(row.id),
      userId: String(row.user_id),
      name: String(row.name),
      url: String(row.url),
      allowedTools,
      enabled: Number(row.enabled ?? 1) === 1,
      createdAt: String(row.created_at),
    };
  }
}
