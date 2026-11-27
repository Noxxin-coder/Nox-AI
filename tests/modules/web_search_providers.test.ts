import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { SearXNGProvider, BraveSearchProvider, TavilyProvider, resolveWebSearchProvider } from '../../src/modules/tool_gateway/web_search_providers.js';
import { ProviderNotConfiguredError } from '../../src/modules/core_router/errors.js';
import type { SearchHttpTransport } from '../../src/modules/tool_gateway/web_search_providers.js';

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('web_search_providers', () => {
  let originalEnv: Record<string, string | undefined>;

  beforeEach(() => {
    originalEnv = {
      SEARXNG_BASE_URL: process.env.SEARXNG_BASE_URL,
      BRAVE_SEARCH_API_KEY: process.env.BRAVE_SEARCH_API_KEY,
      TAVILY_API_KEY: process.env.TAVILY_API_KEY,
    };
    delete process.env.SEARXNG_BASE_URL;
    delete process.env.BRAVE_SEARCH_API_KEY;
    delete process.env.TAVILY_API_KEY;
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value !== undefined) {
        process.env[key] = value;
      } else {
        delete process.env[key];
      }
    }
  });

  it('returns undefined when no provider configured', () => {
    expect(resolveWebSearchProvider()).toBeUndefined();
  });

  it('resolves SearXNG provider when SEARXNG_BASE_URL is set', () => {
    process.env.SEARXNG_BASE_URL = 'https://searx.example.com';
    const provider = resolveWebSearchProvider();
    expect(provider?.name).toBe('searxng');
  });

  it('resolves Brave provider when BRAVE_SEARCH_API_KEY is set', () => {
    process.env.BRAVE_SEARCH_API_KEY = 'test-key';
    const provider = resolveWebSearchProvider();
    expect(provider?.name).toBe('brave');
  });

  it('resolves Tavily provider when TAVILY_API_KEY is set', () => {
    process.env.TAVILY_API_KEY = 'test-key';
    const provider = resolveWebSearchProvider();
    expect(provider?.name).toBe('tavily');
  });

  it('parses SearXNG JSON response correctly', async () => {
    const transport: SearchHttpTransport = async () => {
      return makeJsonResponse({
        results: [
          { url: 'https://example.com/1', title: 'Result 1', content: 'Content 1' },
          { url: 'https://example.com/2', title: 'Result 2', content: 'Content 2' },
        ],
      });
    };
    const provider = new SearXNGProvider('https://searx.example.com', transport);
    const result = await provider.search('test query');
    expect(result.provider).toBe('searxng');
    expect(result.results.length).toBe(2);
    expect(result.results[0]?.title).toBe('Result 1');
    expect(result.results[0]?.url).toBe('https://example.com/1');
  });

  it('parses Brave Search JSON response correctly', async () => {
    const transport: SearchHttpTransport = async () => {
      return makeJsonResponse({
        web: {
          results: [
            { url: 'https://example.com/1', title: 'Brave Result', description: 'Brave content' },
          ],
        },
      });
    };
    const provider = new BraveSearchProvider('test-key', transport);
    const result = await provider.search('test query');
    expect(result.provider).toBe('brave');
    expect(result.results.length).toBe(1);
    expect(result.results[0]?.title).toBe('Brave Result');
    expect(result.results[0]?.snippet).toBe('Brave content');
  });

  it('parses Tavily JSON response correctly', async () => {
    const transport: SearchHttpTransport = async () => {
      return makeJsonResponse({
        results: [
          { url: 'https://example.com/1', title: 'Tavily Result', content: 'Tavily content' },
        ],
      });
    };
    const provider = new TavilyProvider('test-key', transport);
    const result = await provider.search('test query');
    expect(result.provider).toBe('tavily');
    expect(result.results.length).toBe(1);
    expect(result.results[0]?.title).toBe('Tavily Result');
    expect(result.results[0]?.snippet).toBe('Tavily content');
  });

  it('throws on non-OK response', async () => {
    const transport: SearchHttpTransport = async () => {
      return makeJsonResponse({ error: 'unauthorized' }, 401);
    };
    const provider = new SearXNGProvider('https://searx.example.com', transport);
    await expect(provider.search('test')).rejects.toThrow(/HTTP 401/);
  });
});