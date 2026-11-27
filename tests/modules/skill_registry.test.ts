import { describe, expect, it } from 'vitest';
import { validateSkillManifest, type SkillEvalCase, type SkillManifest } from '../../src/modules/skill_registry/manifest.js';
import { FileSystemSkillLoader, SkillRegistry } from '../../src/modules/skill_registry/loader.js';

const skillIds = [
  'coding-software',
  'web-research',
  'education-tutor',
  'data-math',
  'business-strategy',
  'creative-design',
  'cybersecurity-defense',
  'health-wellness-info',
  'legal-policy-research',
  'productivity-accessibility',
];

describe('skill registry', () => {
  it('loads and validates all 10 starter skill packs', async () => {
    const loader = new FileSystemSkillLoader();
    const skills = await loader.loadAllSkillPacks('./skills');
    expect(skills.length).toBe(10);
    const ids = skills.map((s) => s.manifest.id);
    for (const id of skillIds) {
      expect(ids).toContain(id);
    }

    for (const skill of skills) {
      const manifest = skill.manifest;
      expect(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(manifest.id)).toBe(true);
      expect(/^\d+\.\d+\.\d+/.test(manifest.version)).toBe(true);
      expect(Array.isArray(manifest.triggers) && manifest.triggers.length > 0).toBe(true);
      expect(Array.isArray(manifest.domainGuardrails) && manifest.domainGuardrails.length > 0).toBe(true);
      expect(Array.isArray(manifest.evalCases) && manifest.evalCases.length >= 2).toBe(true);
      expect(skill.instructions.trim().length).toBeGreaterThan(0);
    }
  });

  it('rejects malformed manifests', () => {
    expect(() => validateSkillManifest({})).toThrow();
    expect(() => validateSkillManifest({ id: 'Not-Kebab' })).toThrow();
    expect(() => validateSkillManifest({ id: 'bad-id', version: 'not-semver' })).toThrow();
  });

  it('rejects manifests with fewer than 2 eval cases', () => {
    const bad: SkillManifest = {
      id: 'test-skill',
      name: 'Test',
      domain: 'test',
      version: '1.0.0',
      description: 'desc',
      triggers: ['test'],
      recommendedMode: 'normal',
      requiredCapabilities: ['chat'],
      allowedTools: [],
      permissionLevel: 'read_only',
      domainGuardrails: ['guardrail'],
      instructionsFile: 'instructions.md',
      evalCases: [{ prompt: 'p', expectedBehavior: 'b' }] as SkillEvalCase[],
    };
    expect(() => validateSkillManifest(bad)).toThrow();
  });
});

describe('skill registry conflicts', () => {
  it('rejects duplicate skill IDs', async () => {
    const loader = new FileSystemSkillLoader();
    const registry = new SkillRegistry({ loader, knownToolNames: [] });
    const skill = await loader.loadSkillPack('./skills/coding-software');
    registry.registerSkill(skill);
    expect(() => registry.registerSkill(skill)).toThrow(/Duplicate skill ID/i);
  });

  it('rejects unknown tool names', async () => {
    const loader = new FileSystemSkillLoader();
    const registry = new SkillRegistry({ loader, knownToolNames: ['allowed-tool'] });
    const skill = await loader.loadSkillPack('./skills/coding-software');
    expect(() => registry.registerSkill(skill)).toThrow(/unknown tool/i);
  });

  it('matches intent to a skill via registry', async () => {
    const loader = new FileSystemSkillLoader();
    const registry = new SkillRegistry({ loader });
    await registry.loadAllSkillPacks('./skills');
    const match = registry.matchIntent('debug this code issue');
    expect(match?.skill.manifest.id).toBe('coding-software');
  });
});