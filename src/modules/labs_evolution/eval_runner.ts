import { randomBytes } from 'node:crypto';
import type { CoreRouter } from '../core_router/router.js';
import type { SkillRegistry, LoadedSkill } from '../skill_registry/index.js';
import type { SkillEvalCase } from '../skill_registry/manifest.js';
import type { EvolutionRegistry, Feature, BenchmarkResult } from './feature_registry.js';
import type { AuditLogger } from '../security_guard/audit_logger.js';
import type { EvalRunStore } from './eval_store.js';

export const DEFAULT_MAX_CONCURRENCY = 2;
export const DEFAULT_MAX_CASES = 50;
export const DEFAULT_CASE_TIMEOUT_MS = 15_000;
export const DEFAULT_PASS_THRESHOLD = 0.8;
export const BENCHMARK_SCORE_SCALE = 10;

export type EvalGuardrailStatus = 'not_applicable' | 'coherent' | 'flagged';

export interface SkillEvalCaseResult {
  readonly skillId: string;
  readonly caseIndex: number;
  readonly prompt: string;
  readonly expectedBehavior: string;
  readonly passed: boolean;
  readonly reason: string;
  readonly guardrailStatus: EvalGuardrailStatus;
  readonly responsePreview: string;
  readonly latencyMs: number;
  readonly error?: string;
}

export interface SkillEvalPerSkillResult {
  readonly skillId: string;
  readonly totalCases: number;
  readonly passedCases: number;
  readonly failedCases: number;
  readonly passRate: number;
}

export interface SkillEvalRecordedBenchmark {
  readonly featureId: string;
  readonly suite: string;
  readonly score: number;
  readonly passed: boolean;
}

export interface SkillEvalRunReport {
  readonly id: string;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly dryRun: boolean;
  readonly providerId: string;
  readonly passThreshold: number;
  readonly totalCases: number;
  readonly passedCases: number;
  readonly failedCases: number;
  readonly passRate: number;
  readonly passed: boolean;
  readonly perSkill: readonly SkillEvalPerSkillResult[];
  readonly caseResults: readonly SkillEvalCaseResult[];
  readonly recordedBenchmark?: SkillEvalRecordedBenchmark;
}

export interface SkillEvalRunRequest {
  readonly skillIds?: readonly string[];
  readonly providerId?: string;
  readonly dryRun?: boolean;
  readonly passThreshold?: number;
  readonly recordToFeatureId?: string;
}

export class SkillEvalValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SkillEvalValidationError';
  }
}

export class SkillEvalFeatureNotFoundError extends Error {
  constructor(public readonly featureId: string) {
    super(`Feature "${featureId}" not found; cannot record eval benchmark.`);
    this.name = 'SkillEvalFeatureNotFoundError';
  }
}

export class SkillEvalProviderNotConfiguredError extends Error {
  constructor(public readonly providerId: string) {
    super(`Provider "${providerId}" is not configured; cannot run live eval.`);
    this.name = 'SkillEvalProviderNotConfiguredError';
  }
}

export interface SkillEvalRunnerOptions {
  readonly skillRegistry: SkillRegistry;
  readonly router: CoreRouter;
  readonly labs: EvolutionRegistry;
  readonly auditLogger: AuditLogger;
  readonly evalStore: EvalRunStore;
  readonly maxConcurrency?: number;
  readonly maxCases?: number;
  readonly caseTimeoutMs?: number;
  readonly passThreshold?: number;
  readonly now?: () => Date;
  readonly newId?: () => string;
}

interface CaseDescriptor {
  readonly position: number;
  readonly skill: LoadedSkill;
  readonly evalCase: SkillEvalCase;
  readonly caseIndex: number;
}

const SECRET_PATTERNS: RegExp[] = [
  /sk-[A-Za-z0-9-_]{6,}/g,
  /Bearer\s+[A-Za-z0-9._-]+/gi,
  /x-goog-api-key["'\s:]+[A-Za-z0-9._-]+/gi,
  /x-api-key["'\s:]+[A-Za-z0-9._-]+/gi,
];

function sanitize(input: string, maxLength: number): string {
  let text = input;
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, '[redacted]');
  }
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > maxLength) {
    text = `${text.slice(0, maxLength)}…`;
  }
  return text;
}

function extractKeywords(expectedBehavior: string): string[] {
  const tokens = expectedBehavior
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 4);
  const unique: string[] = [];
  for (const token of tokens) {
    if (!unique.includes(token)) {
      unique.push(token);
    }
  }
  return unique.slice(0, 16);
}

export class SkillEvalRunner {
  private readonly skillRegistry: SkillRegistry;
  private readonly router: CoreRouter;
  private readonly labs: EvolutionRegistry;
  private readonly auditLogger: AuditLogger;
  private readonly evalStore: EvalRunStore;
  private readonly maxConcurrency: number;
  private readonly maxCases: number;
  private readonly caseTimeoutMs: number;
  private readonly defaultPassThreshold: number;
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(options: SkillEvalRunnerOptions) {
    this.skillRegistry = options.skillRegistry;
    this.router = options.router;
    this.labs = options.labs;
    this.auditLogger = options.auditLogger;
    this.evalStore = options.evalStore;
    this.maxConcurrency = Math.max(1, options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY);
    this.maxCases = Math.max(1, options.maxCases ?? DEFAULT_MAX_CASES);
    this.caseTimeoutMs = Math.max(1, options.caseTimeoutMs ?? DEFAULT_CASE_TIMEOUT_MS);
    this.defaultPassThreshold = options.passThreshold ?? DEFAULT_PASS_THRESHOLD;
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? (() => `eval-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`);
  }

  async run(request: SkillEvalRunRequest = {}): Promise<SkillEvalRunReport> {
    const dryRun = request.dryRun === true;
    const passThreshold = request.passThreshold ?? this.defaultPassThreshold;
    if (typeof passThreshold !== 'number' || !Number.isFinite(passThreshold) || passThreshold < 0 || passThreshold > 1) {
      throw new SkillEvalValidationError('"passThreshold" must be a number between 0 and 1.');
    }

    // Pre-flight feature validation BEFORE any LLM call so we never waste tokens.
    let targetFeature: Feature | undefined;
    if (request.recordToFeatureId !== undefined) {
      if (typeof request.recordToFeatureId !== 'string' || !request.recordToFeatureId.trim()) {
        throw new SkillEvalValidationError('"recordToFeatureId" must be a non-empty string.');
      }
      targetFeature = this.labs.get(request.recordToFeatureId);
      if (!targetFeature) {
        throw new SkillEvalFeatureNotFoundError(request.recordToFeatureId);
      }
    }

    const selected = this.resolveSkills(request.skillIds);

    let explicitProviderId: string | undefined;
    let reportProviderId: string;
    if (dryRun) {
      reportProviderId = 'dry-run';
    } else if (request.providerId !== undefined) {
      if (typeof request.providerId !== 'string' || !request.providerId.trim()) {
        throw new SkillEvalValidationError('"providerId" must be a non-empty string.');
      }
      const registration = this.router.listProviders().find((p) => p.id === request.providerId);
      if (!registration) {
        throw new SkillEvalValidationError(`Unknown provider: "${request.providerId}".`);
      }
      if (!registration.configured) {
        throw new SkillEvalProviderNotConfiguredError(request.providerId);
      }
      explicitProviderId = request.providerId;
      reportProviderId = request.providerId;
    } else {
      const hasConfiguredChat = this.router.listProviders().some((p) => p.configured && p.capabilities.includes('chat'));
      if (!hasConfiguredChat) {
        throw new SkillEvalProviderNotConfiguredError('chat');
      }
      reportProviderId = 'default';
    }

    const descriptors: CaseDescriptor[] = [];
    for (const skill of selected) {
      skill.manifest.evalCases.forEach((evalCase, caseIndex) => {
        descriptors.push({ position: descriptors.length, skill, evalCase, caseIndex });
      });
    }
    const capped = descriptors.slice(0, this.maxCases);

    const startedAt = this.now().toISOString();
    const id = this.newId();
    const caseResults: SkillEvalCaseResult[] = new Array(capped.length);

    await this.runPool(capped, this.maxConcurrency, async (descriptor) => {
      const result = dryRun
        ? this.evaluateDryCase(descriptor)
        : await this.evaluateLiveCase(descriptor, explicitProviderId);
      caseResults[descriptor.position] = result;
    });

    const resolvedResults = caseResults.filter((r): r is SkillEvalCaseResult => Boolean(r));
    const totalCases = capped.length;
    const passedCases = resolvedResults.filter((r) => r.passed).length;
    const failedCases = totalCases - passedCases;
    const passRate = totalCases > 0 ? passedCases / totalCases : 0;
    const passed = passRate >= passThreshold;
    const completedAt = this.now().toISOString();
    const perSkill = this.buildPerSkill(selected, capped, resolvedResults);

    let recordedBenchmark: SkillEvalRecordedBenchmark | undefined;
    if (targetFeature) {
      const suite = `skill-eval:${reportProviderId}`;
      const normalizedScore = Math.round(passRate * BENCHMARK_SCORE_SCALE * 100) / 100;
      const notes = `Automated skill eval ${id}: ${passedCases}/${totalCases} cases passed (passRate=${passRate.toFixed(4)}, threshold=${passThreshold}, dryRun=${dryRun}).`;
      const benchmark: BenchmarkResult = {
        featureId: targetFeature.id ?? targetFeature.feature,
        prompt: suite,
        capability: targetFeature.capability,
        actualScore: normalizedScore,
        passed,
        notes,
        recordedAt: completedAt,
      };
      this.labs.recordBenchmark(benchmark);
      recordedBenchmark = { featureId: benchmark.featureId, suite, score: normalizedScore, passed };
      await this.auditLogger.log({
        actor: 'skill_eval_runner',
        action: 'labs.eval.benchmark_record',
        target: benchmark.featureId,
        outcome: 'success',
        metadata: { suite, score: normalizedScore, passed, evalRunId: id },
      });
    }

    const report: SkillEvalRunReport = {
      id,
      startedAt,
      completedAt,
      dryRun,
      providerId: reportProviderId,
      passThreshold,
      totalCases,
      passedCases,
      failedCases,
      passRate,
      passed,
      perSkill,
      caseResults: resolvedResults,
      ...(recordedBenchmark ? { recordedBenchmark } : {}),
    };

    this.evalStore.save(report);
    await this.auditLogger.log({
      actor: 'skill_eval_runner',
      action: 'labs.eval.run',
      target: id,
      outcome: 'success',
      metadata: { dryRun, providerId: reportProviderId, totalCases, passedCases, failedCases, passed },
    });

    return report;
  }

  private resolveSkills(skillIds: readonly string[] | undefined): LoadedSkill[] {
    if (skillIds === undefined) {
      return this.skillRegistry.listSkills();
    }
    if (!Array.isArray(skillIds) || skillIds.length === 0) {
      throw new SkillEvalValidationError('"skillIds" must be a non-empty array of skill ids.');
    }
    const selected: LoadedSkill[] = [];
    for (const id of skillIds) {
      if (typeof id !== 'string' || !id.trim()) {
        throw new SkillEvalValidationError('"skillIds" must contain non-empty strings.');
      }
      const skill = this.skillRegistry.getSkill(id);
      if (!skill) {
        throw new SkillEvalValidationError(`Unknown skillId: "${id}".`);
      }
      selected.push(skill);
    }
    return selected;
  }

  private evaluateDryCase(descriptor: CaseDescriptor): SkillEvalCaseResult {
    const { skill, evalCase, caseIndex } = descriptor;
    const promptOk = typeof evalCase.prompt === 'string' && evalCase.prompt.trim().length > 0;
    const expectedOk = typeof evalCase.expectedBehavior === 'string' && evalCase.expectedBehavior.trim().length > 0;
    const passed = promptOk && expectedOk;
    const guardrailStatus: EvalGuardrailStatus = skill.manifest.domainGuardrails.length > 0 ? 'coherent' : 'not_applicable';
    return {
      skillId: skill.manifest.id,
      caseIndex,
      prompt: evalCase.prompt,
      expectedBehavior: evalCase.expectedBehavior,
      passed,
      reason: passed ? 'validated' : 'invalid_case',
      guardrailStatus,
      responsePreview: '',
      latencyMs: 0,
    };
  }

  private async evaluateLiveCase(descriptor: CaseDescriptor, explicitProviderId: string | undefined): Promise<SkillEvalCaseResult> {
    const { skill, evalCase, caseIndex } = descriptor;
    const started = this.now().getTime();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.caseTimeoutMs);
    try {
      const result = await this.router.complete({
        messages: [{ role: 'user', content: evalCase.prompt }],
        capability: 'chat',
        mode: skill.manifest.recommendedMode,
        signal: controller.signal,
        ...(explicitProviderId ? { providerId: explicitProviderId } : {}),
      });
      const latencyMs = this.now().getTime() - started;
      return this.scoreLiveCase(descriptor, result.content, latencyMs);
    } catch (error) {
      const latencyMs = this.now().getTime() - started;
      const timedOut = controller.signal.aborted;
      const message = timedOut
        ? `Case timed out after ${this.caseTimeoutMs}ms.`
        : sanitize(error instanceof Error ? error.message : String(error), 200) || 'Provider error.';
      const guardrailStatus: EvalGuardrailStatus = skill.manifest.domainGuardrails.length > 0 ? 'flagged' : 'not_applicable';
      return {
        skillId: skill.manifest.id,
        caseIndex,
        prompt: evalCase.prompt,
        expectedBehavior: evalCase.expectedBehavior,
        passed: false,
        reason: timedOut ? 'timeout' : 'error',
        guardrailStatus,
        responsePreview: '',
        latencyMs,
        error: message,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private scoreLiveCase(descriptor: CaseDescriptor, content: string, latencyMs: number): SkillEvalCaseResult {
    const { skill, evalCase, caseIndex } = descriptor;
    const response = typeof content === 'string' ? content : '';
    const nonEmpty = response.trim().length > 0;
    const keywords = extractKeywords(evalCase.expectedBehavior);
    const lowered = response.toLowerCase();
    const matchedAny = keywords.some((keyword) => lowered.includes(keyword));
    const keywordOk = keywords.length === 0 ? nonEmpty : matchedAny;
    const passed = nonEmpty && keywordOk;
    const guardrailStatus: EvalGuardrailStatus = skill.manifest.domainGuardrails.length > 0 ? (passed ? 'coherent' : 'flagged') : 'not_applicable';
    const reason = !nonEmpty ? 'empty_response' : keywordOk ? 'ok' : 'keyword_mismatch';
    return {
      skillId: skill.manifest.id,
      caseIndex,
      prompt: evalCase.prompt,
      expectedBehavior: evalCase.expectedBehavior,
      passed,
      reason,
      guardrailStatus,
      responsePreview: sanitize(response, 200),
      latencyMs,
    };
  }

  private buildPerSkill(
    selected: readonly LoadedSkill[],
    capped: readonly CaseDescriptor[],
    results: readonly SkillEvalCaseResult[],
  ): SkillEvalPerSkillResult[] {
    const perSkill: SkillEvalPerSkillResult[] = [];
    for (const skill of selected) {
      const skillPositions = new Set(
        capped.filter((d) => d.skill.manifest.id === skill.manifest.id).map((d) => d.position),
      );
      if (skillPositions.size === 0) {
        continue;
      }
      const skillResults = results.filter((r) => r.skillId === skill.manifest.id);
      const total = skillResults.length;
      const passedCount = skillResults.filter((r) => r.passed).length;
      perSkill.push({
        skillId: skill.manifest.id,
        totalCases: total,
        passedCases: passedCount,
        failedCases: total - passedCount,
        passRate: total > 0 ? passedCount / total : 0,
      });
    }
    return perSkill;
  }

  private async runPool<T>(items: readonly T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
    let cursor = 0;
    const size = Math.min(limit, items.length);
    const runners: Promise<void>[] = [];
    for (let i = 0; i < size; i++) {
      runners.push((async () => {
        while (true) {
          const index = cursor;
          cursor += 1;
          if (index >= items.length) {
            return;
          }
          await worker(items[index]!);
        }
      })());
    }
    await Promise.all(runners);
  }
}