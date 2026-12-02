/**
 * WorkspacesPrimeView.tsx — Phase M7 Workspaces & NOXXIN PRIME 12-Mode DAG Orchestrator.
 */

import React, { useCallback, useEffect, useState } from 'react';
import type { OperatingMode } from '../lib/tauriBridge';
import {
  cancelPrimeRun,
  createWorkspace,
  deleteWorkspace,
  getPrimeRun,
  listPrimeRuns,
  listWorkspaces,
  pausePrimeRun,
  resumePrimeRun,
  startPrimeRun,
  type PrimeCheckpoint,
  type PrimeMode,
  type PrimeRunRecord,
  type WorkspacePrivacyMode,
  type WorkspaceRecord,
} from '../lib/primeResearchApi';
import { Badge, type BadgeVariant } from './ui/Badge';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { EmptyState } from './ui/EmptyState';
import { ErrorBanner } from './ui/ErrorBanner';
import { Skeleton } from './ui/Skeleton';
import type { ToastType } from './ui/ToastStack';

const DEFAULT_USER_ID = 'desktop-user';

const PRIME_MODE_META: ReadonlyArray<{ id: PrimeMode; label: string; hint: string }> = [
  { id: 'autonomous', label: 'Autonomous', hint: 'Plan → execute → verify loop' },
  { id: 'direct', label: 'Direct', hint: 'Single-step fast completion' },
  { id: 'collaboration', label: 'Collaboration', hint: 'Multi-role specialist sync' },
  { id: 'debate', label: 'Debate', hint: 'Pro/Con synthesis with judge' },
  { id: 'council', label: 'Council', hint: 'Architect + Risk + User panel' },
  { id: 'swarm', label: 'Swarm', hint: 'Parallel workers + aggregator' },
  { id: 'sequential', label: 'Sequential', hint: 'Stage-gated ordered chain' },
  { id: 'deep_research', label: 'Deep Research', hint: 'Plan + evidence + critique' },
  { id: 'architect', label: 'Architect', hint: 'Contracts, schemas & blueprints' },
  { id: 'critic', label: 'Critic', hint: 'Failure-mode & edge audit' },
  { id: 'review', label: 'Review', hint: 'Diff audit & security sign-off' },
  { id: 'simulation', label: 'Simulation', hint: 'Hypothesis rollout modeling' },
];

export interface WorkspacesPrimeViewProps {
  userId?: string;
  operatingMode?: OperatingMode;
  onNotify?: (toast: { type: ToastType; title: string; message?: string }) => void;
}

function statusBadgeVariant(status: string): BadgeVariant {
  switch (status) {
    case 'completed':
      return 'success';
    case 'running':
      return 'info';
    case 'paused':
    case 'queued':
      return 'warning';
    case 'failed':
    case 'cancelled':
    case 'LOOP_LIMIT_EXCEEDED':
      return 'error';
    default:
      return 'muted';
  }
}

export function WorkspacesPrimeView({
  userId = DEFAULT_USER_ID,
  operatingMode = 'hybrid',
  onNotify,
}: WorkspacesPrimeViewProps): React.ReactElement {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);

  // Workspaces
  const [workspaces, setWorkspaces] = useState<WorkspaceRecord[]>([]);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>('');
  const [wsName, setWsName] = useState('');
  const [wsPath, setWsPath] = useState('');
  const [wsPrivacy, setWsPrivacy] = useState<WorkspacePrivacyMode>('hybrid');
  const [creatingWs, setCreatingWs] = useState(false);

  // PRIME runs
  const [runs, setRuns] = useState<PrimeRunRecord[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [checkpoints, setCheckpoints] = useState<PrimeCheckpoint[]>([]);
  const [mode, setMode] = useState<PrimeMode>('autonomous');
  const [goal, setGoal] = useState('');
  const [autoExecute, setAutoExecute] = useState(true);
  const [launching, setLaunching] = useState(false);

  const loadRunDetail = useCallback(async (runId: string) => {
    try {
      const detail = await getPrimeRun(userId, runId);
      setCheckpoints(detail.checkpoints);
      setRuns((prev) => prev.map((r) => (r.id === detail.run.id ? detail.run : r)));
    } catch {
      /* non-fatal */
    }
  }, [userId]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [wsRes, runsRes] = await Promise.all([
        listWorkspaces(userId),
        listPrimeRuns(userId),
      ]);
      setWorkspaces(wsRes.workspaces);
      setRuns(runsRes.runs);
      const firstRun = runsRes.runs[0]?.id ?? null;
      setSelectedRunId((prev) => prev ?? firstRun);
      if (firstRun) {
        await loadRunDetail(firstRun);
      }
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Failed to load workspaces & PRIME runs.' });
    } finally {
      setLoading(false);
    }
  }, [userId, loadRunDetail]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSelectRun = async (runId: string) => {
    setSelectedRunId(runId);
    await loadRunDetail(runId);
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!wsName.trim() || creatingWs) return;
    setCreatingWs(true);
    setError(null);
    try {
      const { workspace } = await createWorkspace(userId, {
        name: wsName.trim(),
        rootPath: wsPath.trim() || undefined,
        privacyMode: wsPrivacy,
      });
      setWorkspaces((prev) => [workspace, ...prev]);
      setSelectedWorkspaceId(workspace.id);
      setWsName('');
      setWsPath('');
      onNotify?.({ type: 'success', title: 'Workspace Created', message: workspace.name });
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Unable to create workspace.' });
    } finally {
      setCreatingWs(false);
    }
  };

  const handleDeleteWorkspace = async (workspaceId: string) => {
    setError(null);
    try {
      await deleteWorkspace(userId, workspaceId);
      setWorkspaces((prev) => prev.filter((w) => w.id !== workspaceId));
      if (selectedWorkspaceId === workspaceId) {
        setSelectedWorkspaceId('');
      }
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Unable to delete workspace.' });
    }
  };

  const handleStartRun = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!goal.trim() || launching) return;
    setLaunching(true);
    setError(null);
    try {
      const { run, checkpoints: cps } = await startPrimeRun(userId, {
        goal: goal.trim(),
        mode,
        workspaceId: selectedWorkspaceId || null,
        privacyMode: operatingMode,
        autoExecute,
      });
      setRuns((prev) => [run, ...prev.filter((r) => r.id !== run.id)]);
      setSelectedRunId(run.id);
      setCheckpoints(cps);
      setGoal('');
      onNotify?.({ type: 'success', title: `PRIME (${run.mode})`, message: `Run status: ${run.status}` });
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Unable to start PRIME run.' });
    } finally {
      setLaunching(false);
    }
  };

  const handleControlRun = async (action: 'pause' | 'resume' | 'cancel', runId: string) => {
    setError(null);
    try {
      const { run } = action === 'pause'
        ? await pausePrimeRun(userId, runId)
        : action === 'resume'
          ? await resumePrimeRun(userId, runId)
          : await cancelPrimeRun(userId, runId);
      setRuns((prev) => prev.map((r) => (r.id === run.id ? run : r)));
      await loadRunDetail(run.id);
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : `Unable to ${action} run.` });
    }
  };

  const selectedRun = runs.find((r) => r.id === selectedRunId) ?? runs[0] ?? null;

  return (
    <div style={{ padding: '24px 28px', display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h1 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: 'var(--text-primary)' }}>
              Workspaces &amp; NOXXIN PRIME DAG
            </h1>
            <Badge variant="info">12 Modes</Badge>
          </div>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
            Privacy-scoped project workspaces and bounded multi-agent DAG execution with pause/resume checkpoints.
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => void loadAll()}>
          ↻ Refresh
        </Button>
      </div>

      {error && (
        <ErrorBanner message={error.message} code={error.code} onDismiss={() => setError(null)} />
      )}

      {loading ? (
        <Card title="Loading NOXXIN PRIME">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <Skeleton height={16} width="70%" />
            <Skeleton height={14} width="95%" />
            <Skeleton height={14} width="85%" />
          </div>
        </Card>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(260px, 340px) 1fr', gap: 16, alignItems: 'start' }}>
          {/* Left column: Workspaces + Saved Runs */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <Card title="Workspaces">
              <form onSubmit={(e) => void handleCreateWorkspace(e)} style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
                <input
                  type="text"
                  aria-label="Workspace name"
                  value={wsName}
                  onChange={(e) => setWsName(e.target.value)}
                  placeholder="Workspace name"
                  style={{
                    padding: '7px 10px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-muted)',
                    background: 'var(--bg-base)',
                    color: 'var(--text-primary)',
                    fontSize: 12.5,
                  }}
                />
                <input
                  type="text"
                  aria-label="Workspace root path"
                  value={wsPath}
                  onChange={(e) => setWsPath(e.target.value)}
                  placeholder="Optional root path"
                  style={{
                    padding: '7px 10px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-muted)',
                    background: 'var(--bg-base)',
                    color: 'var(--text-primary)',
                    fontSize: 12.5,
                  }}
                />
                <div style={{ display: 'flex', gap: 8 }}>
                  <select
                    aria-label="Workspace privacy mode"
                    value={wsPrivacy}
                    onChange={(e) => setWsPrivacy(e.target.value as WorkspacePrivacyMode)}
                    style={{
                      flex: 1,
                      padding: '7px 8px',
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--border-muted)',
                      background: 'var(--bg-base)',
                      color: 'var(--text-primary)',
                      fontSize: 12,
                    }}
                  >
                    <option value="local_only">local_only</option>
                    <option value="hybrid">hybrid</option>
                    <option value="cloud_allowed">cloud_allowed</option>
                  </select>
                  <Button type="submit" size="sm" isLoading={creatingWs} isDisabled={!wsName.trim()}>
                    Create
                  </Button>
                </div>
              </form>

              {workspaces.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No custom workspaces yet. Runs work standalone too.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {workspaces.map((ws) => {
                    const selected = selectedWorkspaceId === ws.id;
                    return (
                      <div
                        key={ws.id}
                        style={{
                          padding: '8px 10px',
                          borderRadius: 'var(--radius-md)',
                          border: selected ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
                          background: selected ? 'var(--accent-muted)' : 'var(--bg-elevated)',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 8,
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedWorkspaceId(selected ? '' : ws.id)}
                          style={{
                            background: 'transparent',
                            border: 'none',
                            padding: 0,
                            textAlign: 'left',
                            color: 'var(--text-primary)',
                            cursor: 'pointer',
                            flex: 1,
                          }}
                        >
                          <div style={{ fontSize: 12.5, fontWeight: 600 }}>{ws.name}</div>
                          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{ws.privacyMode}</div>
                        </button>
                        <Button size="sm" variant="ghost" onClick={() => void handleDeleteWorkspace(ws.id)}>
                          ×
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>

            <Card title={`PRIME Runs (${runs.length})`}>
              {runs.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Launch your first PRIME workflow on the right.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {runs.map((r) => {
                    const active = selectedRun?.id === r.id;
                    return (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => void handleSelectRun(r.id)}
                        style={{
                          textAlign: 'left',
                          padding: '9px 10px',
                          borderRadius: 'var(--radius-md)',
                          border: active ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
                          background: active ? 'var(--accent-muted)' : 'var(--bg-elevated)',
                          cursor: 'pointer',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                          <Badge variant="muted" size="sm">{r.mode}</Badge>
                          <Badge variant={statusBadgeVariant(r.status)} size="sm">{r.status}</Badge>
                        </div>
                        <div style={{ fontSize: 12.5, color: 'var(--text-primary)', fontWeight: 500 }}>{r.goal}</div>
                      </button>
                    );
                  })}
                </div>
              )}
            </Card>
          </div>

          {/* Right column: Mode Launcher + DAG Node Graph & Checkpoints */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <Card title="Launch NOXXIN PRIME DAG Run">
              <form onSubmit={(e) => void handleStartRun(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(135px, 1fr))', gap: 6 }}>
                  {PRIME_MODE_META.map((m) => {
                    const active = mode === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setMode(m.id)}
                        aria-pressed={active}
                        style={{
                          textAlign: 'left',
                          padding: '7px 9px',
                          borderRadius: 'var(--radius-md)',
                          border: active ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
                          background: active ? 'var(--accent-muted)' : 'var(--bg-elevated)',
                          cursor: 'pointer',
                        }}
                      >
                        <div style={{ fontSize: 12, fontWeight: 700, color: active ? 'var(--accent)' : 'var(--text-primary)' }}>
                          {m.label}
                        </div>
                        <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{m.hint}</div>
                      </button>
                    );
                  })}
                </div>

                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                  <input
                    type="text"
                    aria-label="PRIME goal"
                    value={goal}
                    onChange={(e) => setGoal(e.target.value)}
                    placeholder="Describe the objective for the DAG orchestrator..."
                    style={{
                      flex: '1 1 280px',
                      padding: '9px 12px',
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--border-muted)',
                      background: 'var(--bg-base)',
                      color: 'var(--text-primary)',
                      fontSize: 13,
                    }}
                  />
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
                    <input
                      type="checkbox"
                      checked={autoExecute}
                      onChange={(e) => setAutoExecute(e.target.checked)}
                    />
                    Auto-execute nodes
                  </label>
                  <Button type="submit" isLoading={launching} isDisabled={!goal.trim()}>
                    Launch PRIME Run
                  </Button>
                </div>
              </form>
            </Card>

            <Card
              title={selectedRun ? `DAG Execution — ${selectedRun.mode.toUpperCase()}` : 'DAG Execution Inspector'}
              action={
                selectedRun ? (
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <Badge variant={statusBadgeVariant(selectedRun.status)}>{selectedRun.status}</Badge>
                    {(selectedRun.status === 'running' || selectedRun.status === 'queued') && (
                      <Button size="sm" variant="secondary" onClick={() => void handleControlRun('pause', selectedRun.id)}>
                        Pause
                      </Button>
                    )}
                    {(selectedRun.status === 'paused' || selectedRun.status === 'queued') && (
                      <Button size="sm" variant="primary" onClick={() => void handleControlRun('resume', selectedRun.id)}>
                        Resume
                      </Button>
                    )}
                    {selectedRun.status !== 'completed' && selectedRun.status !== 'cancelled' && (
                      <Button size="sm" variant="danger" onClick={() => void handleControlRun('cancel', selectedRun.id)}>
                        Cancel
                      </Button>
                    )}
                  </div>
                ) : undefined
              }
            >
              {!selectedRun ? (
                <EmptyState title="No run selected" message="Pick a PRIME mode and goal above to inspect its bounded DAG nodes and checkpoints." />
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div style={{ fontSize: 13, color: 'var(--text-primary)', fontWeight: 600 }}>
                    Goal: {selectedRun.goal}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {selectedRun.nodes.map((node) => (
                      <div
                        key={node.id}
                        style={{
                          padding: '10px 12px',
                          borderRadius: 'var(--radius-md)',
                          border: '1px solid var(--border-subtle)',
                          background: 'var(--bg-elevated)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <Badge variant="muted" size="sm">D{node.depth}</Badge>
                            <Badge variant="info" size="sm">{node.role}</Badge>
                            <strong style={{ fontSize: 13, color: 'var(--text-primary)' }}>{node.label}</strong>
                          </div>
                          <Badge variant={statusBadgeVariant(node.status)} size="sm">{node.status}</Badge>
                        </div>
                        {node.dependsOn.length > 0 && (
                          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                            Depends on: {node.dependsOn.join(', ')}
                          </div>
                        )}
                        {node.output && (
                          <div style={{ fontSize: 12, color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
                            {node.output}
                          </div>
                        )}
                        {node.error && (
                          <div style={{ fontSize: 12, color: 'var(--error)' }}>{node.error}</div>
                        )}
                      </div>
                    ))}
                  </div>

                  {checkpoints.length > 0 && (
                    <div>
                      <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 6 }}>
                        Checkpoints ({checkpoints.length})
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {checkpoints.map((cp) => (
                          <div
                            key={cp.id}
                            style={{
                              fontSize: 11.5,
                              color: 'var(--text-secondary)',
                              display: 'flex',
                              justifyContent: 'space-between',
                              padding: '4px 8px',
                              borderRadius: 'var(--radius-sm)',
                              background: 'var(--bg-base)',
                            }}
                          >
                            <span>Node {cp.nodeId} → {cp.status}</span>
                            <span style={{ color: 'var(--text-muted)' }}>{cp.createdAt}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}

export default WorkspacesPrimeView;
