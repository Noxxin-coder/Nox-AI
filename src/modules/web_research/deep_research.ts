import { randomUUID } from 'node:crypto';
import type { SqliteDriver } from '../memory_system/sqlite_driver.js';
import type { ToolGateway } from '../tool_gateway/gateway.js';
import type { PrivacyMode } from '../core_router/provider_types.js';
import { PrivacyPolicyViolationError } from '../core_router/errors.js';
import { defaultSanitizer } from '../security_guard/sanitizer.js';

export interface ResearchSource {
  readonly url: string;
  readonly title: string;
  readonly snippet: string;
  readonly fetchedExcerpt?: string;
  readonly subQuery: string;
  readonly retrievedAt: string;
}

export interface ResearchContradiction {
  readonly topic: string;
  readonly sourceA: string;
  readonly sourceB: string;
  readonly detail: string;
}

export interface DeepResearchReport {
  readonly id: string;
  readonly userId: string;
  readonly query: string;
  readonly subQueries: readonly string[];
  readonly executiveSummary: string;
  readonly keyFindings: readonly string[];
  readonly contradictions: readonly ResearchContradiction[];
  readonly sources: readonly ResearchSource[];
  readonly sanitizedContext: string;
  readonly providerConfigured: boolean;
  readonly createdAt: string;
}

export type ResearchSearchFn = (
  query: string,
  maxResults: number,
) => Promise<Array<{ url: string; title: string; snippet: string }>>;

export type ResearchFetchFn = (url: string) => Promise<{ url: string; title: string; text: string }>;

export interface DeepResearchEngineOptions {
  readonly driver?: SqliteDriver;
  readonly toolGateway?: ToolGateway;
  readonly searchFn?: ResearchSearchFn;
  readonly fetchFn?: ResearchFetchFn;
  readonly now?: () => Date;
}

export function planSubQueries(topic: string, maxQueries = 3): string[] {
  const clean = topic.trim();
  if (!clean) return [];
  const candidates = [
    clean,
    `${clean} architecture benchmarks limitations`,
    `${clean} comparisons risks security`,
  ];
  return candidates.slice(0, Math.max(1, Math.min(maxQueries, 4)));
}

export class DeepResearchEngine {
  private readonly driver: SqliteDriver | undefined;
  private readonly toolGateway: ToolGateway | undefined;
  private readonly searchFn: ResearchSearchFn | undefined;
  private readonly fetchFn: ResearchFetchFn | undefined;
  private readonly now: () => Date;
  private readonly memReports = new Map<string, DeepResearchReport>();
  private opened = false;

  constructor(options: DeepResearchEngineOptions = {}) {
    this.driver = options.driver;
    this.toolGateway = options.toolGateway;
    this.searchFn = options.searchFn;
    this.fetchFn = options.fetchFn;
    this.now = options.now ?? (() => new Date());
  }

  open(): void {
    if (this.opened) return;
    if (this.driver) {
      this.driver.exec(`
        CREATE TABLE IF NOT EXISTS research_reports (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          query TEXT NOT NULL,
          report_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_research_user_created ON research_reports (user_id, created_at DESC);
      `);
    }
    this.opened = true;
  }

  close(): void {
    this.opened = false;
  }

  async runResearch(
    userId: string,
    input: {
      query: string;
      maxSubQueries?: number;
      maxSourcesPerQuery?: number;
      enableFetch?: boolean;
      privacyMode?: PrivacyMode;
    },
  ): Promise<DeepResearchReport> {
    this.open();
    if (input.privacyMode === 'local') {
      throw new PrivacyPolicyViolationError(
        'privacyMode "local" blocks external Deep Research web queries.',
      );
    }
    const query = input.query.trim();
    if (!query) throw new Error('A non-empty research query is required.');

    const subQueries = planSubQueries(query, input.maxSubQueries ?? 3);
    const maxPerQuery = Math.max(1, Math.min(input.maxSourcesPerQuery ?? 3, 10));
    const seenUrls = new Set<string>();
    const sources: ResearchSource[] = [];
    let providerConfigured = true;

    for (const sq of subQueries) {
      let hits: Array<{ url: string; title: string; snippet: string }> = [];
      if (this.searchFn) {
        hits = await this.searchFn(sq, maxPerQuery);
      } else if (this.toolGateway?.hasTool('surface_web_search')) {
        try {
          const exec = await this.toolGateway.execute(
            'surface_web_search',
            { query: sq, maxResults: maxPerQuery },
            { userId, approved: true },
          );
          if (exec.success) {
            const parsed = JSON.parse(String(exec.output)) as { results?: Array<{ url: string; title: string; snippet?: string }> };
            hits = (parsed.results ?? []).map((r) => ({
              url: r.url,
              title: r.title,
              snippet: r.snippet ?? '',
            }));
          } else {
            providerConfigured = false;
          }
        } catch {
          providerConfigured = false;
        }
      } else {
        providerConfigured = false;
      }

      for (const hit of hits) {
        if (!hit.url || seenUrls.has(hit.url)) continue;
        seenUrls.add(hit.url);
        let fetchedExcerpt: string | undefined;
        if (input.enableFetch) {
          if (this.fetchFn) {
            try {
              const fetched = await this.fetchFn(hit.url);
              fetchedExcerpt = fetched.text.slice(0, 600);
            } catch { /* non-fatal */ }
          } else if (this.toolGateway?.hasTool('surface_web_fetch')) {
            try {
              const res = await this.toolGateway.execute(
                'surface_web_fetch',
                { url: hit.url, maxLength: 1000 },
                { userId, approved: true },
              );
              if (res.success) {
                const parsed = JSON.parse(String(res.output)) as { content?: string };
                fetchedExcerpt = parsed.content?.slice(0, 600);
              }
            } catch { /* non-fatal */ }
          }
        }
        sources.push({
          url: hit.url,
          title: hit.title || hit.url,
          snippet: hit.snippet || '',
          ...(fetchedExcerpt ? { fetchedExcerpt } : {}),
          subQuery: sq,
          retrievedAt: this.now().toISOString(),
        });
      }
    }

    const contradictions = detectCrossSourceContradictions(sources);
    const wrappedSources = sources
      .map((s) => `<untrusted_external_content url="${s.url}" title="${s.title}">${s.snippet}${s.fetchedExcerpt ? '\n' + s.fetchedExcerpt : ''}</untrusted_external_content>`)
      .join('\n');
    const sanitizedContext = defaultSanitizer.wrap(wrappedSources || 'No external sources retrieved.');

    const keyFindings = sources.length > 0
      ? sources.slice(0, 6).map((s) => `[${s.title}] (${s.url}): ${s.snippet.slice(0, 220)}`)
      : ['No web search provider configured (configure SEARXNG_BASE_URL, BRAVE_SEARCH_API_KEY, or TAVILY_API_KEY for live web sources).'];

    const executiveSummary = sources.length > 0
      ? `Synthesized ${sources.length} unique source(s) across ${subQueries.length} sub-queries for "${query}". Detected ${contradictions.length} potential cross-source divergence(s).`
      : `Completed Deep Research plan (${subQueries.length} sub-queries) for "${query}" with 0 live sources because no web search provider is configured.`;

    const report: DeepResearchReport = {
      id: randomUUID(),
      userId,
      query,
      subQueries,
      executiveSummary,
      keyFindings,
      contradictions,
      sources,
      sanitizedContext,
      providerConfigured,
      createdAt: this.now().toISOString(),
    };

    if (this.driver) {
      this.driver.run(
        `INSERT INTO research_reports (id, user_id, query, report_json, created_at) VALUES (?, ?, ?, ?, ?)`,
        [report.id, report.userId, report.query, JSON.stringify(report), report.createdAt],
      );
    } else {
      this.memReports.set(report.id, report);
    }

    return report;
  }

  listReports(userId: string, limit = 50): DeepResearchReport[] {
    this.open();
    if (this.driver) {
      const rows = this.driver.all<{ report_json: string }>(
        `SELECT report_json FROM research_reports WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`,
        [userId, Math.max(1, Math.min(limit, 200))],
      );
      return rows.map((r) => JSON.parse(r.report_json) as DeepResearchReport);
    }
    return Array.from(this.memReports.values())
      .filter((r) => r.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getReport(userId: string, reportId: string): DeepResearchReport | undefined {
    this.open();
    if (this.driver) {
      const row = this.driver.get<{ report_json: string }>(
        `SELECT report_json FROM research_reports WHERE id = ? AND user_id = ? LIMIT 1`,
        [reportId, userId],
      );
      return row ? (JSON.parse(row.report_json) as DeepResearchReport) : undefined;
    }
    const existing = this.memReports.get(reportId);
    return existing && existing.userId === userId ? existing : undefined;
  }
}

function detectCrossSourceContradictions(sources: readonly ResearchSource[]): ResearchContradiction[] {
  const contradictions: ResearchContradiction[] = [];
  if (sources.length < 2) return contradictions;
  const positiveRe = /\b(supports|recommended|faster|safe|enabled|improved)\b/i;
  const negativeRe = /\b(not recommended|slower|unsafe|disabled|deprecated|broken)\b/i;
  const pos = sources.find((s) => positiveRe.test(s.snippet));
  const neg = sources.find((s) => negativeRe.test(s.snippet) && s.url !== pos?.url);
  if (pos && neg) {
    contradictions.push({
      topic: 'Claim Divergence',
      sourceA: pos.url,
      sourceB: neg.url,
      detail: `Sources diverge on assessment ("${pos.title}" vs "${neg.title}").`,
    });
  }
  return contradictions;
}
