import { randomUUID } from 'node:crypto';
import type { SqliteDriver } from '../memory_system/sqlite_driver.js';
import { SecurityError } from '../security_guard/errors.js';

export const PLUGIN_KINDS = [
  'skill_pack',
  'mcp_connector',
  'theme_pack',
  'export_formatter',
  'workflow_template',
] as const;

export type PluginKind = (typeof PLUGIN_KINDS)[number];

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-_]{1,62}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const FORBIDDEN_CONFIG_KEYS = new Set(['code', 'script', 'eval', 'function', 'handlerjs']);

export interface PluginManifestInput {
  readonly id?: string;
  readonly name: string;
  readonly version: string;
  readonly kind: PluginKind;
  readonly description?: string;
  readonly declaredPermissions: readonly number[];
  readonly entryConfig?: Record<string, unknown>;
  readonly enabled?: boolean;
}

export interface PluginRecord {
  readonly id: string;
  readonly userId: string;
  readonly name: string;
  readonly version: string;
  readonly kind: PluginKind;
  readonly description: string;
  readonly declaredPermissions: readonly (0 | 1 | 2 | 3)[];
  readonly entryConfig: Record<string, unknown>;
  readonly enabled: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PluginRegistryOptions {
  readonly driver?: SqliteDriver;
  readonly now?: () => Date;
}

export function validatePluginManifest(input: PluginManifestInput): {
  id: string;
  name: string;
  version: string;
  kind: PluginKind;
  description: string;
  declaredPermissions: (0 | 1 | 2 | 3)[];
  entryConfig: Record<string, unknown>;
  enabled: boolean;
} {
  const name = input.name?.trim();
  if (!name) throw new Error('Plugin name is required.');

  const derivedId = (input.id?.trim() || name.toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '') || randomUUID().slice(0, 12));
  if (!PLUGIN_ID_RE.test(derivedId)) {
    throw new Error(`Invalid plugin id "${derivedId}": must match ${PLUGIN_ID_RE.source}.`);
  }

  const version = input.version?.trim();
  if (!version || !SEMVER_RE.test(version)) {
    throw new Error(`Invalid semver version "${String(input.version)}".`);
  }

  if (!PLUGIN_KINDS.includes(input.kind)) {
    throw new Error(`Unsupported plugin kind "${String(input.kind)}".`);
  }

  if (!Array.isArray(input.declaredPermissions)) {
    throw new Error('declaredPermissions array is required.');
  }
  const perms: (0 | 1 | 2 | 3)[] = [];
  for (const p of input.declaredPermissions) {
    if (p !== 0 && p !== 1 && p !== 2 && p !== 3) {
      throw new SecurityError(`Invalid plugin permission tier "${String(p)}": must be 0, 1, 2, or 3.`);
    }
    if (!perms.includes(p)) perms.push(p);
  }

  const entryConfig = input.entryConfig && typeof input.entryConfig === 'object' && !Array.isArray(input.entryConfig)
    ? input.entryConfig
    : {};
  for (const key of Object.keys(entryConfig)) {
    if (FORBIDDEN_CONFIG_KEYS.has(key.toLowerCase())) {
      throw new SecurityError(`Declarative plugins forbid executable key "${key}" in entryConfig.`);
    }
  }

  return {
    id: derivedId,
    name,
    version,
    kind: input.kind,
    description: input.description?.trim() || '',
    declaredPermissions: perms.sort((a, b) => a - b),
    entryConfig,
    enabled: input.enabled ?? true,
  };
}

export class PluginRegistry {
  private readonly driver: SqliteDriver | undefined;
  private readonly now: () => Date;
  private readonly memPlugins = new Map<string, PluginRecord>();
  private opened = false;

  constructor(options: PluginRegistryOptions = {}) {
    this.driver = options.driver;
    this.now = options.now ?? (() => new Date());
  }

  open(): void {
    if (this.opened) return;
    if (this.driver) {
      this.driver.exec(`
        CREATE TABLE IF NOT EXISTS plugins (
          id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          version TEXT NOT NULL,
          kind TEXT NOT NULL,
          description TEXT NOT NULL,
          permissions_json TEXT NOT NULL,
          config_json TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (user_id, id)
        );
      `);
    }
    this.opened = true;
  }

  close(): void {
    this.opened = false;
  }

  registerPlugin(userId: string, input: PluginManifestInput): PluginRecord {
    this.open();
    const valid = validatePluginManifest(input);
    const ts = this.now().toISOString();
    const record: PluginRecord = {
      id: valid.id,
      userId,
      name: valid.name,
      version: valid.version,
      kind: valid.kind,
      description: valid.description,
      declaredPermissions: valid.declaredPermissions,
      entryConfig: valid.entryConfig,
      enabled: valid.enabled,
      createdAt: ts,
      updatedAt: ts,
    };

    if (this.driver) {
      this.driver.run(
        `INSERT INTO plugins (id, user_id, name, version, kind, description, permissions_json, config_json, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, id) DO UPDATE SET
           name = excluded.name,
           version = excluded.version,
           kind = excluded.kind,
           description = excluded.description,
           permissions_json = excluded.permissions_json,
           config_json = excluded.config_json,
           enabled = excluded.enabled,
           updated_at = excluded.updated_at`,
        [
          record.id,
          record.userId,
          record.name,
          record.version,
          record.kind,
          record.description,
          JSON.stringify(record.declaredPermissions),
          JSON.stringify(record.entryConfig),
          record.enabled ? 1 : 0,
          record.createdAt,
          record.updatedAt,
        ],
      );
      return this.getPlugin(userId, record.id) ?? record;
    }

    this.memPlugins.set(`${userId}:${record.id}`, record);
    return record;
  }

  listPlugins(userId: string): PluginRecord[] {
    this.open();
    if (this.driver) {
      const rows = this.driver.all<Record<string, unknown>>(
        `SELECT * FROM plugins WHERE user_id = ? ORDER BY updated_at DESC`,
        [userId],
      );
      return rows.map((r) => this.rowToPlugin(r));
    }
    return Array.from(this.memPlugins.values()).filter((p) => p.userId === userId);
  }

  getPlugin(userId: string, pluginId: string): PluginRecord | undefined {
    this.open();
    if (this.driver) {
      const row = this.driver.get<Record<string, unknown>>(
        `SELECT * FROM plugins WHERE user_id = ? AND id = ? LIMIT 1`,
        [userId, pluginId],
      );
      return row ? this.rowToPlugin(row) : undefined;
    }
    return this.memPlugins.get(`${userId}:${pluginId}`);
  }

  setPluginEnabled(userId: string, pluginId: string, enabled: boolean): PluginRecord | undefined {
    const existing = this.getPlugin(userId, pluginId);
    if (!existing) return undefined;
    const updatedAt = this.now().toISOString();
    if (this.driver) {
      this.driver.run(
        `UPDATE plugins SET enabled = ?, updated_at = ? WHERE user_id = ? AND id = ?`,
        [enabled ? 1 : 0, updatedAt, userId, pluginId],
      );
      return this.getPlugin(userId, pluginId);
    }
    const updated: PluginRecord = { ...existing, enabled, updatedAt };
    this.memPlugins.set(`${userId}:${pluginId}`, updated);
    return updated;
  }

  deletePlugin(userId: string, pluginId: string): boolean {
    this.open();
    if (this.driver) {
      const info = this.driver.run(`DELETE FROM plugins WHERE user_id = ? AND id = ?`, [userId, pluginId]);
      return info.changes > 0;
    }
    return this.memPlugins.delete(`${userId}:${pluginId}`);
  }

  private rowToPlugin(row: Record<string, unknown>): PluginRecord {
    return {
      id: String(row.id),
      userId: String(row.user_id),
      name: String(row.name),
      version: String(row.version),
      kind: String(row.kind) as PluginKind,
      description: String(row.description ?? ''),
      declaredPermissions: JSON.parse(String(row.permissions_json ?? '[]')) as (0 | 1 | 2 | 3)[],
      entryConfig: JSON.parse(String(row.config_json ?? '{}')) as Record<string, unknown>,
      enabled: Number(row.enabled) === 1,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }
}
