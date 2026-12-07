import { randomUUID } from 'node:crypto';
import type { SqliteDriver } from '../memory_system/sqlite_driver.js';
import { PrivacyPolicyViolationError } from '../core_router/errors.js';

export type PrivacyMode = 'local' | 'hybrid' | 'cloud';

export interface UsageEntry {
  readonly id?: string;
  readonly userId: string;
  readonly workspaceId?: string | null;
  readonly providerId: string;
  readonly modelId: string;
  readonly privacyMode: PrivacyMode;
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly cachedTokens?: number;
  readonly estimatedCostUsd: number;
  readonly latencyMs: number;
  readonly tokensPerSec?: number;
  readonly createdAt?: string;
}

export interface BudgetLimits {
  readonly dailyUsdLimit: number;
  readonly monthlyUsdLimit: number;
}

export interface ProviderBreakdown {
  readonly providerId: string;
  readonly costUsd: number;
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly requests: number;
}

export interface FinOpsSummary {
  readonly userId: string;
  readonly todayUsd: number;
  readonly monthUsd: number;
  readonly todayTokensIn: number;
  readonly todayTokensOut: number;
  readonly monthTokensIn: number;
  readonly monthTokensOut: number;
  readonly avgLatencyMs: number;
  readonly byProvider: readonly ProviderBreakdown[];
  readonly budget: BudgetLimits;
}

export interface FinOpsLedgerOptions {
  readonly driver?: SqliteDriver;
  readonly now?: () => Date;
}

interface PricingTier {
  readonly inputPerMillion: number;
  readonly outputPerMillion: number;
}

// Conservative public list-price estimates (USD per 1M tokens). Local = free.
const PRICING: Record<string, PricingTier> = {
  'nox-ai-core': { inputPerMillion: 0, outputPerMillion: 0 },
  'noxxin-native': { inputPerMillion: 0, outputPerMillion: 0 },
  'noxxin-cloud': { inputPerMillion: 0, outputPerMillion: 0 },
  ollama: { inputPerMillion: 0, outputPerMillion: 0 },
  'llama.cpp': { inputPerMillion: 0, outputPerMillion: 0 },
  gemini: { inputPerMillion: 0.125, outputPerMillion: 0.375 },
  anthropic: { inputPerMillion: 3.0, outputPerMillion: 15.0 },
  openai: { inputPerMillion: 2.5, outputPerMillion: 10.0 },
};

const DEFAULT_BUDGET: BudgetLimits = { dailyUsdLimit: 0, monthlyUsdLimit: 0 };

export class BudgetExceededError extends Error {
  readonly code = 'FINOPS_BUDGET_EXCEEDED';
  constructor(public readonly userId: string, public readonly limitUsd: number, public readonly spentUsd: number) {
    super(`FinOps budget exceeded for user "${userId}": spent $${spentUsd.toFixed(4)} of $${limitUsd.toFixed(4)} limit.`);
    this.name = 'BudgetExceededError';
  }
}

export function estimateCostUsd(providerId: string, tokensIn: number, tokensOut: number): number {
  const tier = PRICING[providerId] ?? PRICING.openai!;
  const cost = (tokensIn / 1_000_000) * tier.inputPerMillion + (tokensOut / 1_000_000) * tier.outputPerMillion;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

export function isLocalProvider(providerId: string, _privacyMode?: PrivacyMode): boolean {
  const lower = providerId.toLowerCase();
  if (lower.includes('cloud')) return false;
  return lower.includes('nox') || lower.includes('ollama') || lower.includes('llama');
}

export class FinOpsLedger {
  private readonly driver: SqliteDriver | undefined;
  private readonly now: () => Date;
  private readonly memoryRows: UsageEntry[] = [];
  private readonly memoryBudgets = new Map<string, BudgetLimits>();
  private opened = false;

  constructor(options: FinOpsLedgerOptions = {}) {
    this.driver = options.driver;
    this.now = options.now ?? (() => new Date());
  }

  open(): void {
    if (this.opened) return;
    if (this.driver) {
      this.driver.exec(`
        CREATE TABLE IF NOT EXISTS usage_ledger (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          workspace_id TEXT,
          provider_id TEXT NOT NULL,
          model_id TEXT NOT NULL,
          privacy_mode TEXT NOT NULL,
          tokens_in INTEGER NOT NULL,
          tokens_out INTEGER NOT NULL,
          cached_tokens INTEGER,
          estimated_cost_usd REAL NOT NULL,
          latency_ms INTEGER NOT NULL,
          tokens_per_sec REAL NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
      this.driver.exec(`CREATE INDEX IF NOT EXISTS idx_usage_user_created ON usage_ledger (user_id, created_at);`);
      this.driver.exec(`
        CREATE TABLE IF NOT EXISTS finops_budgets (
          user_id TEXT PRIMARY KEY,
          daily_usd_limit REAL NOT NULL,
          monthly_usd_limit REAL NOT NULL
        );
      `);
    }
    this.opened = true;
  }

  record(entry: UsageEntry): void {
    this.open();
    const row: UsageEntry = {
      id: entry.id ?? randomUUID(),
      userId: entry.userId,
      workspaceId: entry.workspaceId ?? null,
      providerId: entry.providerId,
      modelId: entry.modelId,
      privacyMode: entry.privacyMode,
      tokensIn: entry.tokensIn,
      tokensOut: entry.tokensOut,
      cachedTokens: entry.cachedTokens ?? 0,
      estimatedCostUsd: entry.estimatedCostUsd,
      latencyMs: entry.latencyMs,
      tokensPerSec: entry.tokensPerSec ?? (entry.latencyMs > 0 ? Math.round((entry.tokensOut / entry.latencyMs) * 1000 * 10) / 10 : 0),
      createdAt: entry.createdAt ?? this.now().toISOString(),
    };
    if (this.driver) {
      this.driver.run(
        `INSERT INTO usage_ledger (id, user_id, workspace_id, provider_id, model_id, privacy_mode, tokens_in, tokens_out, cached_tokens, estimated_cost_usd, latency_ms, tokens_per_sec, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [row.id, row.userId, row.workspaceId, row.providerId, row.modelId, row.privacyMode, row.tokensIn, row.tokensOut, row.cachedTokens, row.estimatedCostUsd, row.latencyMs, row.tokensPerSec, row.createdAt],
      );
    } else {
      this.memoryRows.push(row);
    }
  }

  setBudget(userId: string, limits: BudgetLimits): void {
    this.open();
    if (this.driver) {
      this.driver.run(
        `INSERT INTO finops_budgets (user_id, daily_usd_limit, monthly_usd_limit) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET daily_usd_limit = excluded.daily_usd_limit, monthly_usd_limit = excluded.monthly_usd_limit`,
        [userId, limits.dailyUsdLimit, limits.monthlyUsdLimit],
      );
    } else {
      this.memoryBudgets.set(userId, limits);
    }
  }

  getBudget(userId: string): BudgetLimits {
    this.open();
    if (this.driver) {
      const row = this.driver.get<{ daily_usd_limit: number; monthly_usd_limit: number }>(
        `SELECT daily_usd_limit, monthly_usd_limit FROM finops_budgets WHERE user_id = ?`,
        [userId],
      );
      if (row) return { dailyUsdLimit: row.daily_usd_limit, monthlyUsdLimit: row.monthly_usd_limit };
      return { ...DEFAULT_BUDGET };
    }
    return this.memoryBudgets.get(userId) ?? { ...DEFAULT_BUDGET };
  }

  private startOfToday(): Date {
    const d = this.now();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  }

  private startOfMonth(): Date {
    const d = this.now();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
  }

  summary(userId: string): FinOpsSummary {
    this.open();
    const todayStart = this.startOfToday().toISOString();
    const monthStart = this.startOfMonth().toISOString();
    const rows = this.rowsForUser(userId);

    let todayUsd = 0;
    let monthUsd = 0;
    let todayTokensIn = 0;
    let todayTokensOut = 0;
    let monthTokensIn = 0;
    let monthTokensOut = 0;
    let latencySum = 0;
    const byProvider = new Map<string, { providerId: string; costUsd: number; tokensIn: number; tokensOut: number; requests: number }>();

    for (const row of rows) {
      const created = row.createdAt ?? '';
      const isToday = created >= todayStart;
      const isMonth = created >= monthStart;
      if (isToday) {
        todayUsd += row.estimatedCostUsd;
        todayTokensIn += row.tokensIn;
        todayTokensOut += row.tokensOut;
      }
      if (isMonth) {
        monthUsd += row.estimatedCostUsd;
        monthTokensIn += row.tokensIn;
        monthTokensOut += row.tokensOut;
      }
      latencySum += row.latencyMs;
      const existing = byProvider.get(row.providerId) ?? { providerId: row.providerId, costUsd: 0, tokensIn: 0, tokensOut: 0, requests: 0 };
      existing.costUsd += row.estimatedCostUsd;
      existing.tokensIn += row.tokensIn;
      existing.tokensOut += row.tokensOut;
      existing.requests += 1;
      byProvider.set(row.providerId, existing);
    }

    return {
      userId,
      todayUsd: round(todayUsd),
      monthUsd: round(monthUsd),
      todayTokensIn,
      todayTokensOut,
      monthTokensIn,
      monthTokensOut,
      avgLatencyMs: rows.length > 0 ? Math.round(latencySum / rows.length) : 0,
      byProvider: Array.from(byProvider.values()).map((b) => ({ providerId: b.providerId, costUsd: round(b.costUsd), tokensIn: b.tokensIn, tokensOut: b.tokensOut, requests: b.requests })),
      budget: this.getBudget(userId),
    };
  }

  checkBudget(userId: string, providerId: string, privacyMode?: PrivacyMode): void {
    const local = isLocalProvider(providerId);
    if (privacyMode === 'local' && !local) {
      throw new PrivacyPolicyViolationError(`Provider "${providerId}" is blocked in privacyMode "local".`);
    }
    if (local) return;
    this.open();
    const summary = this.summary(userId);
    const { dailyUsdLimit, monthlyUsdLimit } = summary.budget;
    if (dailyUsdLimit > 0 && summary.todayUsd >= dailyUsdLimit) {
      throw new BudgetExceededError(userId, dailyUsdLimit, summary.todayUsd);
    }
    if (monthlyUsdLimit > 0 && summary.monthUsd >= monthlyUsdLimit) {
      throw new BudgetExceededError(userId, monthlyUsdLimit, summary.monthUsd);
    }
  }

  private rowsForUser(userId: string): UsageEntry[] {
    if (this.driver) {
      const rows = this.driver.all<{
        id: string; user_id: string; workspace_id: string | null; provider_id: string; model_id: string;
        privacy_mode: string; tokens_in: number; tokens_out: number; cached_tokens: number | null;
        estimated_cost_usd: number; latency_ms: number; tokens_per_sec: number; created_at: string;
      }>(`SELECT * FROM usage_ledger WHERE user_id = ? ORDER BY created_at ASC`, [userId]);
      return rows.map((r) => ({
        id: r.id, userId: r.user_id, workspaceId: r.workspace_id, providerId: r.provider_id, modelId: r.model_id,
        privacyMode: r.privacy_mode as PrivacyMode, tokensIn: r.tokens_in, tokensOut: r.tokens_out,
        cachedTokens: r.cached_tokens ?? 0, estimatedCostUsd: r.estimated_cost_usd, latencyMs: r.latency_ms,
        tokensPerSec: r.tokens_per_sec, createdAt: r.created_at,
      }));
    }
    return this.memoryRows.filter((r) => r.userId === userId);
  }

  close(): void {
    this.opened = false;
  }
}

function round(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}