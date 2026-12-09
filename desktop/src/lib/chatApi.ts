/**
 * chatApi.ts — Typed client for M5 Branching Conversations, Context Budget & SSE Streaming.
 *
 * Uses getSidecarCredentials() in memory only. Never stores bearer tokens in
 * localStorage/sessionStorage and never uses raw DOM HTML injection.
 */

import { getSidecarCredentials, type SidecarCredentials } from './tauriBridge';
import type { OperatingMode } from './tauriBridge';

export type ArtifactKind = 'html' | 'svg' | 'mermaid' | 'code' | 'markdown' | 'json';

export interface AttachmentRecord {
  id: string;
  name: string;
  mimeType: string;
  content: string;
}

export interface ArtifactRecord {
  id: string;
  kind: ArtifactKind;
  language: string;
  title: string;
  content: string;
}

export interface ConversationRecord {
  id: string;
  userId: string;
  workspaceId: string | null;
  title: string;
  privacyMode: OperatingMode;
  createdAt: string;
  updatedAt: string;
}

export interface MessageRecord {
  id: string;
  conversationId: string;
  parentMessageId: string | null;
  role: 'user' | 'assistant' | 'system';
  content: string;
  attachments: AttachmentRecord[];
  artifacts: ArtifactRecord[];
  modelId: string | null;
  providerId: string | null;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  citations: unknown[];
  createdAt: string;
}

export interface ContextBudgetAllocation {
  totalBudget: number;
  usedTokens: number;
  remainingTokens: number;
  utilizationPct: number;
  buckets: {
    systemTokens: number;
    attachmentTokens: number;
    memoryTokens: number;
    historyTokens: number;
    currentMessageTokens: number;
    outputReserveTokens: number;
  };
  compaction: {
    compacted: boolean;
    droppedTurns: number;
    droppedTokens: number;
    summaryText: string | null;
  };
}

export type ConversationStreamEvent =
  | { type: 'context_budget'; budget: ContextBudgetAllocation }
  | { type: 'user_message'; message: MessageRecord }
  | { type: 'status'; status: string }
  | { type: 'active_skill'; skillId: string | null }
  | { type: 'rag_citations'; citations: unknown[] }
  | { type: 'web_citations'; citations: unknown[] }
  | { type: 'content_delta'; delta: string }
  | { type: 'artifacts'; artifacts: ArtifactRecord[] }
  | {
      type: 'done';
      message: MessageRecord;
      content: string;
      providerId: string;
      model: string;
      fallbackUsed: boolean;
      tokensIn: number;
      tokensOut: number;
      costUsd: number;
    }
  | { type: 'error'; message: string };

let _cachedCreds: SidecarCredentials | null = null;
let _credsPromise: Promise<SidecarCredentials> | null = null;

async function getCredentials(): Promise<SidecarCredentials> {
  if (_cachedCreds) return _cachedCreds;
  if (_credsPromise) return _credsPromise;
  _credsPromise = (async () => {
    try {
      const result = await getSidecarCredentials();
      if (!result.ok) throw new Error(`Sidecar unavailable: ${result.error.message}`);
      _cachedCreds = result.data;
      return result.data;
    } finally {
      _credsPromise = null;
    }
  })();
  return _credsPromise;
}

function invalidateCredentials(): void {
  _cachedCreds = null;
  _credsPromise = null;
}

async function fetchJson<T>(
  path: string,
  opts: { method?: string; userId?: string; body?: unknown } = {},
): Promise<T> {
  const { baseUrl, sessionToken } = await getCredentials();
  const url = new URL(`${baseUrl}${path}`);
  if (opts.userId) url.searchParams.set('userId', opts.userId);

  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(url.toString(), {
      method: opts.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${sessionToken}`,
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 401 && attempt === 0) {
      invalidateCredentials();
      continue;
    }
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      const err = new Error(errBody?.error?.message || `HTTP ${res.status}`) as Error & { code?: string; status?: number };
      err.code = errBody?.error?.code;
      err.status = res.status;
      throw err;
    }
    return (await res.json()) as T;
  }
  throw new Error('Authentication failed.');
}

export async function listConversations(userId: string): Promise<{ conversations: ConversationRecord[] }> {
  return fetchJson('/api/v1/conversations', { userId });
}

export async function createConversation(
  userId: string,
  opts: { title?: string; workspaceId?: string | null; privacyMode?: OperatingMode } = {},
): Promise<{ conversation: ConversationRecord }> {
  return fetchJson('/api/v1/conversations', { method: 'POST', userId, body: opts });
}

export async function getConversation(
  userId: string,
  conversationId: string,
): Promise<{ conversation: ConversationRecord; messages: MessageRecord[] }> {
  return fetchJson(`/api/v1/conversations/${encodeURIComponent(conversationId)}`, { userId });
}

export async function deleteConversation(userId: string, conversationId: string): Promise<{ deleted: boolean }> {
  return fetchJson(`/api/v1/conversations/${encodeURIComponent(conversationId)}`, { method: 'DELETE', userId });
}

export async function forkConversation(
  userId: string,
  conversationId: string,
  forkFromMessageId: string,
  title?: string,
): Promise<{ conversation: ConversationRecord; messages: MessageRecord[] }> {
  return fetchJson(`/api/v1/conversations/${encodeURIComponent(conversationId)}/fork`, {
    method: 'POST',
    userId,
    body: { forkFromMessageId, ...(title ? { title } : {}) },
  });
}

export async function listSkills(): Promise<{ skills: Array<{ id: string; name: string; domain: string }> }> {
  return fetchJson('/api/v1/skills');
}

export async function listProviders(): Promise<{ providers: Array<{ id: string; configured: boolean; model?: string }> }> {
  return fetchJson('/api/v1/platform/providers');
}

export interface StreamConversationInput {
  userId: string;
  conversationId: string;
  message: string;
  parentMessageId?: string | null;
  mode?: string;
  skillId?: string;
  providerId?: string;
  privacyMode?: OperatingMode;
  enableWebSearch?: boolean;
  enableKnowledgeRag?: boolean;
  attachments?: AttachmentRecord[];
  maxContextTokens?: number;
  signal?: AbortSignal;
  onEvent: (event: ConversationStreamEvent) => void;
}

export async function streamConversationMessage(input: StreamConversationInput): Promise<void> {
  const { baseUrl, sessionToken } = await getCredentials();
  const url = new URL(`${baseUrl}/api/v1/conversations/${encodeURIComponent(input.conversationId)}/messages/stream`);
  url.searchParams.set('userId', input.userId);

  const response = await fetch(url.toString(), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${sessionToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message: input.message,
      parentMessageId: input.parentMessageId ?? null,
      mode: input.mode,
      skillId: input.skillId,
      providerId: input.providerId || undefined,
      privacyMode: input.privacyMode,
      enableWebSearch: input.enableWebSearch,
      enableKnowledgeRag: input.enableKnowledgeRag,
      attachments: input.attachments,
      maxContextTokens: input.maxContextTokens,
    }),
    signal: input.signal,
  });

  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || `HTTP ${response.status}`);
  }

  const reader = response.body?.getReader();
  if (!reader) throw new Error('No response stream available.');

  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      for (const line of frame.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload) continue;
        try {
          const parsed = JSON.parse(payload) as ConversationStreamEvent;
          input.onEvent(parsed);
        } catch {
          // ignore malformed SSE chunk
        }
      }
    }
  }
}
