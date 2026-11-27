import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createFileStorage } from '../persistence/file_storage.js';
import type { AuditLogger } from './audit_logger.js';

export type QuotaAction = 'chat' | 'web_search' | 'document' | 'audio' | 'image' | '3d' | 'video';

export const QUOTA_WEIGHTS: Readonly<Record<QuotaAction, number>> = {
  chat: 1,
  web_search: 2,
  document: 1,
  audio: 3,
  image: 5,
  '3d': 15,
  video: 20,
};

export interface QuotaStatus {
  readonly userId: string;
  readonly used: number;
  readonly remaining: number;
  readonly limit: number;
  readonly resetAt: string;
  readonly unlimited: boolean;
  readonly weights: Record<QuotaAction, number>;
}

export interface QuotaManagerOptions {
  readonly dailyQuotaUnits: number;
  readonly auditLogger?: AuditLogger;
  readonly now?: () => Date;
}

export interface QuotaManager {
  consume(userId: string, action: QuotaAction, amount?: number): Promise<{ allowed: boolean; status: QuotaStatus }>;
  refund(userId: string, amount: number, reason: string): Promise<void>;
  getStatus(userId: string): Promise<QuotaStatus>;
}

function utcDayKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function nextUtcReset(now: Date): string {
  const next = new Date(now);
  next.setUTCHours(24, 0, 0, 0);
  return next.toISOString();
}

function hashUserId(userId: string): string {
  return createHash('sha256').update(userId).digest('hex');
}

interface QuotaRecord {
  readonly date: string;
  used: number;
}

export class InMemoryQuotaManager implements QuotaManager {
  private readonly dailyQuotaUnits: number;
  private readonly auditLogger: AuditLogger | undefined;
  private readonly now: () => Date;
  private readonly records = new Map<string, QuotaRecord>();

  constructor(options: QuotaManagerOptions) {
    this.dailyQuotaUnits = options.dailyQuotaUnits;
    this.auditLogger = options.auditLogger;
    this.now = options.now ?? (() => new Date());
  }

  private key(userId: string): string {
    return `${utcDayKey(this.now())}:${userId}`;
  }

  private load(userId: string): QuotaRecord {
    const key = this.key(userId);
    let record = this.records.get(key);
    if (!record) {
      record = { date: utcDayKey(this.now()), used: 0 };
      this.records.set(key, record);
    }
    return record;
  }

  async consume(userId: string, action: QuotaAction, amount?: number): Promise<{ allowed: boolean; status: QuotaStatus }> {
    const charge = amount ?? QUOTA_WEIGHTS[action];
    const record = this.load(userId);
    const unlimited = this.dailyQuotaUnits === 0;
    if (!unlimited && record.used + charge > this.dailyQuotaUnits) {
      await this.auditLogger?.log({
        actor: userId,
        action: 'quota.exceeded',
        target: action,
        outcome: 'denied',
        metadata: { used: record.used, limit: this.dailyQuotaUnits, charge },
      });
      return { allowed: false, status: this.buildStatus(userId, record) };
    }
    record.used += charge;
    return { allowed: true, status: this.buildStatus(userId, record) };
  }

  async refund(userId: string, amount: number, reason: string): Promise<void> {
    const record = this.load(userId);
    record.used = Math.max(0, record.used - amount);
    await this.auditLogger?.log({
      actor: userId,
      action: 'quota.refund',
      target: reason,
      outcome: 'success',
      metadata: { amount, used: record.used },
    });
  }

  async getStatus(userId: string): Promise<QuotaStatus> {
    return this.buildStatus(userId, this.load(userId));
  }

  private buildStatus(userId: string, record: QuotaRecord): QuotaStatus {
    const unlimited = this.dailyQuotaUnits === 0;
    return {
      userId,
      used: record.used,
      remaining: unlimited ? Number.MAX_SAFE_INTEGER : Math.max(0, this.dailyQuotaUnits - record.used),
      limit: this.dailyQuotaUnits,
      resetAt: nextUtcReset(this.now()),
      unlimited,
      weights: QUOTA_WEIGHTS,
    };
  }
}

export class PersistentQuotaManager implements QuotaManager {
  private readonly dailyQuotaUnits: number;
  private readonly auditLogger: AuditLogger | undefined;
  private readonly now: () => Date;
  private readonly storage: ReturnType<typeof createFileStorage>;

  constructor(options: QuotaManagerOptions & { readonly dataDir: string }) {
    this.dailyQuotaUnits = options.dailyQuotaUnits;
    this.auditLogger = options.auditLogger;
    this.now = options.now ?? (() => new Date());
    this.storage = createFileStorage({ dataDir: options.dataDir, subdir: 'quotas' });
  }

  private recordPath(userId: string): string {
    const hash = hashUserId(userId);
    const date = utcDayKey(this.now());
    return join(this.storage.subdir, `${hash}.${date}.json`);
  }

  private load(userId: string): QuotaRecord {
    const path = this.recordPath(userId);
    const fallback: QuotaRecord = { date: utcDayKey(this.now()), used: 0 };
    const record = this.storage.safeReadJson<QuotaRecord>(path, fallback);
    return { date: record.date, used: Number.isFinite(record.used) ? record.used : 0 };
  }

  private save(userId: string, record: QuotaRecord): void {
    const path = this.recordPath(userId);
    this.storage.atomicWrite(path, JSON.stringify(record));
  }

  async consume(userId: string, action: QuotaAction, amount?: number): Promise<{ allowed: boolean; status: QuotaStatus }> {
    const charge = amount ?? QUOTA_WEIGHTS[action];
    const record = this.load(userId);
    const unlimited = this.dailyQuotaUnits === 0;
    if (!unlimited && record.used + charge > this.dailyQuotaUnits) {
      await this.auditLogger?.log({
        actor: userId,
        action: 'quota.exceeded',
        target: action,
        outcome: 'denied',
        metadata: { used: record.used, limit: this.dailyQuotaUnits, charge },
      });
      return { allowed: false, status: this.buildStatus(userId, record) };
    }
    record.used += charge;
    this.save(userId, record);
    return { allowed: true, status: this.buildStatus(userId, record) };
  }

  async refund(userId: string, amount: number, reason: string): Promise<void> {
    const record = this.load(userId);
    record.used = Math.max(0, record.used - amount);
    this.save(userId, record);
    await this.auditLogger?.log({
      actor: userId,
      action: 'quota.refund',
      target: reason,
      outcome: 'success',
      metadata: { amount, used: record.used },
    });
  }

  async getStatus(userId: string): Promise<QuotaStatus> {
    return this.buildStatus(userId, this.load(userId));
  }

  private buildStatus(userId: string, record: QuotaRecord): QuotaStatus {
    const unlimited = this.dailyQuotaUnits === 0;
    return {
      userId,
      used: record.used,
      remaining: unlimited ? Number.MAX_SAFE_INTEGER : Math.max(0, this.dailyQuotaUnits - record.used),
      limit: this.dailyQuotaUnits,
      resetAt: nextUtcReset(this.now()),
      unlimited,
      weights: QUOTA_WEIGHTS,
    };
  }
}

export function resolveDailyQuotaUnits(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.NOX_DAILY_QUOTA_UNITS;
  if (raw === undefined) return 1000;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 1000;
}