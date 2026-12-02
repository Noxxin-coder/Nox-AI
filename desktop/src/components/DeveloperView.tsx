/**
 * DeveloperView.tsx — Phase M8/M9 Developer & Data IDE + NOXXIN CONTROL Ledger/Approvals.
 *
 * Strictly zero DOM HTML injection. Uses allowlisted command presets only.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  analyzeData,
  decideControlApproval,
  deleteDevFile,
  getDevGitStatus,
  listControlApprovals,
  listControlLedger,
  listDevFiles,
  readDevFile,
  rollbackControlAction,
  runDevPreset,
  writeDevFile,
  type ActionLedgerEntry,
  type ControlApprovalRecord,
  type DataAnalysisReport,
  type DataFormat,
  type DevFileEntry,
  type SafeCommandPreset,
} from '../lib/devControlApi';
import { listWorkspaces, type WorkspaceRecord } from '../lib/primeResearchApi';
import { Badge, type BadgeVariant } from './ui/Badge';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { EmptyState } from './ui/EmptyState';
import { ErrorBanner } from './ui/ErrorBanner';
import type { ToastType } from './ui/ToastStack';

const DEFAULT_USER_ID = 'desktop-user';

export interface DeveloperViewProps {
  userId?: string;
  onNotify?: (toast: { type: ToastType; title: string; message?: string }) => void;
}

type DevTab = 'ide' | 'data' | 'control';

function approvalBadge(status: string): BadgeVariant {
  switch (status) {
    case 'approved':
    case 'executed':
      return 'success';
    case 'pending':
    case 'awaiting_approval':
    case 'rolled_back':
      return 'warning';
    case 'denied':
    case 'failed':
    case 'blocked':
      return 'error';
    default:
      return 'muted';
  }
}

export function DeveloperView({ userId = DEFAULT_USER_ID, onNotify }: DeveloperViewProps): React.ReactElement {
  const [tab, setTab] = useState<DevTab>('ide');
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);

  // IDE state
  const [workspaces, setWorkspaces] = useState<WorkspaceRecord[]>([]);
  const [workspacePath, setWorkspacePath] = useState('');
  const [files, setFiles] = useState<DevFileEntry[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [editorContent, setEditorContent] = useState('');
  const [savingFile, setSavingFile] = useState(false);
  const [commandOutput, setCommandOutput] = useState<string | null>(null);
  const [runningPreset, setRunningPreset] = useState<SafeCommandPreset | null>(null);

  // Data Studio state
  const [dataInput, setDataInput] = useState('name,latency_ms,ok\nnox-core,120,true\nollama,45,true');
  const [dataTitle, setDataTitle] = useState('Benchmark Sample');
  const [dataFormat, setDataFormat] = useState<'auto' | DataFormat>('auto');
  const [analyzing, setAnalyzing] = useState(false);
  const [report, setReport] = useState<DataAnalysisReport | null>(null);
  const [exportFormat, setExportFormat] = useState<DataFormat>('markdown');

  // CONTROL Approvals & Ledger state
  const [approvals, setApprovals] = useState<ControlApprovalRecord[]>([]);
  const [ledger, setLedger] = useState<ActionLedgerEntry[]>([]);
  const [loadingControl, setLoadingControl] = useState(false);

  const refreshControl = useCallback(async () => {
    setLoadingControl(true);
    try {
      const [appRes, ledRes] = await Promise.all([
        listControlApprovals(userId),
        listControlLedger(userId, 50),
      ]);
      setApprovals(appRes.approvals);
      setLedger(ledRes.ledger);
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Failed to load control ledger.' });
    } finally {
      setLoadingControl(false);
    }
  }, [userId]);

  useEffect(() => {
    void (async () => {
      try {
        const wsRes = await listWorkspaces(userId);
        setWorkspaces(wsRes.workspaces);
        const withPath = wsRes.workspaces.find((w) => w.rootPath);
        if (withPath?.rootPath) {
          setWorkspacePath((prev) => prev || withPath.rootPath!);
        }
      } catch { /* non-fatal */ }
      await refreshControl();
    })();
  }, [userId, refreshControl]);

  const handleLoadWorkspace = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!workspacePath.trim()) return;
    setLoadingFiles(true);
    setError(null);
    try {
      const res = await listDevFiles(userId, workspacePath.trim());
      setFiles(res.files);
      await refreshControl();
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Unable to browse workspace.', code: (err as { code?: string }).code });
    } finally {
      setLoadingFiles(false);
    }
  };

  const handleOpenFile = async (relPath: string) => {
    setError(null);
    try {
      const res = await readDevFile(userId, workspacePath.trim(), relPath);
      setActiveFilePath(res.path);
      setEditorContent(res.content);
      await refreshControl();
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Unable to open file.', code: (err as { code?: string }).code });
    }
  };

  const handleSaveFile = async () => {
    if (!workspacePath.trim() || !activeFilePath) return;
    setSavingFile(true);
    setError(null);
    try {
      await writeDevFile(userId, workspacePath.trim(), activeFilePath, editorContent);
      onNotify?.({ type: 'success', title: 'File Saved (Tier 1)', message: `${activeFilePath} snapshot stored in ledger.` });
      await refreshControl();
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Unable to save file.', code: (err as { code?: string }).code });
    } finally {
      setSavingFile(false);
    }
  };

  const handleRequestDeleteFile = async () => {
    if (!workspacePath.trim() || !activeFilePath) return;
    setError(null);
    try {
      const res = await deleteDevFile(userId, workspacePath.trim(), activeFilePath);
      if (res.approvalRequired) {
        onNotify?.({ type: 'info', title: 'Tier 3 Approval Queued', message: `Approve deletion of ${activeFilePath} in NOXXIN CONTROL.` });
        setTab('control');
        await refreshControl();
      }
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Delete request failed.', code: (err as { code?: string }).code });
    }
  };

  const handleRunPreset = async (preset: SafeCommandPreset) => {
    if (!workspacePath.trim()) return;
    setRunningPreset(preset);
    setError(null);
    try {
      const { result } = await runDevPreset(userId, workspacePath.trim(), preset);
      setCommandOutput(`$ ${preset} (exit ${result.exitCode})\n${result.stdout}${result.stderr ? '\n[stderr]\n' + result.stderr : ''}`);
      await refreshControl();
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Command preset failed.', code: (err as { code?: string }).code });
    } finally {
      setRunningPreset(null);
    }
  };

  const handleGitInspect = async () => {
    if (!workspacePath.trim()) return;
    setError(null);
    try {
      const { status, diff } = await getDevGitStatus(userId, workspacePath.trim());
      setCommandOutput(
        `[git status --short]\n${status.stdout || '(clean)'}\n\n[git diff]\n${diff.stdout || '(no unstaged diff)'}`,
      );
      await refreshControl();
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Git inspect failed.', code: (err as { code?: string }).code });
    }
  };

  const handleAnalyzeData = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dataInput.trim()) return;
    setAnalyzing(true);
    setError(null);
    try {
      const res = await analyzeData(userId, {
        content: dataInput,
        format: dataFormat === 'auto' ? undefined : dataFormat,
        title: dataTitle.trim() || undefined,
      });
      setReport(res.report);
      onNotify?.({ type: 'success', title: 'Dataset Analyzed', message: res.report.summaryText });
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Dataset analysis failed.' });
    } finally {
      setAnalyzing(false);
    }
  };

  const handleDecideApproval = async (approvalId: string, decision: 'approved' | 'denied') => {
    setError(null);
    try {
      await decideControlApproval(userId, approvalId, decision);
      onNotify?.({ type: decision === 'approved' ? 'success' : 'info', title: `Approval ${decision}`, message: approvalId });
      await refreshControl();
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Approval update failed.' });
    }
  };

  const handleRollback = async (ledgerId: string) => {
    setError(null);
    try {
      await rollbackControlAction(userId, ledgerId);
      onNotify?.({ type: 'success', title: 'Rollback Applied', message: `Restored previous state for ${ledgerId}` });
      if (activeFilePath && workspacePath.trim()) {
        await handleOpenFile(activeFilePath).catch(() => undefined);
      }
      await refreshControl();
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Rollback failed.' });
    }
  };

  const pendingCount = approvals.filter((a) => a.status === 'pending').length;

  return (
    <div style={{ padding: '24px 28px', display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h1 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: 'var(--text-primary)' }}>
              Developer &amp; Data IDE + NOXXIN CONTROL
            </h1>
            {pendingCount > 0 && <Badge variant="warning">{pendingCount} Pending Approval</Badge>}
          </div>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
            Workspace-contained editor, allowlisted git/build runner, tabular Data Analyzer, and Tier 0–3 policy ledger.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <Button size="sm" variant={tab === 'ide' ? 'primary' : 'secondary'} onClick={() => setTab('ide')}>
            Code &amp; Diffs
          </Button>
          <Button size="sm" variant={tab === 'data' ? 'primary' : 'secondary'} onClick={() => setTab('data')}>
            Data Analyzer
          </Button>
          <Button size="sm" variant={tab === 'control' ? 'primary' : 'secondary'} onClick={() => setTab('control')}>
            CONTROL ({approvals.length})
          </Button>
        </div>
      </div>

      {error && <ErrorBanner message={error.message} code={error.code} onDismiss={() => setError(null)} />}

      {tab === 'ide' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <Card title="Authorized Workspace Root">
            <form onSubmit={(e) => void handleLoadWorkspace(e)} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              {workspaces.some((w) => w.rootPath) && (
                <select
                  aria-label="Workspace preset"
                  value={workspacePath}
                  onChange={(e) => setWorkspacePath(e.target.value)}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-muted)',
                    background: 'var(--bg-base)',
                    color: 'var(--text-primary)',
                    fontSize: 12.5,
                  }}
                >
                  <option value="">Select workspace...</option>
                  {workspaces.filter((w) => w.rootPath).map((w) => (
                    <option key={w.id} value={w.rootPath!}>{w.name} ({w.rootPath})</option>
                  ))}
                </select>
              )}
              <input
                type="text"
                aria-label="Workspace path"
                value={workspacePath}
                onChange={(e) => setWorkspacePath(e.target.value)}
                placeholder="Absolute authorized workspace directory path"
                style={{
                  flex: '1 1 300px',
                  padding: '8px 10px',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--border-muted)',
                  background: 'var(--bg-base)',
                  color: 'var(--text-primary)',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 12.5,
                }}
              />
              <Button type="submit" isLoading={loadingFiles} isDisabled={!workspacePath.trim()}>
                Browse Files
              </Button>
              <Button type="button" variant="secondary" isDisabled={!workspacePath.trim()} onClick={() => void handleGitInspect()}>
                Git Status &amp; Diff
              </Button>
            </form>
          </Card>

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 280px) 1fr', gap: 16, alignItems: 'start' }}>
            <Card title={`Files (${files.filter((f) => f.kind === 'file').length})`}>
              {files.length === 0 ? (
                <EmptyState title="No files loaded" message="Enter an authorized workspace path and click Browse Files." />
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 420, overflowY: 'auto' }}>
                  {files.filter((f) => f.kind === 'file').map((file) => {
                    const active = activeFilePath === file.path;
                    return (
                      <button
                        key={file.path}
                        type="button"
                        onClick={() => void handleOpenFile(file.path)}
                        style={{
                          textAlign: 'left',
                          padding: '6px 8px',
                          borderRadius: 'var(--radius-sm)',
                          border: active ? '1px solid var(--accent)' : '1px solid transparent',
                          background: active ? 'var(--accent-muted)' : 'var(--bg-elevated)',
                          color: 'var(--text-primary)',
                          fontFamily: 'var(--font-mono)',
                          fontSize: 11.5,
                          cursor: 'pointer',
                        }}
                      >
                        {file.path}
                      </button>
                    );
                  })}
                </div>
              )}
            </Card>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <Card
                title={activeFilePath ? `Editor — ${activeFilePath}` : 'File Editor'}
                action={
                  activeFilePath ? (
                    <div style={{ display: 'flex', gap: 8 }}>
                      <Button size="sm" onClick={() => void handleSaveFile()} isLoading={savingFile}>
                        Save File (Tier 1)
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => void handleRequestDeleteFile()}>
                        Request Delete (Tier 3)
                      </Button>
                    </div>
                  ) : undefined
                }
              >
                {!activeFilePath ? (
                  <EmptyState title="Select a file" message="Pick a file on the left to inspect or edit with Tier 1 rollback snapshots." />
                ) : (
                  <textarea
                    aria-label="Code editor"
                    value={editorContent}
                    onChange={(e) => setEditorContent(e.target.value)}
                    rows={14}
                    style={{
                      width: '100%',
                      padding: 12,
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--border-muted)',
                      background: 'var(--bg-base)',
                      color: 'var(--text-primary)',
                      fontFamily: 'var(--font-mono)',
                      fontSize: 12.5,
                      lineHeight: 1.5,
                      resize: 'vertical',
                    }}
                  />
                )}
              </Card>

              <Card
                title="Allowlisted Command Runner"
                subtitle="Executes fixed safe binaries only via execFile (never arbitrary shell strings)."
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: commandOutput ? 10 : 0 }}>
                  {(['git_status', 'git_diff', 'npm_typecheck', 'npm_test', 'npm_build', 'node_version'] as SafeCommandPreset[]).map((preset) => (
                    <Button
                      key={preset}
                      size="sm"
                      variant="secondary"
                      isDisabled={!workspacePath.trim()}
                      isLoading={runningPreset === preset}
                      onClick={() => void handleRunPreset(preset)}
                    >
                      {preset}
                    </Button>
                  ))}
                </div>
                {commandOutput && (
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
                      maxHeight: 240,
                    }}
                  >
                    {commandOutput}
                  </pre>
                )}
              </Card>
            </div>
          </div>
        </div>
      )}

      {tab === 'data' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <Card title="Data Studio Analyzer (CSV / JSON / Markdown / HTML)">
            <form onSubmit={(e) => void handleAnalyzeData(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <input
                  type="text"
                  aria-label="Dataset title"
                  value={dataTitle}
                  onChange={(e) => setDataTitle(e.target.value)}
                  placeholder="Dataset title"
                  style={{
                    flex: '1 1 200px',
                    padding: '8px 10px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-muted)',
                    background: 'var(--bg-base)',
                    color: 'var(--text-primary)',
                    fontSize: 12.5,
                  }}
                />
                <select
                  aria-label="Dataset format"
                  value={dataFormat}
                  onChange={(e) => setDataFormat(e.target.value as 'auto' | DataFormat)}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-muted)',
                    background: 'var(--bg-base)',
                    color: 'var(--text-primary)',
                    fontSize: 12.5,
                  }}
                >
                  <option value="auto">Auto-detect</option>
                  <option value="csv">CSV</option>
                  <option value="json">JSON</option>
                  <option value="markdown">Markdown Table</option>
                  <option value="html">HTML Table</option>
                </select>
                <Button type="submit" isLoading={analyzing} isDisabled={!dataInput.trim()}>
                  Analyze Dataset
                </Button>
              </div>
              <textarea
                aria-label="Raw dataset content"
                value={dataInput}
                onChange={(e) => setDataInput(e.target.value)}
                rows={6}
                style={{
                  width: '100%',
                  padding: 10,
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--border-muted)',
                  background: 'var(--bg-base)',
                  color: 'var(--text-primary)',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 12,
                }}
              />
            </form>
          </Card>

          {report && (
            <Card
              title={`${report.title} — Schema & Stats`}
              subtitle={report.summaryText}
              action={<Badge variant="info">{report.rowCount} rows × {report.columnCount} cols</Badge>}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 10 }}>
                  {report.columns.map((col) => (
                    <div
                      key={col.name}
                      style={{
                        padding: 10,
                        borderRadius: 'var(--radius-md)',
                        border: '1px solid var(--border-subtle)',
                        background: 'var(--bg-elevated)',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>{col.name}</strong>
                        <Badge variant="muted" size="sm">{col.inferredType}</Badge>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 4 }}>
                        Nulls: {col.nullCount}
                        {col.min !== undefined ? ` | Min ${col.min} • Max ${col.max} • Avg ${col.avg}` : ''}
                      </div>
                    </div>
                  ))}
                </div>

                <div>
                  <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                    {(['markdown', 'json', 'csv', 'html'] as DataFormat[]).map((fmt) => (
                      <Button
                        key={fmt}
                        size="sm"
                        variant={exportFormat === fmt ? 'primary' : 'ghost'}
                        onClick={() => setExportFormat(fmt)}
                      >
                        Export {fmt.toUpperCase()}
                      </Button>
                    ))}
                  </div>
                  <pre
                    style={{
                      margin: 0,
                      padding: 10,
                      borderRadius: 'var(--radius-md)',
                      background: 'var(--bg-base)',
                      border: '1px solid var(--border-subtle)',
                      color: 'var(--text-primary)',
                      fontFamily: 'var(--font-mono)',
                      fontSize: 11.5,
                      overflowX: 'auto',
                    }}
                  >
                    {report.exports[exportFormat]}
                  </pre>
                </div>
              </div>
            </Card>
          )}
        </div>
      )}

      {tab === 'control' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, alignItems: 'start' }}>
          <Card
            title={`Tier 3 Approval Queue (${approvals.length})`}
            action={<Button size="sm" variant="ghost" onClick={() => void refreshControl()} isLoading={loadingControl}>↻</Button>}
          >
            {approvals.length === 0 ? (
              <EmptyState title="No approvals requested" message="High-impact Tier 3 deletes or privileged ops appear here." />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {approvals.map((app) => (
                  <div
                    key={app.id}
                    style={{
                      padding: 10,
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--border-subtle)',
                      background: 'var(--bg-elevated)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>
                        Tier {app.tier}: {app.actionType}
                      </strong>
                      <Badge variant={approvalBadge(app.status)} size="sm">{app.status}</Badge>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>{app.target}</div>
                    {app.status === 'pending' && (
                      <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                        <Button size="sm" variant="success" onClick={() => void handleDecideApproval(app.id, 'approved')}>
                          Approve
                        </Button>
                        <Button size="sm" variant="danger" onClick={() => void handleDecideApproval(app.id, 'denied')}>
                          Deny
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card title={`Action Ledger (${ledger.length})`}>
            {ledger.length === 0 ? (
              <EmptyState title="Ledger empty" message="All workspace reads, writes, commands, and rollbacks appear here." />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 460, overflowY: 'auto' }}>
                {ledger.map((entry) => (
                  <div
                    key={entry.id}
                    style={{
                      padding: 10,
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--border-subtle)',
                      background: 'var(--bg-elevated)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Badge variant="muted" size="sm">T{entry.tier}</Badge>
                        <Badge variant={approvalBadge(entry.status)} size="sm">{entry.status}</Badge>
                        <strong style={{ fontSize: 12, color: 'var(--text-primary)' }}>{entry.actionType}</strong>
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 3, wordBreak: 'break-all' }}>
                        {entry.target} — {entry.detail}
                      </div>
                    </div>
                    {entry.rollbackJson && entry.status !== 'rolled_back' && (
                      <Button size="sm" variant="secondary" onClick={() => void handleRollback(entry.id)}>
                        Rollback
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}

export default DeveloperView;
