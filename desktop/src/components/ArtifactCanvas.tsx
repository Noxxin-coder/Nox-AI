/**
 * ArtifactCanvas.tsx — Sandboxed Live Artifact Canvas for HTML/SVG/Code/Mermaid/Markdown.
 *
 * Security invariants:
 * - HTML & SVG live previews MUST render strictly inside <iframe sandbox="" srcDoc={...} />
 *   (no scripts, no same-origin access, zero DOM HTML injection).
 */

import React, { useCallback, useState } from 'react';
import type { ArtifactRecord } from '../lib/chatApi';
import { Button } from './ui/Button';
import { Badge } from './ui/Badge';

export interface ArtifactCanvasProps {
  artifact: ArtifactRecord;
  onClose?: () => void;
}

export function ArtifactCanvas({ artifact, onClose }: ArtifactCanvasProps): React.ReactElement {
  const canPreview = artifact.kind === 'html' || artifact.kind === 'svg';
  const [tab, setTab] = useState<'preview' | 'code'>(canPreview ? 'preview' : 'code');
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard?.writeText(artifact.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard unavailable in headless test
    }
  }, [artifact.content]);

  const handleDownload = useCallback(() => {
    const ext = artifact.kind === 'html' ? 'html' : artifact.kind === 'svg' ? 'svg' : artifact.kind === 'json' ? 'json' : 'txt';
    const blob = new Blob([artifact.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${artifact.id}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  }, [artifact]);

  const previewDoc = artifact.kind === 'svg'
    ? `<!doctype html><html><body style="margin:0;padding:16px;display:grid;place-items:center;background:#101820;color:#F0F2F4;">${artifact.content}</body></html>`
    : artifact.content;

  return (
    <aside
      aria-label="Live Artifact Canvas"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        background: 'var(--bg-panel)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-lg)',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '10px 14px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-elevated)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <Badge variant="info" size="sm">{artifact.kind}</Badge>
          <span
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: 'var(--text-primary)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {artifact.title}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {canPreview && (
            <>
              <Button variant={tab === 'preview' ? 'primary' : 'ghost'} size="sm" onClick={() => setTab('preview')}>
                Preview
              </Button>
              <Button variant={tab === 'code' ? 'primary' : 'ghost'} size="sm" onClick={() => setTab('code')}>
                Code
              </Button>
            </>
          )}
          <Button variant="ghost" size="sm" onClick={() => void handleCopy()}>
            {copied ? 'Copied' : 'Copy'}
          </Button>
          <Button variant="ghost" size="sm" onClick={handleDownload}>
            Download
          </Button>
          {onClose && (
            <Button variant="ghost" size="sm" aria-label="Close artifact canvas" onClick={onClose}>
              ✕
            </Button>
          )}
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 240, overflow: 'auto', background: 'var(--bg-base)' }}>
        {tab === 'preview' && canPreview ? (
          <iframe
            title={artifact.title}
            sandbox=""
            srcDoc={previewDoc}
            style={{
              width: '100%',
              height: '100%',
              minHeight: 280,
              border: 'none',
              background: '#FFFFFF',
            }}
          />
        ) : (
          <pre
            data-selectable="true"
            style={{
              margin: 0,
              padding: 16,
              fontSize: 12,
              lineHeight: 1.5,
              fontFamily: 'var(--font-mono)',
              color: 'var(--text-secondary)',
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
            }}
          >
            <code>{artifact.content}</code>
          </pre>
        )}
      </div>
    </aside>
  );
}

export default ArtifactCanvas;
