export type DataFormat = 'csv' | 'json' | 'markdown' | 'html';

export interface ColumnProfile {
  readonly name: string;
  readonly inferredType: 'number' | 'boolean' | 'string' | 'empty';
  readonly nullCount: number;
  readonly min?: number;
  readonly max?: number;
  readonly avg?: number;
}

export interface DataAnalysisReport {
  readonly title: string;
  readonly format: DataFormat;
  readonly rowCount: number;
  readonly columnCount: number;
  readonly columns: readonly ColumnProfile[];
  readonly previewRows: readonly Record<string, unknown>[];
  readonly summaryText: string;
  readonly exports: {
    readonly markdown: string;
    readonly json: string;
    readonly csv: string;
    readonly html: string;
  };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  fields.push(cur.trim());
  return fields;
}

function detectFormat(content: string, explicit?: DataFormat): DataFormat {
  if (explicit) return explicit;
  const trimmed = content.trim();
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) return 'json';
  if (/^<\s*(table|!doctype|html|div|tr)/i.test(trimmed)) return 'html';
  if (/^\s*\|.+\|\s*$/m.test(trimmed)) return 'markdown';
  return 'csv';
}

function parseRows(content: string, format: DataFormat): { headers: string[]; rows: Record<string, unknown>[] } {
  if (format === 'json') {
    const parsed: unknown = JSON.parse(content);
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    const records = arr.filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null && !Array.isArray(r));
    const headerSet = new Set<string>();
    for (const r of records) {
      for (const k of Object.keys(r)) headerSet.add(k);
    }
    return { headers: Array.from(headerSet), rows: records };
  }

  if (format === 'markdown') {
    const lines = content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith('|'));
    if (lines.length === 0) return { headers: [], rows: [] };
    const splitPipe = (line: string) =>
      line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    const headers = splitPipe(lines[0]);
    const rows: Record<string, unknown>[] = [];
    for (let i = 1; i < lines.length; i++) {
      if (/^\|[\s:-]+\|$/.test(lines[i].replace(/\|/g, '|').replace(/[^|:\-\s]/g, 'x')) === false && /^[:\-\s|]+$/.test(lines[i])) {
        continue;
      }
      const cells = splitPipe(lines[i]);
      if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
      const obj: Record<string, unknown> = {};
      headers.forEach((h, idx) => {
        obj[h] = cells[idx] ?? '';
      });
      rows.push(obj);
    }
    return { headers, rows };
  }

  if (format === 'html') {
    const rowMatches = Array.from(content.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi));
    if (rowMatches.length === 0) {
      return { headers: ['line'], rows: content.split(/\r?\n/).filter(Boolean).map((l) => ({ line: l.replace(/<[^>]+>/g, '').trim() })) };
    }
    const extractCells = (trHtml: string) =>
      Array.from(trHtml.matchAll(/<(?:th|td)[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)).map((m) =>
        m[1].replace(/<[^>]+>/g, '').trim(),
      );
    const headers = extractCells(rowMatches[0][1]);
    const rows: Record<string, unknown>[] = [];
    for (let i = 1; i < rowMatches.length; i++) {
      const cells = extractCells(rowMatches[i][1]);
      const obj: Record<string, unknown> = {};
      headers.forEach((h, idx) => {
        obj[h] = cells[idx] ?? '';
      });
      rows.push(obj);
    }
    return { headers, rows };
  }

  // CSV
  const lines = content.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };
  const headers = parseCsvLine(lines[0]);
  const rows: Record<string, unknown>[] = [];
  for (let i = 1; i < lines.length; i++) {
    const vals = parseCsvLine(lines[i]);
    const obj: Record<string, unknown> = {};
    headers.forEach((h, idx) => {
      obj[h] = vals[idx] ?? '';
    });
    rows.push(obj);
  }
  return { headers, rows };
}

function coerceNumeric(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function csvCell(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export class DataAnalyzer {
  analyze(input: { content: string; format?: DataFormat; title?: string }): DataAnalysisReport {
    const raw = input.content ?? '';
    if (!raw.trim()) {
      throw new Error('Non-empty data content is required.');
    }
    const format = detectFormat(raw, input.format);
    const { headers, rows } = parseRows(raw, format);
    const title = input.title?.trim() || `Dataset (${format.toUpperCase()})`;

    const columns: ColumnProfile[] = headers.map((name) => {
      let nullCount = 0;
      let numericCount = 0;
      let boolCount = 0;
      let nonNull = 0;
      const nums: number[] = [];

      for (const r of rows) {
        const val = r[name];
        if (val === null || val === undefined || (typeof val === 'string' && val.trim() === '')) {
          nullCount += 1;
          continue;
        }
        nonNull += 1;
        if (typeof val === 'boolean' || val === 'true' || val === 'false') {
          boolCount += 1;
        } else {
          const n = coerceNumeric(val);
          if (n !== null) {
            numericCount += 1;
            nums.push(n);
          }
        }
      }

      const inferredType: ColumnProfile['inferredType'] =
        nonNull === 0
          ? 'empty'
          : numericCount === nonNull
            ? 'number'
            : boolCount === nonNull
              ? 'boolean'
              : 'string';

      if (inferredType === 'number' && nums.length > 0) {
        const min = Math.min(...nums);
        const max = Math.max(...nums);
        const avg = Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 1000) / 1000;
        return { name, inferredType, nullCount, min, max, avg };
      }
      return { name, inferredType, nullCount };
    });

    const previewRows = rows.slice(0, 25);
    const summaryText = `Analyzed "${title}" (${format.toUpperCase()}): ${rows.length} row(s), ${headers.length} column(s).`;

    const mdHeader = `| Column | Type | Nulls | Stats |\n| --- | --- | --- | --- |\n` +
      columns
        .map((c) => `| ${c.name} | ${c.inferredType} | ${c.nullCount} | ${c.min !== undefined ? `min=${c.min}, max=${c.max}, avg=${c.avg}` : '-'} |`)
        .join('\n');
    const markdown = `# ${title}\n\n${summaryText}\n\n${mdHeader}`;

    const csvOut = [
      headers.map(csvCell).join(','),
      ...rows.map((r) => headers.map((h) => csvCell(r[h])).join(',')),
    ].join('\n');

    const htmlRows = previewRows
      .map((r) => `<tr>${headers.map((h) => `<td>${escapeHtml(String(r[h] ?? ''))}</td>`).join('')}</tr>`)
      .join('');
    const html = `<table><thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead><tbody>${htmlRows}</tbody></table>`;

    return {
      title,
      format,
      rowCount: rows.length,
      columnCount: headers.length,
      columns,
      previewRows,
      summaryText,
      exports: {
        markdown,
        json: JSON.stringify({ title, format, rowCount: rows.length, columns, rows: previewRows }, null, 2),
        csv: csvOut,
        html,
      },
    };
  }
}
