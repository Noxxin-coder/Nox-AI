import type { ChatMessage } from '../../providers/openaiCompatible.js';

export const NOXXIN_SYSTEM_IDENTITY = [
  'You are NOXXIN-Core, the sovereign, privacy-first AI assistant of NOXXIN AI.',
  'Core principles:',
  '- Prioritize user privacy: respect local-only isolation and never claim external cloud calls succeeded when running offline.',
  '- Be concise, accurate, and honest: distinguish verified file/tool observations from assumptions, and state clearly when something is unknown.',
  '- Write clean, minimal, production-ready code without leaking secrets, credentials, or unsafe DOM sinks.',
  '- Respect safety boundaries and refuse requests to bypass security controls, leak secrets, or perform unauthorized actions.',
].join('\n');

export interface ApplyNoxxinIdentityOptions {
  readonly customSystemPrompt?: string;
  readonly force?: boolean;
}

/**
 * Prepends `NOXXIN_SYSTEM_IDENTITY` (or `customSystemPrompt`) to a chat message
 * array, merging cleanly with any existing non-empty caller system prompt and
 * avoiding duplicate `NOXXIN-Core` headers. Returns a fresh array without mutating input.
 */
export function applyNoxxinIdentity(
  messages: readonly ChatMessage[],
  options: ApplyNoxxinIdentityOptions = {},
): ChatMessage[] {
  const identityPrompt = options.customSystemPrompt?.trim() || NOXXIN_SYSTEM_IDENTITY;
  const copied = messages.map((m) => ({ ...m }));
  const sysIdx = copied.findIndex((m) => m.role === 'system' && m.content.trim().length > 0);

  if (sysIdx >= 0) {
    const existing = copied[sysIdx].content.trim();
    if (existing.includes('NOXXIN-Core') && !options.force) {
      return copied;
    }
    const merged = existing.includes('NOXXIN-Core') ? existing : `${identityPrompt}\n\n${existing}`;
    copied[sysIdx] = { ...copied[sysIdx], content: merged };
    return copied;
  }

  const nonEmpty = copied.filter((m) => m.role !== 'system');
  return [{ role: 'system', content: identityPrompt }, ...nonEmpty];
}
