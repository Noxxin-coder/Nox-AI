import type { ConversationBranchStore } from '../conversations/conversation_store.js';
import type { EvalRunStore } from './eval_store.js';
import { NOXXIN_SYSTEM_IDENTITY } from '../core_router/noxxin_identity.js';

export class DatasetConsentError extends Error {
  readonly code = 'CONSENT_REQUIRED';
  readonly httpStatus = 400;
  constructor(message = 'Explicit user consent (consentConfirmed: true) is required before exporting training datasets.') {
    super(message);
    this.name = 'DatasetConsentError';
  }
}

export interface ScrubResult {
  readonly text: string;
  readonly redactedCount: number;
}

const SCRUB_RULES: ReadonlyArray<{ readonly pattern: RegExp; readonly replacement: string }> = [
  {
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED_PRIVATE_KEY]',
  },
  {
    pattern: /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/g,
    replacement: 'Bearer [REDACTED_TOKEN]',
  },
  {
    pattern: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    replacement: '[REDACTED_EMAIL]',
  },
];

export function scrubTrainingText(input: string): ScrubResult {
  let text = input;
  let redactedCount = 0;

  for (const rule of SCRUB_RULES) {
    text = text.replace(rule.pattern, () => {
      redactedCount += 1;
      return rule.replacement;
    });
  }

  return { text, redactedCount };
}

export interface ChatMlMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

export interface ChatMlRecord {
  readonly messages: readonly ChatMlMessage[];
}

export interface ExportChatMlOptions {
  readonly userId: string;
  readonly consentConfirmed: boolean;
  readonly maxRecords?: number;
  readonly includeConversations?: boolean;
  readonly includeEvalCases?: boolean;
}

export interface ExportChatMlResult {
  readonly format: 'chatml-jsonl';
  readonly recordCount: number;
  readonly redactedCount: number;
  readonly exportedAt: string;
  readonly jsonl: string;
}

export interface TrainingDatasetExporterOptions {
  readonly conversationStore?: ConversationBranchStore;
  readonly evalStore?: EvalRunStore;
  readonly systemPrompt?: string;
}

export class TrainingDatasetExporter {
  private readonly conversationStore: ConversationBranchStore | undefined;
  private readonly evalStore: EvalRunStore | undefined;
  private readonly systemPrompt: string;

  constructor(options: TrainingDatasetExporterOptions = {}) {
    this.conversationStore = options.conversationStore;
    this.evalStore = options.evalStore;
    this.systemPrompt = options.systemPrompt ?? NOXXIN_SYSTEM_IDENTITY;
  }

  exportChatMlDataset(options: ExportChatMlOptions): ExportChatMlResult {
    if (options.consentConfirmed !== true) {
      throw new DatasetConsentError();
    }
    const userId = options.userId?.trim();
    if (!userId) {
      throw new Error('A valid userId is required to export user-scoped training data.');
    }

    const maxRecords = Math.max(1, Math.min(options.maxRecords ?? 500, 5000));
    const includeConversations = options.includeConversations !== false;
    const includeEvalCases = options.includeEvalCases !== false;

    const lines: string[] = [];
    let totalRedacted = 0;

    if (includeConversations && this.conversationStore) {
      const conversations = this.conversationStore.listConversations(userId, 200);
      for (const conv of conversations) {
        if (conv.userId !== userId) continue;
        const thread = this.conversationStore.getConversation(userId, conv.id);
        if (!thread) continue;

        const msgs = thread.messages;
        for (let i = 0; i < msgs.length; i++) {
          if (lines.length >= maxRecords) break;
          const curr = msgs[i];
          const next = msgs[i + 1];
          if (curr.role === 'user' && next && next.role === 'assistant') {
            const uScrub = scrubTrainingText(curr.content);
            const aScrub = scrubTrainingText(next.content);
            totalRedacted += uScrub.redactedCount + aScrub.redactedCount;
            const record: ChatMlRecord = {
              messages: [
                { role: 'system', content: this.systemPrompt },
                { role: 'user', content: uScrub.text },
                { role: 'assistant', content: aScrub.text },
              ],
            };
            lines.push(JSON.stringify(record));
            i += 1;
          }
        }
        if (lines.length >= maxRecords) break;
      }
    }

    if (includeEvalCases && this.evalStore && lines.length < maxRecords) {
      const runs = this.evalStore.list(20);
      for (const run of runs) {
        for (const c of run.caseResults) {
          if (lines.length >= maxRecords) break;
          if (!c.passed || !c.responsePreview?.trim()) continue;
          const pScrub = scrubTrainingText(c.prompt);
          const rScrub = scrubTrainingText(c.responsePreview);
          totalRedacted += pScrub.redactedCount + rScrub.redactedCount;
          const record: ChatMlRecord = {
            messages: [
              { role: 'system', content: this.systemPrompt },
              { role: 'user', content: pScrub.text },
              { role: 'assistant', content: rScrub.text },
            ],
          };
          lines.push(JSON.stringify(record));
        }
        if (lines.length >= maxRecords) break;
      }
    }

    return {
      format: 'chatml-jsonl',
      recordCount: lines.length,
      redactedCount: totalRedacted,
      exportedAt: new Date().toISOString(),
      jsonl: lines.join('\n'),
    };
  }
}
