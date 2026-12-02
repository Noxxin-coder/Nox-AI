import { describe, expect, it, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteDriver } from '../../src/modules/memory_system/sqlite_driver.js';
import { PluginRegistry, PLUGIN_KINDS, validatePluginManifest } from '../../src/modules/plugins/index.js';
import { SecurityError } from '../../src/modules/security_guard/errors.js';
import { createNoxPlatform } from '../../src/modules/platform.js';
import { startNoxServer } from '../../src/server.js';

const tempDirs: string[] = [];

function createTempDir(prefix = 'noxxin-w5-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Wave 5: Declarative Plugin SDK & Full Ecosystem Integration', () => {
  it('validates declarative plugin manifests, rejects executable JS/invalid tiers, and persists in SQLite', () => {
    const dir = createTempDir('noxxin-w5-db-');
    const driver = new SqliteDriver({ mode: 'file', dbPath: join(dir, 'plugins.db') });
    driver.open();
    const registry = new PluginRegistry({ driver });

    try {
      expect(PLUGIN_KINDS).toHaveLength(5);

      expect(() =>
        validatePluginManifest({
          name: 'Bad Semver',
          version: 'v1',
          kind: 'skill_pack',
          declaredPermissions: [0],
        }),
      ).toThrow();

      expect(() =>
        registry.registerPlugin('u1', {
          name: 'Script Injection',
          version: '1.0.0',
          kind: 'skill_pack',
          declaredPermissions: [0],
          entryConfig: { script: 'process.exit(1)' },
        }),
      ).toThrow(SecurityError);

      expect(() =>
        registry.registerPlugin('u1', {
          name: 'Invalid Tier',
          version: '1.0.0',
          kind: 'theme_pack',
          declaredPermissions: [9],
        }),
      ).toThrow(SecurityError);

      const created = registry.registerPlugin('u1', {
        name: 'Arctic Steel Exporter',
        version: '1.2.0',
        kind: 'export_formatter',
        description: 'Formats markdown reports cleanly',
        declaredPermissions: [0, 1],
      });
      expect(created.id).toBe('arctic-steel-exporter');
      expect(created.enabled).toBe(true);
      expect(registry.listPlugins('u1')).toHaveLength(1);

      const toggled = registry.setPluginEnabled('u1', created.id, false);
      expect(toggled?.enabled).toBe(false);

      expect(registry.deletePlugin('u1', created.id)).toBe(true);
      expect(registry.listPlugins('u1')).toHaveLength(0);
    } finally {
      registry.close();
      driver.close();
    }
  });

  it('wires all 17 platform modules and serves Wave 5 Plugin, Studio & Labs HTTP routes', async () => {
    const dir = createTempDir('noxxin-w5-srv-');
    const prevAuthMode = process.env.NOX_AUTH_MODE;
    const prevTokens = process.env.NOX_API_TOKENS;
    process.env.NOX_AUTH_MODE = 'token';
    process.env.NOX_API_TOKENS = 'w5-token:desktop-user';

    const platform = await createNoxPlatform({ dataDir: dir, authMode: 'token' });
    const status = platform.status();
    expect(status.modules.length).toBe(17);
    expect(status.modules.map((m) => m.name)).toEqual(
      expect.arrayContaining([
        'conversations',
        'local_models',
        'mcp_client',
        'deep_research',
        'prime_orchestrator',
        'control_engine',
        'data_studio',
        'plugins',
      ]),
    );

    const server = await startNoxServer({
      host: '127.0.0.1',
      port: 0,
      dataDirectory: dir,
      skipBrowserGuard: true,
      platform,
    });
    const baseUrl = `http://127.0.0.1:${server.address.port}`;
    const headers = {
      Authorization: 'Bearer w5-token',
      'Content-Type': 'application/json',
    };

    try {
      // Plugins CRUD + validation
      const badScript = await fetch(`${baseUrl}/api/v1/plugins`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'Bad Code',
          version: '1.0.0',
          kind: 'skill_pack',
          declaredPermissions: [0],
          entryConfig: { code: 'alert(1)' },
        }),
      });
      expect(badScript.status).toBe(403);

      const createPluginRes = await fetch(`${baseUrl}/api/v1/plugins`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'Nox Docs Theme',
          version: '2.0.0',
          kind: 'theme_pack',
          declaredPermissions: [0],
        }),
      });
      expect(createPluginRes.status).toBe(201);
      const { plugin } = (await createPluginRes.json()) as { plugin: { id: string } };

      const listPluginsRes = await fetch(`${baseUrl}/api/v1/plugins`, { headers });
      expect(listPluginsRes.status).toBe(200);
      expect(((await listPluginsRes.json()) as { plugins: unknown[] }).plugins).toHaveLength(1);

      const toggleRes = await fetch(`${baseUrl}/api/v1/plugins/${plugin.id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ enabled: false }),
      });
      expect(toggleRes.status).toBe(200);
      expect(((await toggleRes.json()) as { plugin: { enabled: boolean } }).plugin.enabled).toBe(false);

      const delRes = await fetch(`${baseUrl}/api/v1/plugins/${plugin.id}`, { method: 'DELETE', headers });
      expect(delRes.status).toBe(200);

      // Studio adapters + Labs features smoke check
      const adaptersRes = await fetch(`${baseUrl}/api/v1/studio/adapters`, { headers });
      expect(adaptersRes.status).toBe(200);
      expect(((await adaptersRes.json()) as { adapters: unknown[] }).adapters).toHaveLength(5);

      const labsRes = await fetch(`${baseUrl}/api/v1/labs/features`, { headers });
      expect(labsRes.status).toBe(200);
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
