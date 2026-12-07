/**
 * StudioView.tsx — Phase M10 Multi-modal Studio Hub.
 *
 * Uses M2 Arctic & Steel Blue primitives and ArtifactCanvas sandboxed iframe
 * when previewing HTML documents (strictly avoids raw DOM HTML injection).
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  cancelStudioJob,
  createStudioJob,
  fetchStudioAssetText,
  listStudioAdapters,
  listStudioJobs,
  type MediaType,
  type StudioAdapterStatus,
  type StudioJobRecord,
} from '../lib/studioLabsApi';
import { ArtifactCanvas } from './ArtifactCanvas';
import { Badge, type BadgeVariant } from './ui/Badge';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { EmptyState } from './ui/EmptyState';
import { ErrorBanner } from './ui/ErrorBanner';
import { Skeleton } from './ui/Skeleton';
import type { ToastType } from './ui/ToastStack';

const DEFAULT_USER_ID = 'desktop-user';

export interface StudioViewProps {
  userId?: string;
  onNotify?: (toast: { type: ToastType; title: string; message?: string }) => void;
}

function adapterModeBadge(ad: StudioAdapterStatus): { label: string; variant: BadgeVariant } {
  const mode = ad.mode ?? (ad.configured ? 'cloud_api' : 'not_running');
  switch (mode) {
    case 'offline_native':
      return { label: 'Offline Native', variant: 'success' };
    case 'sovereign_local':
      return { label: 'Sovereign Local', variant: 'success' };
    case 'cloud_api':
      return { label: 'Cloud API', variant: 'info' };
    case 'not_running':
    default:
      return { label: 'Not Running', variant: 'muted' };
  }
}

function jobStatusVariant(status: StudioJobRecord['status']): BadgeVariant {
  switch (status) {
    case 'completed':
      return 'success';
    case 'running':
      return 'info';
    case 'queued':
      return 'warning';
    case 'failed':
    case 'cancelled':
      return 'error';
  }
}

export function StudioView({ userId = DEFAULT_USER_ID, onNotify }: StudioViewProps): React.ReactElement {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [adapters, setAdapters] = useState<StudioAdapterStatus[]>([]);
  const [jobs, setJobs] = useState<StudioJobRecord[]>([]);

  const [mediaType, setMediaType] = useState<MediaType>('document');
  const [docFormat, setDocFormat] = useState<'markdown' | 'html' | 'txt'>('markdown');
  const [prompt, setPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [previewJobId, setPreviewJobId] = useState<string | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [adRes, jobRes] = await Promise.all([
        listStudioAdapters(userId),
        listStudioJobs(userId),
      ]);
      if (!isMountedRef.current) return;
      setAdapters(adRes.adapters);
      setJobs(jobRes.jobs);
    } catch (err) {
      if (!isMountedRef.current) return;
      setError({ message: err instanceof Error ? err.message : 'Failed to load Studio workspace.' });
    } finally {
      if (isMountedRef.current) setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSubmitJob = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const parameters = mediaType === 'document' ? { format: docFormat } : {};
      const { job } = await createStudioJob(userId, {
        prompt: prompt.trim(),
        mediaType,
        parameters,
      });
      setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
      setPrompt('');
      onNotify?.({ type: 'success', title: `Studio Job (${mediaType})`, message: `Status: ${job.status}` });
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Studio job creation failed.', code: (err as { code?: string }).code });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelJob = async (jobId: string) => {
    setError(null);
    try {
      await cancelStudioJob(userId, jobId);
      await loadAll();
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Unable to cancel job.' });
    }
  };

  const handlePreviewAsset = async (job: StudioJobRecord) => {
    if (!job.assetId) return;
    setError(null);
    try {
      const text = await fetchStudioAssetText(userId, job.assetId);
      setPreviewJobId(job.id);
      setPreviewText(text);
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Unable to load generated asset.' });
    }
  };

  return (
    <div style={{ padding: '24px 28px', display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: 'var(--text-primary)' }}>
            NOXXIN Studio
          </h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
            Local Document generation and licensed Image, Audio, Video, and 3D Studio adapters.
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => void loadAll()}>
          ↻ Refresh
        </Button>
      </div>

      {error && <ErrorBanner message={error.message} code={error.code} onDismiss={() => setError(null)} />}

      {loading ? (
        <Card title="Loading Studio">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <Skeleton height={16} width="65%" />
            <Skeleton height={14} width="90%" />
          </div>
        </Card>
      ) : (
        <>
          <Card title="Media Adapters">
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))', gap: 10 }}>
              {adapters.map((ad) => {
                const badge = adapterModeBadge(ad);
                return (
                <div
                  key={ad.mediaType}
                  style={{
                    padding: 10,
                    borderRadius: 'var(--radius-md)',
                    border: mediaType === ad.mediaType ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
                    background: 'var(--bg-elevated)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong style={{ fontSize: 13, textTransform: 'uppercase', color: 'var(--text-primary)' }}>
                      {ad.mediaType}
                    </strong>
                    <Badge variant={badge.variant} size="sm">
                      {badge.label}
                    </Badge>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                    License: {ad.licenseInfo?.name ?? 'Local'}
                  </div>
                  {badge.label === 'Not Running' && (
                    <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                      Setup hint: Configure local {ad.mediaType} worker or provider key in Settings.
                    </div>
                  )}
                </div>
                );
              })}
            </div>
          </Card>

          <Card title="Create Studio Job">
            <form onSubmit={(e) => void handleSubmitJob(e)} style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              <select
                aria-label="Media type"
                value={mediaType}
                onChange={(e) => setMediaType(e.target.value as MediaType)}
                style={{
                  padding: '8px 10px',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--border-muted)',
                  background: 'var(--bg-base)',
                  color: 'var(--text-primary)',
                  fontSize: 12.5,
                }}
              >
                <option value="document">document (local)</option>
                <option value="image">image</option>
                <option value="audio">audio</option>
                <option value="video">video</option>
                <option value="3d">3d</option>
              </select>

              {mediaType === 'document' && (
                <select
                  aria-label="Document format"
                  value={docFormat}
                  onChange={(e) => setDocFormat(e.target.value as 'markdown' | 'html' | 'txt')}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-muted)',
                    background: 'var(--bg-base)',
                    color: 'var(--text-primary)',
                    fontSize: 12.5,
                  }}
                >
                  <option value="markdown">Markdown</option>
                  <option value="html">HTML (Sandboxed)</option>
                  <option value="txt">Plain Text</option>
                </select>
              )}

              <input
                type="text"
                aria-label="Studio prompt"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Describe what to generate..."
                style={{
                  flex: '1 1 280px',
                  padding: '8px 10px',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--border-muted)',
                  background: 'var(--bg-base)',
                  color: 'var(--text-primary)',
                  fontSize: 13,
                }}
              />
              <Button type="submit" isLoading={submitting} isDisabled={!prompt.trim()}>
                Generate Asset
              </Button>
            </form>
          </Card>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, alignItems: 'start' }}>
            <Card title={`Job Queue (${jobs.length})`}>
              {jobs.length === 0 ? (
                <EmptyState title="No Studio jobs" message="Submit a document or media prompt above to inspect queue status." />
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {jobs.map((job) => (
                    <div
                      key={job.id}
                      style={{
                        padding: 10,
                        borderRadius: 'var(--radius-md)',
                        border: previewJobId === job.id ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
                        background: 'var(--bg-elevated)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <Badge variant="muted" size="sm">{job.mediaType}</Badge>
                          <Badge variant={jobStatusVariant(job.status)} size="sm">{job.status}</Badge>
                        </div>
                        <div style={{ display: 'flex', gap: 6 }}>
                          {job.assetId && (
                            <Button size="sm" variant="secondary" onClick={() => void handlePreviewAsset(job)}>
                              Preview Asset
                            </Button>
                          )}
                          {(job.status === 'queued' || job.status === 'running') && (
                            <Button size="sm" variant="danger" onClick={() => void handleCancelJob(job.id)}>
                              Cancel
                            </Button>
                          )}
                        </div>
                      </div>
                      <div style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>{job.prompt}</div>
                      {job.error && <div style={{ fontSize: 11.5, color: 'var(--error)' }}>{job.error}</div>}
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card title="Asset Preview">
              {previewText === null ? (
                <EmptyState title="No asset selected" message="Click Preview Asset on any completed job to view output safely." />
              ) : previewText.trimStart().startsWith('<') ? (
                <ArtifactCanvas
                  artifact={{
                    id: previewJobId ?? 'studio-asset',
                    kind: 'html',
                    language: 'html',
                    title: 'Studio Asset Preview',
                    content: previewText,
                  }}
                />
              ) : (
                <pre
                  style={{
                    margin: 0,
                    padding: 12,
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-base)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-primary)',
                    fontFamily: 'var(--font-mono)',
                    fontSize: 12,
                    overflowX: 'auto',
                  }}
                >
                  {previewText}
                </pre>
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

export default StudioView;
