import { scoreIntentAgainstSkill, type LoadedSkill, type SkillManifest } from './manifest.js';

export interface SkillMatchResult {
  readonly skill: LoadedSkill;
  readonly score: number;
  readonly matchReason: string;
}

export interface IntentMatcherOptions {
  readonly skills: ReadonlyMap<string, LoadedSkill>;
}

export function matchIntent(intent: string, options: IntentMatcherOptions): SkillMatchResult | undefined {
  let best: SkillMatchResult | undefined;
  for (const skill of options.skills.values()) {
    const scored = scoreIntentAgainstSkill(intent, skill.manifest);
    if (scored === null) {
      continue;
    }
    if (best === undefined || scored.score > best.score) {
      best = { skill, score: scored.score, matchReason: scored.reason };
    }
  }
  return best;
}

export function getDomainForSkill(skill: LoadedSkill): string {
  return skill.manifest.domain;
}

export function getGuardrailsForSkill(skill: LoadedSkill): string[] {
  return [...skill.manifest.domainGuardrails];
}