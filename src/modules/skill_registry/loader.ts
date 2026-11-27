import {
  readFile,
  readdir,
  stat,
} from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  validateSkillManifest,
  scoreIntentAgainstSkill,
  type LoadedSkill,
  type SkillManifest,
  type SkillMatchResult,
  type SkillValidationError,
  type SkillEvalCase,
  type SkillPermissionLevel,
} from './manifest.js';

export interface SkillPackLoader {
  loadSkillPack(sourcePath: string): Promise<LoadedSkill>;
  loadAllSkillPacks(directory: string): Promise<LoadedSkill[]>;
}

export interface SkillRegistryOptions {
  readonly loader: SkillPackLoader;
  readonly knownToolNames?: readonly string[];
  readonly allowedDuplicateIds?: readonly string[];
}

export class FileSystemSkillLoader implements SkillPackLoader {
  async loadSkillPack(sourcePath: string): Promise<LoadedSkill> {
    const resolved = resolve(sourcePath);
    const manifestPath = join(resolved, 'manifest.json');
    let manifestJson: unknown;
    try {
      manifestJson = JSON.parse(await readFile(manifestPath, 'utf8'));
    } catch (error) {
      throw new Error(`Could not load skill manifest from ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const manifest = validateSkillManifest(manifestJson, manifestJson && typeof manifestJson === 'object' && 'id' in manifestJson ? String(manifestJson.id) : undefined);
    const instructionsPath = join(resolved, manifest.instructionsFile);
    let instructions: string;
    try {
      instructions = await readFile(instructionsPath, 'utf8');
    } catch (error) {
      throw new Error(`Skill "${manifest.id}" missing instructions file: ${manifest.instructionsFile} at ${instructionsPath}. ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!instructions.trim()) {
      throw new Error(`Skill "${manifest.id}" instructions file is empty.`);
    }
    return { manifest, instructions, sourcePath: resolved };
  }

  async loadAllSkillPacks(directory: string): Promise<LoadedSkill[]> {
    let entries: string[];
    try {
      const dirents = await readdir(directory, { withFileTypes: true });
      entries = dirents.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    } catch (error) {
      throw new Error(`Skill packs directory not found: ${directory}. ${error instanceof Error ? error.message : String(error)}`);
    }
    const loaded: LoadedSkill[] = [];
    for (const name of entries.sort()) {
      const skill = await this.loadSkillPack(join(directory, name));
      loaded.push(skill);
    }
    return loaded;
  }
}

export class SkillRegistry {
  private readonly loader: SkillPackLoader;
  private readonly knownToolNames: Set<string>;
  private readonly skills: Map<string, LoadedSkill>;

  constructor(options: SkillRegistryOptions) {
    this.loader = options.loader;
    this.knownToolNames = new Set(options.knownToolNames ?? []);
    this.skills = new Map();
  }

  async loadSkillPack(sourcePath: string): Promise<void> {
    const loaded = await this.loader.loadSkillPack(sourcePath);
    this.registerSkill(loaded);
  }

  async loadAllSkillPacks(directory: string): Promise<void> {
    const loaded = await this.loader.loadAllSkillPacks(directory);
    for (const skill of loaded) {
      this.registerSkill(skill);
    }
  }

  registerSkill(skill: LoadedSkill): void {
    const id = skill.manifest.id;
    if (this.skills.has(id)) {
      throw new Error(`Duplicate skill ID "${id}". Existing skill already registered; rejecting skill pack at "${skill.sourcePath}".`);
    }
    if (this.knownToolNames.size > 0) {
      for (const tool of skill.manifest.allowedTools) {
        if (!this.knownToolNames.has(tool)) {
          throw new Error(`Skill "${id}" requests unknown tool "${tool}". Least-privilege tool list rejected.`);
        }
      }
    }
    this.skills.set(id, skill);
  }

  getSkill(id: string): LoadedSkill | undefined {
    return this.skills.get(id);
  }

  listSkills(): LoadedSkill[] {
    return Array.from(this.skills.values());
  }

  matchIntent(intent: string): SkillMatchResult | undefined {
    let best: import('./manifest.js').SkillMatchResult | undefined;
    for (const skill of this.skills.values()) {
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

  hasSkill(id: string): boolean {
    return this.skills.has(id);
  }
}

export {
  validateSkillManifest,
  type SkillManifest,
  type SkillValidationError,
  type SkillEvalCase,
  type SkillPermissionLevel,
  type SkillMatchResult,
  type LoadedSkill,
};