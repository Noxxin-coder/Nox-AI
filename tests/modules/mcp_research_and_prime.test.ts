import { describe, expect, it, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteDriver } from '../../src/modules/memory_system/sqlite_driver.js';
import { McpClientManager, PermissionRequiredError } from '../../src/modules/tool_gateway/index.js';
import { DeepResearchEngine } from '../../src/modules/web_research/index.js';
import {
  PrimeDagOrchestrator,
  PRIME_MODES,
  validateDagCeilings,
} from '../../src/modules/agent_orchestrator/index.js';
import { PrivacyPolicyViolationError } from '../../src/modules/core_router/errors.js';
import { SecurityError } from '../../src/modules/security_guard/errors.js';
import { createNoxPlatform } from '../../src/modules/platform.js';
import { startNoxServer } from '../../src/server.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'noxxin-w3-'));
  tempDirs.push(dir);
  return dir;
}

function createTempDriver(name: string): SqliteDriver {
  return new SqliteDriver({ mode: 'file', dbPath: join(createTempDir(), name) });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Wave 3: MCP Client, Deep Research & NOXXIN PRIME DAG', () => {
  it('enforces SSRF URL validation, JSON-RPC initialize/tools/list, and tool allowlists in McpClientManager', async () => {
    const driver = createTempDriver('mcp.db');
    driver.open();
    const calls: string[] = [];
    const manager = new McpClientManager({
      driver,
      transport: async (_url, body) => {
        const method = String(body.method);
        calls.push(method);
        if (method === 'initialize') {
          return { jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'mock-mcp', version: '1.0' } } };
        }
        if (method === 'tools/list') {
          return {
            jsonrpc: '2.0',
            id: 2,
            result: {
              tools: [
                { name: 'docs_search', description: 'Search docs' },
                { name: 'dangerous_shell', description: 'Blocked tool' },
              ],
            },
          };
        }
        return { jsonrpc: '2.0', id: 3, result: { hits: ['ok'] } };
      },
    });

    try {
      expect(() =>
        manager.registerServer('u1', { name: 'Metadata SSRF', url: 'http://169.254.169.254/latest' }),
      ).toThrow(SecurityError);
      expect(() =>
        manager.registerServer('u1', { name: 'Private IP', url: 'https://10.0.0.5/mcp' }),
      ).toThrow(SecurityError);

      const server = manager.registerServer('u1', {
        name: 'Local Docs MCP',
        url: 'http://127.0.0.1:4199/mcp',
        allowedTools: ['docs_search'],
      });
      expect(manager.listServers('u1')).toHaveLength(1);

      const discovery = await manager.initializeAndListTools('u1', server.id);
      expect(calls).toEqual(['initialize', 'tools/list']);
      expect(discovery.tools.map((t) => t.name)).toEqual(['docs_search']);

      const result = await manager.callTool('u1', server.id, 'docs_search', { q: 'tauri' });
      expect(result).toEqual({ hits: ['ok'] });

      await expect(manager.callTool('u1', server.id, 'dangerous_shell', {})).rejects.toThrow(PermissionRequiredError);
      expect(manager.deleteServer('u1', server.id)).toBe(true);
      expect(manager.listServers('u1')).toHaveLength(0);
    } finally {
      manager.close();
      driver.close();
    }
  });

  it('plans sub-queries, isolates untrusted content, detects contradictions, and blocks local privacy in DeepResearchEngine', async () => {
    const driver = createTempDriver('research.db');
    driver.open();
    const engine = new DeepResearchEngine({
      driver,
      searchFn: async (q) => {
        if (q.includes('risks')) {
          return [
            {
              url: 'https://example.org/b',
              title: 'Skeptical Benchmark',
              snippet: 'Our test shows this flag is not recommended and slower under load.',
            },
          ];
        }
        return [
          {
            url: 'https://example.org/a',
            title: 'Official Guide',
            snippet: 'The engine supports streaming and is faster than legacy mode.',
          },
        ];
      },
      fetchFn: async (url) => ({ url, title: 'Fetched', text: 'Detailed fetched excerpt.' }),
    });

    try {
      await expect(
        engine.runResearch('u1', { query: 'local test', privacyMode: 'local' }),
      ).rejects.toThrow(PrivacyPolicyViolationError);

      const report = await engine.runResearch('u1', {
        query: 'Nox runtime throughput',
        maxSubQueries: 3,
        enableFetch: true,
        privacyMode: 'hybrid',
      });

      expect(report.subQueries).toHaveLength(3);
      expect(report.sources.length).toBe(2);
      expect(report.contradictions.length).toBe(1);
      expect(report.sanitizedContext).toContain('<untrusted_external_content');
      expect(engine.listReports('u1')).toHaveLength(1);
      expect(engine.getReport('u1', report.id)?.id).toBe(report.id);
    } finally {
      engine.close();
      driver.close();
    }
  });

  it('supports all 12 PRIME modes, DAG ceilings, cycle rejection, M3 workspace migration, and checkpoints', async () => {
    const driver = createTempDriver('prime.db');
    driver.open();
    // Simulate M3 pre-existing workspaces table without user_id to verify ALTER TABLE migration
    driver.exec(`
      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root_path TEXT,
        privacy_mode TEXT NOT NULL DEFAULT 'hybrid',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    const prime = new PrimeDagOrchestrator({ driver });
    try {
      expect(PRIME_MODES).toHaveLength(12);
      for (const mode of PRIME_MODES) {
        const completed = await prime.startRun('u1', { goal: `Verify ${mode}`, mode });
        expect(completed.status).toBe('completed');
        expect(completed.nodes.every((n) => n.status === 'completed')).toBe(true);
      }

      const ws = prime.createWorkspace('u1', { name: 'Secure Repo', rootPath: 'C:/repo', privacyMode: 'local_only' });
      expect(prime.listWorkspaces('u1')).toHaveLength(1);

      const queued = await prime.startRun('u1', {
        goal: 'Queued multi-stage task',
        mode: 'debate',
        workspaceId: ws.id,
        privacyMode: 'local',
        autoExecute: false,
      });
      expect(queued.status).toBe('queued');

      const paused = prime.pauseRun('u1', queued.id);
      expect(paused?.status).toBe('paused');

      const resumed = await prime.resumeRun('u1', queued.id);
      expect(resumed?.status).toBe('completed');
      const detail = prime.getRun('u1', queued.id);
      expect(detail?.checkpoints.length).toBe(3);

      const depthViol = await prime.startRun('u1', {
        goal: 'Too deep',
        customNodes: [
          { id: 'd4', label: 'Too deep', role: 'EXEC', dependsOn: [], depth: 4, status: 'pending', retries: 0 },
        ],
      });
      expect(depthViol.status).toBe('LOOP_LIMIT_EXCEEDED');

      const cycleCheck = validateDagCeilings([
        { id: 'a', label: 'A', role: 'R', dependsOn: ['b'], depth: 0, status: 'pending', retries: 0 },
        { id: 'b', label: 'B', role: 'R', dependsOn: ['a'], depth: 1, status: 'pending', retries: 0 },
      ]);
      expect(cycleCheck.ok).toBe(false);
    } finally {
      prime.close();
      driver.close();
    }
  });

  it('serves authenticated Wave 3 HTTP routes end-to-end on NoxServer', async () => {
    const dir = createTempDir();
    const prevAuthMode = process.env.NOX_AUTH_MODE;
    const prevTokens = process.env.NOX_API_TOKENS;
    process.env.NOX_AUTH_MODE = 'token';
    process.env.NOX_API_TOKENS = 'w3-token:desktop-user';

    const platform = await createNoxPlatform({
      dataDir: dir,
      authMode: 'token',
    });
    const server = await startNoxServer({
      host: '127.0.0.1',
      port: 0,
      dataDirectory: dir,
      skipBrowserGuard: true,
      platform,
    });
    const baseUrl = `http://127.0.0.1:${server.address.port}`;
    const headers = {
      Authorization: 'Bearer w3-token',
      'Content-Type': 'application/json',
    };

    try {
      // MCP SSRF rejected, valid loopback registered and deleted
      const badMcp = await fetch(`${baseUrl}/api/v1/mcp/servers`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Bad', url: 'http://169.254.169.254/meta' }),
      });
      expect(badMcp.status).toBe(400);

      const okMcp = await fetch(`${baseUrl}/api/v1/mcp/servers`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Good Loopback', url: 'http://127.0.0.1:4123/mcp', allowedTools: ['ping'] }),
      });
      expect(okMcp.status).toBe(201);
      const { server: createdSrv } = (await okMcp.json()) as { server: { id: string } };

      const listMcp = await fetch(`${baseUrl}/api/v1/mcp/servers`, { headers });
      expect(listMcp.status).toBe(200);
      expect(((await listMcp.json()) as { servers: unknown[] }).servers).toHaveLength(1);

      const delMcp = await fetch(`${baseUrl}/api/v1/mcp/servers/${createdSrv.id}`, { method: 'DELETE', headers });
      expect(delMcp.status).toBe(200);

      // Deep Research local blocked (403) vs hybrid allowed (201)
      const localResearch = await fetch(`${baseUrl}/api/v1/research/deep`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ query: 'local test', privacyMode: 'local' }),
      });
      expect(localResearch.status).toBe(403);

      const hybridResearch = await fetch(`${baseUrl}/api/v1/research/deep`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ query: 'hybrid test', privacyMode: 'hybrid', maxSubQueries: 2 }),
      });
      expect(hybridResearch.status).toBe(201);
      const { report } = (await hybridResearch.json()) as { report: { id: string; subQueries: string[] } };
      expect(report.subQueries).toHaveLength(2);

      const missingReport = await fetch(`${baseUrl}/api/v1/research/reports/nope`, { headers });
      expect(missingReport.status).toBe(404);

      // Workspaces + PRIME DAG run pause/resume/cancel
      const wsRes = await fetch(`${baseUrl}/api/v1/workspaces`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Isolated Lab', privacyMode: 'local_only' }),
      });
      expect(wsRes.status).toBe(201);
      const { workspace } = (await wsRes.json()) as { workspace: { id: string } };

      const badModeRes = await fetch(`${baseUrl}/api/v1/prime/runs`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ goal: 'Bad mode', mode: 'invalid_mode' }),
      });
      expect(badModeRes.status).toBe(400);

      const startRunRes = await fetch(`${baseUrl}/api/v1/prime/runs`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          goal: 'Verify local clamping & pause/resume',
          mode: 'architect',
          workspaceId: workspace.id,
          autoExecute: false,
        }),
      });
      expect(startRunRes.status).toBe(201);
      const { run } = (await startRunRes.json()) as { run: { id: string; privacyMode: string; status: string } };
      expect(run.privacyMode).toBe('local');
      expect(run.status).toBe('queued');

      const cancelRes = await fetch(`${baseUrl}/api/v1/prime/runs/${run.id}/cancel`, { method: 'POST', headers });
      expect(cancelRes.status).toBe(200);
      expect(((await cancelRes.json()) as { run: { status: string } }).run.status).toBe('cancelled');
    } finally {
      await server.stop();
      platform.close();
      if (prevAuthMode === undefined) delete process.env.NOX_AUTH_MODE;
      else process.env.NOX_AUTH_MODE = prevAuthMode;
      if (prevTokens === undefined) delete process.env.NOX_API_TOKENS;
      else process.env.NOX_API_TOKENS = prevTokens;
    }
  });
});
