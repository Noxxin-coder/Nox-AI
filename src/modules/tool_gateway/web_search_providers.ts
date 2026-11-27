import { ProviderNotConfiguredError } from '../core_router/errors.js';

export interface SearchCitation {
  readonly url: string;
  readonly title: string;
  readonly snippet: string;
  readonly publishedDate?: string;
}

export interface SearchResult {
  readonly provider: string;
  readonly query: string;
  readonly results: SearchCitation[];
  readonly retrievedAt: string;
}

export interface SearchOptions {
  readonly maxResults?: number;
  readonly abortSignal?: AbortSignal;
}

export interface WebSearchProvider {
  readonly name: string;
  readonly configured: boolean;
  search(query: string, options?: SearchOptions): Promise<SearchResult>;
}

export interface SearchHttpTransport {
  (url: string, init?: RequestInit): Promise<Response>;
}

function defaultTransport(url: string, init?: RequestInit): Promise<Response> {
  return fetch(url, init);
}

const MAX_RESULTS = 10;

function resolveTransport(transport?: SearchHttpTransport): SearchHttpTransport {
  return transport ?? defaultTransport;
}

function extractBraveResults(json: unknown): SearchCitation[] {
  const record = json as Record<string, unknown>;
  const web = record.web as { results?: Array<Record<string, unknown>> } | undefined;
  const items = web?.results ?? [];
  const results: SearchCitation[] = [];
  for (const item of items) {
    if (results.length >= MAX_RESULTS) break;
    const url = typeof item.url === 'string' ? item.url : undefined;
    const title = typeof item.title === 'string' ? item.title : undefined;
    const description = typeof item.description === 'string' ? item.description : undefined;
    const age = typeof item.age === 'string' ? item.age : undefined;
    if (url && title && description) {
      results.push({
        url,
        title,
        snippet: description,
        ...(age ? { publishedDate: age } : {}),
      });
    }
  }
  return results;
}

function extractTavilyResults(json: unknown): SearchCitation[] {
  const record = json as Record<string, unknown>;
  const results = (record.results ?? []) as Array<Record<string, unknown>>;
  const citations: SearchCitation[] = [];
  for (const item of results) {
    if (citations.length >= MAX_RESULTS) break;
    const url = typeof item.url === 'string' ? item.url : undefined;
    const title = typeof item.title === 'string' ? item.title : undefined;
    const content = typeof item.content === 'string' ? item.content : undefined;
    const published = typeof item.published_date === 'string' ? item.published_date : undefined;
    if (url && title && content) {
      citations.push({
        url,
        title,
        snippet: content,
        ...(published ? { publishedDate: published } : {}),
      });
    }
  }
  return citations;
}

function extractSearxngResults(json: unknown): SearchCitation[] {
  const record = json as Record<string, unknown>;
  const items = (record.results ?? []) as Array<Record<string, unknown>>;
  const citations: SearchCitation[] = [];
  for (const item of items) {
    if (citations.length >= MAX_RESULTS) break;
    const url = typeof item.url === 'string' ? item.url : undefined;
    const title = typeof item.title === 'string' ? item.title : undefined;
    const content = typeof item.content === 'string' ? item.content : undefined;
    const published = typeof item.publishedDate === 'string' ? item.publishedDate : undefined;
    if (url && title && content) {
      citations.push({
        url,
        title,
        snippet: content,
        ...(published ? { publishedDate: published } : {}),
      });
    }
  }
  return citations;
}

export class SearXNGProvider implements WebSearchProvider {
  readonly name = 'searxng';
  readonly configured = true;

  constructor(
    private readonly baseUrl: string,
    private readonly transport: SearchHttpTransport = defaultTransport
  ) {}

  async search(query: string, options: SearchOptions = {}): Promise<SearchResult> {
    const url = new URL('/search', this.baseUrl);
    url.searchParams.set('q', query);
    url.searchParams.set('format', 'json');
    const maxResults = options.maxResults ?? MAX_RESULTS;
    const signal = options.abortSignal;
    const init: RequestInit = {
      headers: { Accept: 'application/json' },
    };
    if (signal) {
      init.signal = signal;
    }
    const response = await this.transport(url.toString(), init);
    if (!response.ok) {
      throw new Error(`SearXNG search failed: HTTP ${response.status} ${response.statusText}`);
    }
    const json = await response.json() as unknown;
    const results = extractSearxngResults(json);
    return {
      provider: this.name,
      query,
      results: results.slice(0, maxResults),
      retrievedAt: new Date().toISOString(),
    };
  }
}

export class BraveSearchProvider implements WebSearchProvider {
  readonly name = 'brave';
  readonly configured = true;

  constructor(
    private readonly apiKey: string,
    private readonly transport: SearchHttpTransport = defaultTransport
  ) {}

  async search(query: string, options: SearchOptions = {}): Promise<SearchResult> {
    const url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.searchParams.set('q', query);
    const maxResults = options.maxResults ?? MAX_RESULTS;
    const signal = options.abortSignal;
    const init: RequestInit = {
      headers: {
        Accept: 'application/json',
        'X-Subscription-Token': this.apiKey,
      },
    };
    if (signal) {
      init.signal = signal;
    }
    const response = await this.transport(url.toString(), init);
    if (!response.ok) {
      throw new Error(`Brave Search API failed: HTTP ${response.status} ${response.statusText}`);
    }
    const json = await response.json() as unknown;
    const results = extractBraveResults(json);
    return {
      provider: this.name,
      query,
      results: results.slice(0, maxResults),
      retrievedAt: new Date().toISOString(),
    };
  }
}

export class TavilyProvider implements WebSearchProvider {
  readonly name = 'tavily';
  readonly configured = true;

  constructor(
    private readonly apiKey: string,
    private readonly transport: SearchHttpTransport = defaultTransport
  ) {}

  async search(query: string, options: SearchOptions = {}): Promise<SearchResult> {
    const url = 'https://api.tavily.com/search';
    const maxResults = options.maxResults ?? MAX_RESULTS;
    const body = JSON.stringify({
      query,
      max_results: maxResults,
      include_answer: false,
      include_raw_content: false,
    });
    const signal = options.abortSignal;
    const init: RequestInit = {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body,
    };
    if (signal) {
      init.signal = signal;
    }
    const response = await this.transport(url, init);
    if (!response.ok) {
      throw new Error(`Tavily API failed: HTTP ${response.status} ${response.statusText}`);
    }
    const json = await response.json() as unknown;
    const results = extractTavilyResults(json);
    return {
      provider: this.name,
      query,
      results: results.slice(0, maxResults),
      retrievedAt: new Date().toISOString(),
    };
  }
}

export interface ResolveProviderOptions {
  readonly transport?: SearchHttpTransport;
}

export function resolveWebSearchProvider(options: ResolveProviderOptions = {}): WebSearchProvider | undefined {
  const transport = resolveTransport(options.transport);

  const searxngUrl = process.env.SEARXNG_BASE_URL;
  if (searxngUrl) {
    return new SearXNGProvider(searxngUrl, transport);
  }

  const braveKey = process.env.BRAVE_SEARCH_API_KEY;
  if (braveKey) {
    return new BraveSearchProvider(braveKey, transport);
  }

  const tavilyKey = process.env.TAVILY_API_KEY;
  if (tavilyKey) {
    return new TavilyProvider(tavilyKey, transport);
  }

  return undefined;
}

export function requireWebSearchProvider(options: ResolveProviderOptions = {}): WebSearchProvider {
  const provider = resolveWebSearchProvider(options);
  if (!provider) {
    throw new ProviderNotConfiguredError(
      'surface_web_search',
      'Configure SEARXNG_BASE_URL, BRAVE_SEARCH_API_KEY, or TAVILY_API_KEY to enable live web search.'
    );
  }
  return provider;
}