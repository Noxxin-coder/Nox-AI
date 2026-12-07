import { mkdirSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { dirname, join } from 'node:path';

export type SqlDriverMode = 'file' | 'memory';

export interface SqlDriverOptions {
  mode: SqlDriverMode;
  dbPath?: string; // required when mode === 'file'
}

export class SqliteDriver {
  readonly mode: SqlDriverMode;
  readonly dbPath?: string;
  private db: DatabaseSync | null = null;

  constructor(options: SqlDriverOptions) {
    this.mode = options.mode;
    this.dbPath = options.dbPath;
  }

  open(): void {
    if (this.db !== null) return;
    if (this.mode === 'file' && !this.dbPath) {
      throw new Error('dbPath is required for file-mode SqliteDriver.');
    }
    if (this.mode === 'file') {
      mkdirSync(dirname(this.dbPath!), { recursive: true });
    }
    this.db = new DatabaseSync(this.mode === 'memory' ? ':memory:' : this.dbPath!);
    this.exec('PRAGMA journal_mode = WAL;');
    this.exec('PRAGMA foreign_keys = ON;');
    this.exec('PRAGMA busy_timeout = 5000;');
  }

  close(): void {
    if (this.db === null) return;
    this.db.close();
    this.db = null;
  }

  exec(sql: string): void {
    this._ensure();
    this.db!.exec(sql);
  }

  prepare(sql: string): SqliteStatement {
    this._ensure();
    return new SqliteStatement(this.db!.prepare(sql));
  }

  all<T = unknown>(sql: string, params?: readonly unknown[]): T[] {
    this._ensure();
    const stmt = this.db!.prepare(sql);
    const result = params ? stmt.all(...(params as SQLInputValue[])) : stmt.all();
    return result as T[];
  }

  get<T = unknown>(sql: string, params?: readonly unknown[]): T | undefined {
    this._ensure();
    const stmt = this.db!.prepare(sql);
    const result = params ? stmt.get(...(params as SQLInputValue[])) : stmt.get();
    return result as T | undefined;
  }

  run(sql: string, params?: readonly unknown[]): { changes: number; lastInsertRowid: number | null } {
    this._ensure();
    const stmt = this.db!.prepare(sql);
    const info = params ? stmt.run(...(params as SQLInputValue[])) : stmt.run();
    return {
      changes: typeof info.changes === 'bigint' ? Number(info.changes) : info.changes,
      lastInsertRowid: typeof info.lastInsertRowid === 'bigint' ? Number(info.lastInsertRowid) : info.lastInsertRowid ?? null,
    };
  }

  transaction<T>(fn: () => T): T {
    this._ensure();
    this.db!.exec('BEGIN');
    try {
      const result = fn();
      this.db!.exec('COMMIT');
      return result;
    } catch (err) {
      try { this.db!.exec('ROLLBACK'); } catch { }
      throw err;
    }
  }

  private _ensure(): DatabaseSync {
    if (this.db === null) {
      throw new Error('SqliteDriver is not open. Call open() first.');
    }
    return this.db;
  }

  [Symbol.dispose](): void {
    this.close();
  }
}

export class SqliteStatement {
  private stmt: ReturnType<DatabaseSync['prepare']>;

  constructor(stmt: ReturnType<DatabaseSync['prepare']>) {
    this.stmt = stmt;
  }

  all<T = unknown>(...params: unknown[]): T[] {
    return this.stmt.all(...(params as SQLInputValue[])) as T[];
  }

  get<T = unknown>(...params: unknown[]): T | undefined {
    return this.stmt.get(...(params as SQLInputValue[])) as T | undefined;
  }

  run(...params: unknown[]): { changes: number; lastInsertRowid: number | null } {
    const info = this.stmt.run(...(params as SQLInputValue[]));
    return {
      changes: typeof info.changes === 'bigint' ? Number(info.changes) : info.changes,
      lastInsertRowid: typeof info.lastInsertRowid === 'bigint' ? Number(info.lastInsertRowid) : info.lastInsertRowid ?? null,
    };
  }

  finalize(): void {
    // StatementSync has no explicit finalize in this type version
  }

  [Symbol.dispose](): void {
    // no-op
  }
}
