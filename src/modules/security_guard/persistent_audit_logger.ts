import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { AuditLogEntry, AuditLogger } from './audit_logger.js';

function auditFilePath(dataDir: string): string {
  return join(resolve(dataDir), 'audit', 'events.jsonl');
}

function ensureAuditDir(dataDir: string): void {
  const auditDir = resolve(dataDir, 'audit');
  // We create the dir lazily via mkdir inside the async functions
}

export interface PersistentAuditLoggerOptions {
  readonly dataDir: string;
}

export class PersistentAuditLogger implements AuditLogger {
  private readonly dataDir: string;
  private readonly jsonlPath: string;

  constructor(options: PersistentAuditLoggerOptions) {
    this.dataDir = options.dataDir;
    this.jsonlPath = auditFilePath(this.dataDir);
  }

  async log(entry: Omit<AuditLogEntry, 'id' | 'timestamp'>): Promise<void> {
    const fullEntry: AuditLogEntry = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date().toISOString(),
      ...entry,
    };
    const line = JSON.stringify(fullEntry) + '\n';
    await mkdir(resolve(this.dataDir, 'audit'), { recursive: true });
    await appendFile(this.jsonlPath, line, { encoding: 'utf8' });
  }

  async query(filter: {
    actor?: string;
    action?: string;
    target?: string;
    outcome?: AuditLogEntry['outcome'];
    since?: string;
    until?: string;
    limit?: number;
  }): Promise<AuditLogEntry[]> {
    try {
      const content = await readFile(this.jsonlPath, { encoding: 'utf8' });
      if (!content.trim()) {
        return [];
      }
      const entries = content.trim().split('\n').filter(Boolean).map(line => {
        try {
          return JSON.parse(line) as AuditLogEntry;
        } catch {
          return null;
        }
      }).filter(Boolean) as AuditLogEntry[];

      let results = entries;
      if (filter.actor) {
        results = results.filter(e => e.actor === filter.actor);
      }
      if (filter.action) {
        results = results.filter(e => e.action === filter.action);
      }
      if (filter.target) {
        results = results.filter(e => e.target === filter.target);
      }
      if (filter.outcome) {
        results = results.filter(e => e.outcome === filter.outcome);
      }
      if (filter.since) {
        const since = new Date(filter.since).getTime();
        results = results.filter(e => new Date(e.timestamp).getTime() >= since);
      }
      if (filter.until) {
        const until = new Date(filter.until).getTime();
        results = results.filter(e => new Date(e.timestamp).getTime() <= until);
      }
      if (filter.limit) {
        results = results.slice(0, filter.limit);
      }
      return results.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    } catch {
      return [];
    }
  }
}