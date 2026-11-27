import { SecurityError } from './errors.js';

const UNTRUSTED_OPEN = '<untrusted_content>';
const UNTRUSTED_CLOSE = '</untrusted_content>';

export interface SanitizerOptions {
  maxLength?: number;
  allowTruncation?: boolean;
}

export class UntrustedContentSanitizer {
  private readonly maxLength: number;
  private readonly allowTruncation: boolean;

  constructor(options: SanitizerOptions = {}) {
    this.maxLength = options.maxLength ?? 512_000; // 512KB default
    this.allowTruncation = options.allowTruncation ?? true;
  }

  wrap(content: string): string {
    if (content.length > this.maxLength) {
      if (this.allowTruncation) {
        const truncated = content.slice(0, this.maxLength);
        return `${UNTRUSTED_OPEN}\n${truncated}\n[TRUNCATED: original length ${content.length} > ${this.maxLength}]\n${UNTRUSTED_CLOSE}`;
      }
      throw new SecurityError(`Untrusted content exceeds maximum length of ${this.maxLength} characters.`);
    }
    return `${UNTRUSTED_OPEN}\n${content}\n${UNTRUSTED_CLOSE}`;
  }

  unwrap(wrapped: string): string {
    const openIdx = wrapped.indexOf(UNTRUSTED_OPEN);
    const closeIdx = wrapped.lastIndexOf(UNTRUSTED_CLOSE);
    if (openIdx === -1 || closeIdx === -1 || closeIdx <= openIdx) {
      throw new SecurityError('Content does not contain valid untrusted-content delimiters.');
    }
    const start = openIdx + UNTRUSTED_OPEN.length;
    const end = closeIdx;
    let content = wrapped.slice(start, end).trim();
    content = content.replace(/^\[TRUNCATED: .+\]\n/, '');
    return content;
  }

  isWrapped(content: string): boolean {
    return content.includes(UNTRUSTED_OPEN) && content.includes(UNTRUSTED_CLOSE);
  }
}

export const defaultSanitizer = new UntrustedContentSanitizer();