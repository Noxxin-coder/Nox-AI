import { SecurityError } from './errors.js';

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  target: string;
  outcome: 'success' | 'denied' | 'error';
  metadata?: Record<string, unknown>;
}

export interface AuditLogger {
  log(entry: Omit<AuditLogEntry, 'id' | 'timestamp'>): Promise<void>;
  query(filter: {
    actor?: string;
    action?: string;
    target?: string;
    outcome?: AuditLogEntry['outcome'];
    since?: string;
    until?: string;
    limit?: number;
  }): Promise<AuditLogEntry[]>;
}

export class InMemoryAuditLogger implements AuditLogger {
  private readonly entries: AuditLogEntry[] = [];
  private readonly maxEntries: number;

  constructor(maxEntries = 10_000) {
    this.maxEntries = maxEntries;
  }

  private generateId(): string {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  async log(entry: Omit<AuditLogEntry, 'id' | 'timestamp'>): Promise<void> {
    const fullEntry: AuditLogEntry = {
      id: this.generateId(),
      timestamp: new Date().toISOString(),
      ...entry,
    };
    this.entries.push(fullEntry);
    if (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
  }

  async query(filter: {
    actor?: string;
    action?: string;
    target?: string;
    outcome?: AuditLogEntry['outcome'];
    since?: string;
    until?: string;
    limit?: number;
  } = {}): Promise<AuditLogEntry[]> {
    let results = this.entries;
    if (filter.actor) {
      results = results.filter((e) => e.actor === filter.actor);
    }
    if (filter.action) {
      results = results.filter((e) => e.action === filter.action);
    }
    if (filter.target) {
      results = results.filter((e) => e.target === filter.target);
    }
    if (filter.outcome) {
      results = results.filter((e) => e.outcome === filter.outcome);
    }
    if (filter.since) {
      const since = new Date(filter.since).getTime();
      results = results.filter((e) => new Date(e.timestamp).getTime() >= since);
    }
    if (filter.until) {
      const until = new Date(filter.until).getTime();
      results = results.filter((e) => new Date(e.timestamp).getTime() <= until);
    }
    results = [...results].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    if (filter.limit) {
      results = results.slice(0, filter.limit);
    }
    return results;
  }
}

export function createAuditLogger(): AuditLogger {
  return new InMemoryAuditLogger();
}

export { PersistentAuditLogger } from './persistent_audit_logger.js';