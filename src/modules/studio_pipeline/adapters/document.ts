import type { StudioAdapter, StudioJob, AdapterLicenseInfo } from '../types.js';

function escapeHtml(userContent: string): string {
  return userContent.replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      case "'": return '&#39;';
      default: return c;
    }
  });
}

function randomId(): string {
  return Math.random().toString(36).slice(2, 10);
}

function generateMarkdown(job: StudioJob): string {
  const { prompt } = job;
  const params = job.parameters ?? {};
  const sections: string[] = [];

  if (params.title) {
    sections.push(`# ${escapeHtml(String(params.title))}`);
  }
  sections.push('');
  sections.push('## Summary');
  sections.push('');
  sections.push(escapeHtml(String(prompt ?? '')));
  sections.push('');

  if (params.features) {
    const features = Array.isArray(params.features) ? params.features : [String(params.features)];
    sections.push('## Features');
    sections.push('');
    for (const f of features) {
      sections.push(`- ${escapeHtml(String(f))}`);
    }
    sections.push('');
  }

  if (params.useCases) {
    const uses = Array.isArray(params.useCases) ? params.useCases : [String(params.useCases)];
    sections.push('## Use Cases');
    sections.push('');
    for (const u of uses) {
      sections.push(`- ${escapeHtml(String(u))}`);
    }
    sections.push('');
  }

  sections.push('---');
  sections.push(`*Generated ${new Date().toISOString()}*`);
  sections.push(`*Random ID: ${randomId()}*`);
  return sections.join('\n');
}

function generateJson(job: StudioJob): string {
  const { prompt } = job;
  const params = job.parameters ?? {};
  const obj: Record<string, unknown> = {
    title: params.title ?? 'Document',
    prompt: prompt ?? '',
    generatedAt: new Date().toISOString(),
    randomId: randomId(),
  };
  if (params.includeMetadata) {
    obj.metadata = params;
  }
  return JSON.stringify(obj, null, 2);
}

function generateCsv(job: StudioJob): string {
  const { prompt } = job;
  const escape = (s: string) => `"${String(s).replace(/"/g, '""')}"`;
  const headers = ['id', 'prompt', 'generatedAt'];
  const row = [randomId(), prompt ?? '', new Date().toISOString()];
  return [headers.map(escape), row.map(escape)].map(r => r.join(',')).join('\n');
}

function generateHtml(job: StudioJob): string {
  const { prompt } = job;
  const params = job.parameters ?? {};
  const title = params.title ?? 'Generated Document';
  const safeTitle = escapeHtml(String(title));
  const safePrompt = escapeHtml(String(prompt ?? ''));
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${safeTitle}</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 800px; margin: 2rem auto; line-height: 1.6; color: #333; }
    h1 { color: #2d3748; }
    pre { background: #f7fafc; padding: 1rem; border-radius: 4px; overflow-x: auto; }
    .meta { color: #718096; font-size: 0.9rem; margin-bottom: 2rem; }
  </style>
</head>
<body>
  <h1>${safeTitle}</h1>
  <div class="meta">Generated ${new Date().toISOString()}</div>
  <p>${safePrompt}</p>
  <hr>
  <p><small>*Random ID: ${randomId()}*</small></p>
</body>
</html>`;
}

export class DocumentStudioAdapter implements StudioAdapter {
  readonly mediaType = 'document' as const;
  readonly license = 'MIT';
  readonly estimatedCostPerUnit = 0.005;
  readonly configured = true;
  readonly mode = 'offline_native' as const;
  readonly licenseInfo: AdapterLicenseInfo = {
    licenseId: 'MIT',
    commercialAllowed: true,
    attributionRequired: false,
    modelName: 'offline-document',
  };

  async generate(
    job: StudioJob,
    options?: { abortSignal?: AbortSignal },
  ): Promise<{ content: string | Uint8Array; mimeType?: string; cost?: number; license?: string }> {
    const format = (job.parameters?.format ?? 'markdown') as 'markdown' | 'json' | 'csv' | 'html';
    switch (format) {
      case 'json':
        return { content: generateJson(job), mimeType: 'application/json', cost: this.estimatedCostPerUnit, license: this.license };
      case 'csv':
        return { content: generateCsv(job), mimeType: 'text/csv', cost: this.estimatedCostPerUnit, license: this.license };
      case 'html':
        return { content: generateHtml(job), mimeType: 'text/html', cost: this.estimatedCostPerUnit, license: this.license };
      case 'markdown':
      default:
        return { content: generateMarkdown(job), mimeType: 'text/markdown', cost: this.estimatedCostPerUnit, license: this.license };
    }
  }
}

export const defaultDocumentStudioAdapter = new DocumentStudioAdapter();