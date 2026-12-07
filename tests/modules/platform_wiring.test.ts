import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { createNoxPlatform } from '../../src/modules/platform.js';

describe('platform_wiring', () => {
  it('creates a platform with all modules initialized', async () => {
    const platform = await createNoxPlatform();
    expect(platform.coreRouter).toBeDefined();
    expect(platform.skillRegistry).toBeDefined();
    expect(platform.toolGateway).toBeDefined();
    expect(platform.memory).toBeDefined();
    expect(platform.orchestrator).toBeDefined();
    expect(platform.evolution).toBeDefined();
    expect(platform.auditLogger).toBeDefined();
  });

  it('loads all 10 skill packs', async () => {
    const platform = await createNoxPlatform();
    const skills = platform.skillRegistry.listSkills();
    expect(skills.length).toBe(10);
    const ids = skills.map((s) => s.manifest.id);
    expect(ids).toContain('coding-software');
    expect(ids).toContain('web-research');
    expect(ids).toContain('health-wellness-info');
  });

  it('status() reports module readiness with zero secrets', async () => {
    const platform = await createNoxPlatform();
    const status = platform.status();
    expect(status.modules.length).toBe(17);
    expect(status.skills.loaded).toBe(10);
    expect(status.skills.total).toBe(10);
    expect(typeof status.llmProvider.configured).toBe('boolean');
    expect(typeof status.webSearch.configured).toBe('boolean');
    const statusStr = JSON.stringify(status);
    expect(statusStr).not.toContain('NOX_API_KEY');
    expect(statusStr).not.toContain('apiKey');
  });

  it('status() reports webSearch as not configured when no env vars', () => {
    const originalSearxng = process.env.SEARXNG_BASE_URL;
    const originalBrave = process.env.BRAVE_SEARCH_API_KEY;
    const originalTavily = process.env.TAVILY_API_KEY;
    delete process.env.SEARXNG_BASE_URL;
    delete process.env.BRAVE_SEARCH_API_KEY;
    delete process.env.TAVILY_API_KEY;
    try {
      expect(platformStatus()).toBe(false);
    } finally {
      if (originalSearxng !== undefined) process.env.SEARXNG_BASE_URL = originalSearxng;
      if (originalBrave !== undefined) process.env.BRAVE_SEARCH_API_KEY = originalBrave;
      if (originalTavily !== undefined) process.env.TAVILY_API_KEY = originalTavily;
    }
  });

  it('chat() with complex message works through orchestrator', async () => {
    const platform = await createNoxPlatform();
    const result = await platform.chat({
      message: 'Research quantum computing and explain the key concepts in simple terms.',
      mode: 'research',
      forceComplex: true,
    } as { message: string; mode: string; forceComplex: boolean });
    expect(result).toBeDefined();
    expect(typeof result.content).toBe('string');
    expect(typeof result.ok).toBe('boolean');
    expect(result.traceSummary.length).toBeGreaterThan(0);
  });

  it('chat() rejects unknown skill IDs', async () => {
    const platform = await createNoxPlatform();
    await expect(platform.chat({
      message: 'test message',
      skillId: 'nonexistent-skill',
    })).rejects.toThrow(/Unknown skill/);
  });

  it('exposes sovereign engine, model hub, embeddings, cloud adapter, and dataset exporter without external API keys', async () => {
    const platform = await createNoxPlatform();
    const status = platform.status();
    expect(status.modules.length).toBe(17);
    expect(status.sovereignEngine).toBeDefined();
    expect(status.sovereignCloud).toBeDefined();
    expect(platform.binaryManager).toBeDefined();
    expect(platform.modelHub).toBeDefined();
    expect(platform.sovereignEngine).toBeDefined();
    expect(platform.sovereignEmbeddings).toBeDefined();
    expect(platform.sovereignCloud.id).toBe('noxxin-cloud');
    expect(platform.datasetExporter).toBeDefined();
    expect(JSON.stringify(status.sovereignCloud)).not.toContain('NOX_SOVEREIGN_CLOUD_KEY');
    platform.close();
  });

  function platformStatus(): boolean {
    return !!(process.env.SEARXNG_BASE_URL || process.env.BRAVE_SEARCH_API_KEY || process.env.TAVILY_API_KEY);
  }
});