export type SkillPermissionLevel = 'read_only' | 'user_confirm' | 'elevated_confirm';

export interface SkillEvalCase {
  readonly prompt: string;
  readonly expectedBehavior: string;
}

export interface SkillManifest {
  readonly id: string;
  readonly name: string;
  readonly domain: string;
  readonly version: string;
  readonly description: string;
  readonly triggers: readonly string[];
  readonly recommendedMode: string;
  readonly requiredCapabilities: readonly string[];
  readonly allowedTools: readonly string[];
  readonly permissionLevel: SkillPermissionLevel;
  readonly domainGuardrails: readonly string[];
  readonly instructionsFile: string;
  readonly evalCases: readonly SkillEvalCase[];
}

export interface LoadedSkill {
  readonly manifest: SkillManifest;
  readonly instructions: string;
  readonly sourcePath: string;
}

export class SkillValidationError extends Error {
  constructor(public readonly skillId: string | undefined, message: string) {
    super(`Skill validation failed${skillId ? ` for "${skillId}"` : ''}: ${message}`);
    this.name = 'SkillValidationError';
  }
}

export const KEBAB_CASE_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
export const MODES = [
  'normal',
  'expert',
  'research',
  'teacher',
  'creative',
  'developer',
  'analyst',
  'autonomous',
  'critical',
  'concise',
  'deep_think',
] as const;

function isKnownMode(mode: string): mode is (typeof MODES)[number] {
  return MODES.includes(mode as any);
}

export function validateSkillManifest(input: unknown, skillId?: string): SkillManifest {
  const required = ['id', 'name', 'domain', 'version', 'description', 'triggers', 'recommendedMode', 'requiredCapabilities', 'allowedTools', 'permissionLevel', 'domainGuardrails', 'instructionsFile', 'evalCases'];

  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new SkillValidationError(skillId, 'Manifest must be a JSON object.');
  }

  const record = input as Record<string, unknown>;
  for (const field of required) {
    if (!(field in record)) {
      throw new SkillValidationError(skillId, `Missing required field: ${field}.`);
    }
  }

  const id = record.id;
  if (typeof id !== 'string' || !KEBAB_CASE_PATTERN.test(id)) {
    throw new SkillValidationError(skillId, `Field "id" must be kebab-case (e.g., "coding-software"); got "${String(id)}".`);
  }

  const version = record.version;
  if (typeof version !== 'string' || !SEMVER_PATTERN.test(version)) {
    throw new SkillValidationError(skillId, `Field "version" must be semver (e.g., "1.0.0"); got "${String(version)}".`);
  }

  const recommendedMode = record.recommendedMode;
  if (typeof recommendedMode !== 'string' || !isKnownMode(recommendedMode)) {
    throw new SkillValidationError(skillId, `Field "recommendedMode" must be one of: ${MODES.join(', ')}; got "${String(recommendedMode)}".`);
  }

  const permissionLevel = record.permissionLevel;
  if (typeof permissionLevel !== 'string' || !['read_only', 'user_confirm', 'elevated_confirm'].includes(permissionLevel)) {
    throw new SkillValidationError(skillId, `Field "permissionLevel" must be read_only, user_confirm, or elevated_confirm; got "${String(permissionLevel)}".`);
  }

  const triggers = record.triggers;
  if (!Array.isArray(triggers) || triggers.length === 0 || triggers.some((t) => typeof t !== 'string' || !t.trim())) {
    throw new SkillValidationError(skillId, 'Field "triggers" must be a non-empty array of non-empty strings.');
  }

  const requiredCapabilities = record.requiredCapabilities;
  if (!Array.isArray(requiredCapabilities) || requiredCapabilities.some((c) => typeof c !== 'string')) {
    throw new SkillValidationError(skillId, 'Field "requiredCapabilities" must be an array of strings.');
  }

  const allowedTools = record.allowedTools;
  if (!Array.isArray(allowedTools) || allowedTools.some((t) => typeof t !== 'string' || !t.trim())) {
    throw new SkillValidationError(skillId, 'Field "allowedTools" must be an array of non-empty strings.');
  }

  const guardrails = record.domainGuardrails;
  if (!Array.isArray(guardrails) || guardrails.some((g) => typeof g !== 'string' || !g.trim())) {
    throw new SkillValidationError(skillId, 'Field "domainGuardrails" must be an array of non-empty strings.');
  }

  const instructionsFile = record.instructionsFile;
  if (typeof instructionsFile !== 'string' || !instructionsFile.trim()) {
    throw new SkillValidationError(skillId, 'Field "instructionsFile" must be a non-empty string.');
  }

  const evalCases = record.evalCases;
  if (!Array.isArray(evalCases) || evalCases.length < 2 || evalCases.some((c) => !isEvalCase(c))) {
    throw new SkillValidationError(skillId, 'Field "evalCases" must contain at least 2 cases with prompt and expectedBehavior strings.');
  }

  return {
    id,
    name: String(record.name),
    domain: String(record.domain),
    version,
    description: String(record.description),
    triggers: triggers as string[],
    recommendedMode,
    requiredCapabilities: requiredCapabilities as string[],
    allowedTools: allowedTools as string[],
    permissionLevel: permissionLevel as SkillPermissionLevel,
    domainGuardrails: guardrails as string[],
    instructionsFile,
    evalCases: evalCases as SkillEvalCase[],
  };
}

function isEvalCase(value: unknown): value is SkillEvalCase {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).prompt === 'string' &&
    typeof (value as Record<string, unknown>).expectedBehavior === 'string'
  );
}

export interface SkillMatchResult {
  readonly skill: LoadedSkill;
  readonly score: number;
  readonly matchReason: string;
}

export function scoreIntentAgainstSkill(intent: string, manifest: SkillManifest): { score: number; reason: string } | null {
  const normalizedIntent = intent.toLowerCase();
  const triggerMatches = manifest.triggers.filter((trigger) => normalizedIntent.includes(trigger.toLowerCase())).length;
  if (triggerMatches === 0) {
    return null;
  }
  const score = triggerMatches / manifest.triggers.length;
  return {
    score,
    reason: `Matched ${triggerMatches} of ${manifest.triggers.length} trigger keyword(s) for domain "${manifest.domain}".`,
  };
}