import {
  defaultSanitizer,
  validateSurfaceUrl,
} from '../security_guard/index.js';
import { ProviderNotConfiguredError } from '../core_router/errors.js';
import type { Tool, McpToolDescriptor, ToolExecutionContext, ToolResult } from './tool.js';
import { safeHttpFetch, type SafeHttpFetchOptions } from './safe_http_fetch.js';
import { resolveWebSearchProvider, requireWebSearchProvider, type SearchResult, type WebSearchProvider } from './web_search_providers.js';

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_SIZE = 1_000_000;

export interface WebToolsOptions {
  readonly fetchOptions?: SafeHttpFetchOptions;
  readonly searchProvider?: WebSearchProvider;
}

function createFetchTool(options: WebToolsOptions = {}): Tool<{ url: string; maxLength?: number }, string> {
  const descriptor: McpToolDescriptor = {
    name: 'surface_web_fetch',
    description:
      'Fetch content from a public HTTP/HTTPS URL. SSRF protection blocks private IPs, loopback, cloud metadata, and .onion addresses. DNS rebinding protection validates all resolved IPs before connecting.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'The URL to fetch (must be a public http/https URL).',
          format: 'uri',
        },
        maxLength: {
          type: 'number',
          description: 'Maximum characters to return (default 100000).',
          minimum: 1,
          maximum: MAX_RESPONSE_SIZE,
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string' },
        title: { type: 'string' },
        url: { type: 'string' },
      },
      required: ['content', 'title', 'url'],
    },
    annotations: {
      permissionLevel: 'user_confirm',
      category: 'web',
      idempotent: true,
    },
  };

  return {
    descriptor,
    async execute(input, _context): Promise<string> {
      const fetchOptions: SafeHttpFetchOptions = {
        ...(options.fetchOptions ?? {}),
        timeoutMs: options.fetchOptions?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBytes: options.fetchOptions?.maxBytes ?? MAX_RESPONSE_SIZE,
      };
      const maxLength = input.maxLength ?? 100_000;
      const result = await safeHttpFetch(input.url, fetchOptions);
      const text = result.text.slice(0, maxLength);
      return JSON.stringify({
        content: text,
        title: result.title,
        url: result.url,
        citation: result.citation,
      });
    },
  };
}

function createSearchTool(options: WebToolsOptions = {}): Tool<{ query: string; maxResults?: number }, string> {
  const descriptor: McpToolDescriptor = {
    name: 'surface_web_search',
    description:
      'Search the public web using a search engine API (SearXNG, Brave, or Tavily). Returns untrusted content wrapped in delimiters.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query string.', minLength: 1, maxLength: 500 },
        maxResults: { type: 'number', description: 'Maximum results to return.', minimum: 1, maximum: 20 },
      },
      required: ['query'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        results: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              url: { type: 'string' },
              snippet: { type: 'string' },
            },
            required: ['title', 'url', 'snippet'],
          },
        },
        provider: { type: 'string' },
        query: { type: 'string' },
      },
      required: ['results', 'provider', 'query'],
    },
    annotations: {
      permissionLevel: 'user_confirm',
      category: 'web',
      idempotent: true,
    },
  };

  return {
    descriptor,
    async execute(input, _context): Promise<string> {
      const maxResults = input.maxResults ?? 10;
      const provider = options.searchProvider ?? resolveWebSearchProvider();
      if (!provider) {
        throw new ProviderNotConfiguredError(
          'surface_web_search',
          'Configure SEARXNG_BASE_URL, BRAVE_SEARCH_API_KEY, or TAVILY_API_KEY to enable live web search.'
        );
      }
      const result = await provider.search(input.query, { maxResults });
      const wrappedResults = result.results.map((citation) =>
        `<untrusted_search_result url="${citation.url}" title="${citation.title}" published="${citation.publishedDate ?? 'unknown'}">${citation.snippet}</untrusted_search_result>`
      ).join('\n');
      const content = `${result.results.length} search result(s) from ${result.provider} for query "${result.query}":\n${wrappedResults}`;
      const wrapped = defaultSanitizer.wrap(content);
      return JSON.stringify({
        results: result.results,
        provider: result.provider,
        query: result.query,
        content: wrapped,
      });
    },
  };
}

export function createWebTools(options: WebToolsOptions = {}): {
  fetch: Tool<{ url: string; maxLength?: number }, string>;
  search: Tool<{ query: string; maxResults?: number }, string>;
  all: readonly Tool[];
} {
  return {
    fetch: createFetchTool(options),
    search: createSearchTool(options),
    all: [createFetchTool(options), createSearchTool(options)],
  };
}

export const webTools = {
  fetch: createFetchTool(),
  search: createSearchTool(),
  all: [createFetchTool(), createSearchTool()],
} as const;