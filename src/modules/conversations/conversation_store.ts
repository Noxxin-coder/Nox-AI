import { randomUUID } from 'node:crypto';
import type { SqliteDriver } from '../memory_system/sqlite_driver.js';
import type { PrivacyMode } from '../core_router/provider_types.js';

export interface AttachmentRecord {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly content: string;
}

export type ArtifactKind = 'html' | 'svg' | 'mermaid' | 'code' | 'markdown' | 'json';

export interface ArtifactRecord {
  readonly id: string;
  readonly kind: ArtifactKind;
  readonly language: string;
  readonly title: string;
  readonly content: string;
}

export interface ConversationRecord {
  readonly id: string;
  readonly userId: string;
  readonly workspaceId: string | null;
  readonly title: string;
  readonly privacyMode: PrivacyMode;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MessageRecord {
  readonly id: string;
  readonly conversationId: string;
  readonly parentMessageId: string | null;
  readonly role: 'user' | 'assistant' | 'system';
  readonly content: string;
  readonly attachments: readonly AttachmentRecord[];
  readonly artifacts: readonly ArtifactRecord[];
  readonly modelId: string | null;
  readonly providerId: string | null;
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly costUsd: number;
  readonly citations: readonly unknown[];
  readonly createdAt: string;
}

export interface ConversationThread {
  readonly conversation: ConversationRecord;
  readonly messages: readonly MessageRecord[];
}

export interface ConversationBranchStoreOptions {
  readonly driver?: SqliteDriver;
  readonly now?: () => Date;
}

function classifyArtifactKind(langRaw: string): ArtifactKind {
  const lang = langRaw.trim().toLowerCase();
  if (lang === 'html' || lang === 'htm') return 'html';
  if (lang === 'svg') return 'svg';
  if (lang === 'mermaid') return 'mermaid';
  if (lang === 'markdown' || lang === 'md') return 'markdown';
  if (lang === 'json') return 'json';
  return 'code';
}

/**
 * Extracts fenced code/HTML/SVG/Mermaid blocks from assistant markdown into
 * structured ArtifactRecord items.
 */
export function extractArtifacts(content: string): ArtifactRecord[] {
  const artifacts: ArtifactRecord[] = [];
  const fenceRegex = /```([a-zA-Z0-9_+-]*)\r?\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = fenceRegex.exec(content)) !== null) {
    const language = (match[1] ?? '').trim() || 'text';
    const body = (match[2] ?? '').trimEnd();
    if (!body.trim()) continue;
    index += 1;
    const kind = classifyArtifactKind(language);
    artifacts.push({
      id: `art-${index}-${randomUUID().slice(0, 8)}`,
      kind,
      language,
      title: `${kind.toUpperCase()} (${language}) #${index}`,
      content: body,
    });
  }
  return artifacts;
}

export class ConversationBranchStore {
  private readonly driver: SqliteDriver | undefined;
  private readonly now: () => Date;
  private readonly memConversations = new Map<string, ConversationRecord>();
  private readonly memMessages = new Map<string, MessageRecord[]>();
  private opened = false;

  constructor(options: ConversationBranchStoreOptions = {}) {
    this.driver = options.driver;
    this.now = options.now ?? (() => new Date());
  }

  open(): void {
    if (this.opened) return;
    if (this.driver) {
      this.driver.exec(`
        CREATE TABLE IF NOT EXISTS conversations (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          workspace_id TEXT,
          title TEXT NOT NULL,
          privacy_mode TEXT NOT NULL DEFAULT 'hybrid',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_conversations_user_updated
          ON conversations (user_id, updated_at DESC);

        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY,
          conversation_id TEXT NOT NULL,
          parent_message_id TEXT,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          attachments_json TEXT NOT NULL DEFAULT '[]',
          artifacts_json TEXT NOT NULL DEFAULT '[]',
          model_id TEXT,
          provider_id TEXT,
          tokens_in INTEGER NOT NULL DEFAULT 0,
          tokens_out INTEGER NOT NULL DEFAULT 0,
          cost_usd REAL NOT NULL DEFAULT 0,
          citations_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL,
          FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_messages_conv_created
          ON messages (conversation_id, created_at ASC);
      `);
    }
    this.opened = true;
  }

  close(): void {
    this.opened = false;
  }

  createConversation(
    userId: string,
    options: { title?: string; workspaceId?: string | null; privacyMode?: PrivacyMode } = {},
  ): ConversationRecord {
    this.open();
    const ts = this.now().toISOString();
    const conv: ConversationRecord = {
      id: randomUUID(),
      userId,
      workspaceId: options.workspaceId ?? null,
      title: options.title?.trim() || 'New Chat',
      privacyMode: options.privacyMode ?? 'hybrid',
      createdAt: ts,
      updatedAt: ts,
    };
    if (this.driver) {
      this.driver.run(
        `INSERT INTO conversations (id, user_id, workspace_id, title, privacy_mode, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [conv.id, conv.userId, conv.workspaceId, conv.title, conv.privacyMode, conv.createdAt, conv.updatedAt],
      );
    } else {
      this.memConversations.set(conv.id, conv);
      this.memMessages.set(conv.id, []);
    }
    return conv;
  }

  listConversations(userId: string, limit = 100): ConversationRecord[] {
    this.open();
    const clamped = Math.max(1, Math.min(limit, 500));
    if (this.driver) {
      const rows = this.driver.all<Record<string, unknown>>(
        `SELECT * FROM conversations WHERE user_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT ?`,
        [userId, clamped],
      );
      return rows.map((r) => this.rowToConversation(r));
    }
    return Array.from(this.memConversations.values())
      .filter((c) => c.userId === userId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, clamped);
  }

  getConversation(userId: string, conversationId: string): ConversationThread | undefined {
    this.open();
    if (this.driver) {
      const row = this.driver.get<Record<string, unknown>>(
        `SELECT * FROM conversations WHERE id = ? AND user_id = ? LIMIT 1`,
        [conversationId, userId],
      );
      if (!row) return undefined;
      const conversation = this.rowToConversation(row);
      const msgRows = this.driver.all<Record<string, unknown>>(
        `SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC`,
        [conversationId],
      );
      return { conversation, messages: msgRows.map((m) => this.rowToMessage(m)) };
    }
    const conversation = this.memConversations.get(conversationId);
    if (!conversation || conversation.userId !== userId) return undefined;
    return { conversation, messages: [...(this.memMessages.get(conversationId) ?? [])] };
  }

  deleteConversation(userId: string, conversationId: string): boolean {
    this.open();
    if (this.driver) {
      const info = this.driver.run(
        `DELETE FROM conversations WHERE id = ? AND user_id = ?`,
        [conversationId, userId],
      );
      return info.changes > 0;
    }
    const existing = this.memConversations.get(conversationId);
    if (!existing || existing.userId !== userId) return false;
    this.memConversations.delete(conversationId);
    this.memMessages.delete(conversationId);
    return true;
  }

  appendMessage(
    userId: string,
    conversationId: string,
    input: {
      role: 'user' | 'assistant' | 'system';
      content: string;
      parentMessageId?: string | null;
      attachments?: readonly AttachmentRecord[];
      artifacts?: readonly ArtifactRecord[];
      modelId?: string | null;
      providerId?: string | null;
      tokensIn?: number;
      tokensOut?: number;
      costUsd?: number;
      citations?: readonly unknown[];
    },
  ): MessageRecord | undefined {
    const thread = this.getConversation(userId, conversationId);
    if (!thread) return undefined;

    const ts = this.now().toISOString();
    const lastMessage = thread.messages[thread.messages.length - 1];
    const parentMessageId = input.parentMessageId !== undefined
      ? input.parentMessageId
      : (lastMessage?.id ?? null);
    const artifacts = input.artifacts
      ? [...input.artifacts]
      : (input.role === 'assistant' ? extractArtifacts(input.content) : []);

    const message: MessageRecord = {
      id: randomUUID(),
      conversationId,
      parentMessageId,
      role: input.role,
      content: input.content,
      attachments: [...(input.attachments ?? [])],
      artifacts,
      modelId: input.modelId ?? null,
      providerId: input.providerId ?? null,
      tokensIn: input.tokensIn ?? 0,
      tokensOut: input.tokensOut ?? 0,
      costUsd: input.costUsd ?? 0,
      citations: [...(input.citations ?? [])],
      createdAt: ts,
    };

    const shouldRetitle =
      thread.conversation.title === 'New Chat' &&
      input.role === 'user' &&
      input.content.trim().length > 0;
    const nextTitle = shouldRetitle
      ? input.content.trim().slice(0, 64)
      : thread.conversation.title;

    if (this.driver) {
      this.driver.transaction(() => {
        this.driver!.run(
          `INSERT INTO messages (
             id, conversation_id, parent_message_id, role, content,
             attachments_json, artifacts_json, model_id, provider_id,
             tokens_in, tokens_out, cost_usd, citations_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            message.id,
            message.conversationId,
            message.parentMessageId,
            message.role,
            message.content,
            JSON.stringify(message.attachments),
            JSON.stringify(message.artifacts),
            message.modelId,
            message.providerId,
            message.tokensIn,
            message.tokensOut,
            message.costUsd,
            JSON.stringify(message.citations),
            message.createdAt,
          ],
        );
        this.driver!.run(
          `UPDATE conversations SET title = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
          [nextTitle, ts, conversationId, userId],
        );
      });
    } else {
      const list = this.memMessages.get(conversationId) ?? [];
      list.push(message);
      this.memMessages.set(conversationId, list);
      this.memConversations.set(conversationId, {
        ...thread.conversation,
        title: nextTitle,
        updatedAt: ts,
      });
    }

    return message;
  }

  /**
   * Creates a branched copy of an existing conversation up to and including
   * `forkFromMessageId`. Returns `undefined` when conversation or message is missing
   * or belongs to another user.
   */
  forkConversation(
    userId: string,
    conversationId: string,
    forkFromMessageId: string,
    options: { title?: string } = {},
  ): ConversationThread | undefined {
    const source = this.getConversation(userId, conversationId);
    if (!source) return undefined;

    const forkIdx = source.messages.findIndex((m) => m.id === forkFromMessageId);
    if (forkIdx === -1) return undefined;

    // Collect linear ancestry along parentMessageId if chained; fall back to slice if unlinked.
    const byId = new Map(source.messages.map((m) => [m.id, m]));
    const chain: MessageRecord[] = [];
    let cursor: MessageRecord | undefined = source.messages[forkIdx];
    const visited = new Set<string>();
    while (cursor && !visited.has(cursor.id)) {
      visited.add(cursor.id);
      chain.unshift(cursor);
      cursor = cursor.parentMessageId ? byId.get(cursor.parentMessageId) : undefined;
    }
    const prefix = chain.length > 0 ? chain : source.messages.slice(0, forkIdx + 1);

    const branchTitle = options.title?.trim() || `${source.conversation.title} (Branch)`;
    const forkedConv = this.createConversation(userId, {
      title: branchTitle,
      workspaceId: source.conversation.workspaceId,
      privacyMode: source.conversation.privacyMode,
    });

    const clonedMessages: MessageRecord[] = [];
    let prevNewId: string | null = null;
    for (const orig of prefix) {
      const cloned = this.appendMessage(userId, forkedConv.id, {
        role: orig.role,
        content: orig.content,
        parentMessageId: prevNewId,
        attachments: orig.attachments,
        artifacts: orig.artifacts,
        modelId: orig.modelId,
        providerId: orig.providerId,
        tokensIn: orig.tokensIn,
        tokensOut: orig.tokensOut,
        costUsd: orig.costUsd,
        citations: orig.citations,
      });
      if (cloned) {
        clonedMessages.push(cloned);
        prevNewId = cloned.id;
      }
    }

    return {
      conversation: this.getConversation(userId, forkedConv.id)?.conversation ?? forkedConv,
      messages: clonedMessages,
    };
  }

  private rowToConversation(row: Record<string, unknown>): ConversationRecord {
    return {
      id: String(row.id),
      userId: String(row.user_id),
      workspaceId: row.workspace_id ? String(row.workspace_id) : null,
      title: String(row.title),
      privacyMode: (row.privacy_mode as PrivacyMode) || 'hybrid',
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private rowToMessage(row: Record<string, unknown>): MessageRecord {
    return {
      id: String(row.id),
      conversationId: String(row.conversation_id),
      parentMessageId: row.parent_message_id ? String(row.parent_message_id) : null,
      role: (row.role as 'user' | 'assistant' | 'system') ?? 'user',
      content: String(row.content ?? ''),
      attachments: safeParseJsonArray<AttachmentRecord>(row.attachments_json),
      artifacts: safeParseJsonArray<ArtifactRecord>(row.artifacts_json),
      modelId: row.model_id ? String(row.model_id) : null,
      providerId: row.provider_id ? String(row.provider_id) : null,
      tokensIn: Number(row.tokens_in ?? 0),
      tokensOut: Number(row.tokens_out ?? 0),
      costUsd: Number(row.cost_usd ?? 0),
      citations: safeParseJsonArray<unknown>(row.citations_json),
      createdAt: String(row.created_at),
    };
  }
}

function safeParseJsonArray<T>(raw: unknown): T[] {
  if (typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}
