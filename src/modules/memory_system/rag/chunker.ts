export interface Chunk {
  readonly text: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly heading: string;
  readonly chunkIndex: number;
}

export interface ChunkOptions {
  readonly maxChars?: number;
  readonly overlapChars?: number;
  readonly maxDocSize?: number;
}

export class ChunkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChunkError';
  }
}

function splitIntoLines(content: string): string[] {
  return content.replace(/\r\n/g, '\n').split('\n');
}

function findHeadingAt(lines: string[], lineIndex: number): string {
  for (let i = lineIndex; i >= 0; i--) {
    const line = lines[i];
    if (!line) continue;
    const match = line.match(/^(#{1,3})\s+(.+)/);
    if (match) {
      return `${match[1]} ${match[2]}`;
    }
  }
  return '';
}

function buildChunk(
  lines: string[],
  startLine: number,
  endLine: number,
  heading: string,
  chunkIndex: number,
): Chunk {
  const text = lines.slice(startLine - 1, endLine).join('\n').trim();
  return { text, startLine, endLine, heading, chunkIndex };
}

function splitLongLine(text: string, maxChars: number): string[] {
  const parts: string[] = [];
  for (let i = 0; i < text.length; i += maxChars) {
    parts.push(text.slice(i, i + maxChars));
  }
  return parts;
}

export function chunkText(content: string, options: ChunkOptions = {}): Chunk[] {
  const maxChars = options.maxChars ?? 1000;
  const overlapChars = options.overlapChars ?? 150;
  const maxDocSize = options.maxDocSize ?? 2 * 1024 * 1024;

  if (content.trim().length === 0) {
    throw new ChunkError('Content cannot be empty or whitespace-only.');
  }

  if (content.length > maxDocSize) {
    throw new ChunkError(`Document exceeds maximum size of ${maxDocSize} characters.`);
  }

  const lines = splitIntoLines(content);
  if (lines.length === 0) {
    throw new ChunkError('Content has no lines.');
  }

  const chunks: Chunk[] = [];
  let startLine = 1;
  let chunkIndex = 0;
  let accumulatedChars = 0;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    if (line === undefined) continue;

    const lineChars = line.length + 1; // +1 for newline
    const wouldExceed = accumulatedChars + lineChars > maxChars;

    if (wouldExceed && accumulatedChars > 0) {
      const endLine = lineIndex;
      const heading = findHeadingAt(lines, startLine - 1);
      chunks.push(buildChunk(lines, startLine, endLine, heading, chunkIndex++));
      startLine = lineIndex + 1;
      accumulatedChars = overlapChars;
    } else if (lineChars > maxChars && accumulatedChars === 0) {
      // Single line exceeds maxChars: split into character chunks
      const parts = splitLongLine(line, maxChars);
      const firstPartEndLine = startLine;
      const heading = findHeadingAt(lines, startLine - 1);
      chunks.push({ text: parts[0], startLine, endLine: firstPartEndLine, heading, chunkIndex: chunkIndex++ });
      for (let p = 1; p < parts.length; p++) {
        chunks.push({ text: parts[p], startLine, endLine: startLine, heading, chunkIndex: chunkIndex++ });
      }
      startLine = lineIndex + 1;
      accumulatedChars = 0;
      continue;
    }

    accumulatedChars += lineChars;
  }

  if (accumulatedChars > 0) {
    const heading = findHeadingAt(lines, startLine - 1);
    chunks.push(buildChunk(lines, startLine, lines.length, heading, chunkIndex++));
  }

  if (chunks.length === 0) {
    throw new ChunkError('No chunks produced from content.');
  }

  return chunks;
}
