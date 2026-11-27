const TOKEN_REGEX = /[a-z0-9_]+/gi;

export function tokenize(text: string): string[] {
  return text.toLowerCase().match(TOKEN_REGEX) ?? [];
}

export interface BM25Options {
  readonly k1?: number;
  readonly b?: number;
}

export class BM25Index {
  private readonly k1: number;
  private readonly b: number;
  private readonly documentCount: number;
  private readonly termFrequencies: Map<number, Map<string, number>>;
  private readonly documentFrequencies: Map<string, number>;
  private readonly documentLengths: number[];
  private readonly averageLength: number;
  private readonly idfCache: Map<string, number>;

  constructor(documents: string[], options: BM25Options = {}) {
    this.k1 = options.k1 ?? 1.5;
    this.b = options.b ?? 0.75;
    this.documentCount = documents.length;
    this.termFrequencies = new Map();
    this.documentFrequencies = new Map();
    this.documentLengths = [];
    this.averageLength = 0;
    this.idfCache = new Map();

    if (this.documentCount === 0) {
      return;
    }

    let totalLength = 0;
    for (let i = 0; i < documents.length; i++) {
      const tokens = tokenize(documents[i] ?? '');
      this.documentLengths.push(tokens.length);
      totalLength += tokens.length;

      const tf = new Map<string, number>();
      for (const token of tokens) {
        tf.set(token, (tf.get(token) ?? 0) + 1);
      }
      this.termFrequencies.set(i, tf);

      for (const token of tf.keys()) {
        this.documentFrequencies.set(token, (this.documentFrequencies.get(token) ?? 0) + 1);
      }
    }

    this.averageLength = totalLength / this.documentCount;
  }

  score(query: string): Map<number, number> {
    const queryTokens = tokenize(query);
    const scores = new Map<number, number>();

    if (this.documentCount === 0) {
      return scores;
    }

    for (let docIndex = 0; docIndex < this.documentCount; docIndex++) {
      const tf = this.termFrequencies.get(docIndex);
      if (!tf) continue;

      const docLength = this.documentLengths[docIndex];
      if (docLength === undefined) continue;

      let score = 0;
      for (const queryToken of queryTokens) {
        const termFreq = tf.get(queryToken);
        if (!termFreq) continue;

        let docFreq = this.documentFrequencies.get(queryToken);
        if (docFreq === undefined) continue;

        const idf = this.getIdf(queryToken, docFreq);
        const normalizedLength = docLength / this.averageLength;
        const denominator = termFreq + this.k1 * (1 - this.b + this.b * normalizedLength);
        score += idf * (termFreq * (this.k1 + 1)) / denominator;
      }

      if (score > 0) {
        scores.set(docIndex, score);
      }
    }

    return scores;
  }

  private getIdf(term: string, docFreq: number): number {
    let idf = this.idfCache.get(term);
    if (idf === undefined) {
      const n = this.documentCount;
      // Non-negative IDF so common terms still contribute a small positive score.
      const value = Math.log(1 + (n - docFreq + 0.5) / (docFreq + 0.5));
      this.idfCache.set(term, value);
      idf = value;
    }
    return idf;
  }
}