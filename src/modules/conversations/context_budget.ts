import type { AttachmentRecord } from './conversation_store.js';

export interface HistoryTurn {
  readonly id?: string;
  readonly role: 'user' | 'assistant' | 'system';
  readonly content: string;
}

export interface ContextBudgetInput {
  readonly maxContextTokens?: number;
  readonly reservedOutputTokens?: number;
  readonly systemPrompt?: string;
  readonly attachments?: readonly AttachmentRecord[];
  readonly memoryChunks?: readonly string[];
  readonly history?: readonly HistoryTurn[];
  readonly currentMessage: string;
}

export interface ContextBucketUsage {
  readonly systemTokens: number;
  readonly attachmentTokens: number;
  readonly memoryTokens: number;
  readonly historyTokens: number;
  readonly currentMessageTokens: number;
  readonly outputReserveTokens: number;
}

export interface CompactionMetadata {
  readonly compacted: boolean;
  readonly droppedTurns: number;
  readonly droppedTokens: number;
  readonly summaryText: string | null;
}

export interface ContextBudgetAllocation {
  readonly totalBudget: number;
  readonly usedTokens: number;
  readonly remainingTokens: number;
  readonly utilizationPct: number;
  readonly buckets: ContextBucketUsage;
  readonly compaction: CompactionMetadata;
  readonly includedAttachments: readonly AttachmentRecord[];
  readonly includedMemoryChunks: readonly string[];
  readonly includedHistory: readonly HistoryTurn[];
  readonly promptMessages: ReadonlyArray<{ role: 'system' | 'user' | 'assistant'; content: string }>;
}

/** Deterministic token estimator (~4 chars per token). */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

/**
 * Allocates deterministic token budgets across system prompt, pinned attachments,
 * memory/RAG context, and conversation history (newest-first) while generating
 * compaction metadata for any dropped older turns.
 */
export function allocateContextBudget(input: ContextBudgetInput): ContextBudgetAllocation {
  const totalBudget = Math.max(512, input.maxContextTokens ?? 8192);
  const outputReserveTokens = Math.min(
    Math.floor(totalBudget * 0.4),
    Math.max(128, input.reservedOutputTokens ?? 1024),
  );
  const availableInputBudget = Math.max(256, totalBudget - outputReserveTokens);

  const systemPrompt = input.systemPrompt?.trim() ?? '';
  const systemTokens = estimateTokens(systemPrompt);
  const currentMessageTokens = estimateTokens(input.currentMessage);

  let remaining = Math.max(0, availableInputBudget - systemTokens - currentMessageTokens);

  // 1. Pinned attachments (up to 40% of remaining or exact fit, truncating safely if huge)
  const attachmentBudgetCap = Math.max(128, Math.floor(remaining * 0.45));
  let attachmentTokens = 0;
  const includedAttachments: AttachmentRecord[] = [];
  for (const att of input.attachments ?? []) {
    const headerCost = estimateTokens(`[Attachment: ${att.name}]\n`);
    const contentCost = estimateTokens(att.content);
    const totalCost = headerCost + contentCost;
    if (attachmentTokens + totalCost <= attachmentBudgetCap && totalCost <= remaining) {
      includedAttachments.push(att);
      attachmentTokens += totalCost;
      remaining -= totalCost;
    } else if (remaining - headerCost > 64 && attachmentTokens < attachmentBudgetCap) {
      const allowedChars = Math.max(64, (Math.min(remaining, attachmentBudgetCap - attachmentTokens) - headerCost) * 4);
      const clipped = att.content.slice(0, allowedChars) + '\n...[truncated to fit context budget]';
      const clippedCost = headerCost + estimateTokens(clipped);
      includedAttachments.push({ ...att, content: clipped });
      attachmentTokens += clippedCost;
      remaining = Math.max(0, remaining - clippedCost);
    }
  }

  // 2. Memory / RAG chunks (up to 35% of remaining)
  const memoryBudgetCap = Math.max(64, Math.floor(remaining * 0.4));
  let memoryTokens = 0;
  const includedMemoryChunks: string[] = [];
  for (const chunk of input.memoryChunks ?? []) {
    const cost = estimateTokens(chunk);
    if (memoryTokens + cost <= memoryBudgetCap && cost <= remaining) {
      includedMemoryChunks.push(chunk);
      memoryTokens += cost;
      remaining -= cost;
    }
  }

  // 3. Conversation history (newest-first so recent context is always preserved)
  const history = input.history ?? [];
  const keptReversed: HistoryTurn[] = [];
  const dropped: HistoryTurn[] = [];
  let historyTokens = 0;
  let budgetExhausted = false;

  for (let i = history.length - 1; i >= 0; i--) {
    const turn = history[i];
    const cost = estimateTokens(turn.content) + 4;
    if (!budgetExhausted && historyTokens + cost <= remaining) {
      keptReversed.push(turn);
      historyTokens += cost;
    } else {
      budgetExhausted = true;
      dropped.unshift(turn);
    }
  }
  remaining = Math.max(0, remaining - historyTokens);

  let droppedTokens = 0;
  for (const d of dropped) droppedTokens += estimateTokens(d.content);

  const summaryText = dropped.length > 0
    ? `Compacted ${dropped.length} earlier turn(s) (~${droppedTokens} tokens): ${dropped
        .slice(0, 3)
        .map((d) => `${d.role}: "${d.content.replace(/\s+/g, ' ').slice(0, 60)}"`)
        .join('; ')}`
    : null;

  const includedHistory = keptReversed.reverse();
  const usedTokens = systemTokens + attachmentTokens + memoryTokens + historyTokens + currentMessageTokens;
  const remainingTokens = Math.max(0, availableInputBudget - usedTokens);
  const utilizationPct = Math.min(100, Math.round((usedTokens / availableInputBudget) * 100));

  // Build normalized message array for LLM dispatch
  const promptMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [];
  const systemParts: string[] = [];
  if (systemPrompt) systemParts.push(systemPrompt);
  if (summaryText) systemParts.push(`[Earlier conversation summary]\n${summaryText}`);
  if (includedMemoryChunks.length > 0) {
    systemParts.push(`[Relevant memory & knowledge]\n${includedMemoryChunks.join('\n---\n')}`);
  }
  if (systemParts.length > 0) {
    promptMessages.push({ role: 'system', content: systemParts.join('\n\n') });
  }
  for (const h of includedHistory) {
    promptMessages.push({ role: h.role, content: h.content });
  }
  let userText = input.currentMessage;
  if (includedAttachments.length > 0) {
    const attText = includedAttachments
      .map((a) => `[Attached file: ${a.name} (${a.mimeType})]\n${a.content}`)
      .join('\n\n');
    userText = `${attText}\n\n${input.currentMessage}`;
  }
  promptMessages.push({ role: 'user', content: userText });

  return {
    totalBudget,
    usedTokens,
    remainingTokens,
    utilizationPct,
    buckets: {
      systemTokens,
      attachmentTokens,
      memoryTokens,
      historyTokens,
      currentMessageTokens,
      outputReserveTokens,
    },
    compaction: {
      compacted: dropped.length > 0,
      droppedTurns: dropped.length,
      droppedTokens,
      summaryText,
    },
    includedAttachments,
    includedMemoryChunks,
    includedHistory,
    promptMessages,
  };
}
