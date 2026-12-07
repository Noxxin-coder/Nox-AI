/**
 * ModelsHardwareView.tsx — Phase M4 Models, Hardware & FinOps experience.
 *
 * Three sections: Hardware & Compatibility, Local Runtimes (Ollama / llama.cpp),
 * and FinOps & Privacy Budget. Uses M2 primitives only. No direct DOM HTML
 * injection. Bearer tokens stay in memory via modelsApi.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Card } from './ui/Card';
import { Button } from './ui/Button';
import { Badge } from './ui/Badge';
import { EmptyState } from './ui/EmptyState';
import { ErrorBanner } from './ui/ErrorBanner';
import { Skeleton } from './ui/Skeleton';
import { useToasts } from './ui/ToastStack';
import type { ToastType } from './ui/ToastStack';
import {
  getHardwareProfile,
  getModelRecommendations,
  getLocalRuntimes,
  unloadModel,
  benchmarkModel,
  getFinOpsSummary,
  setFinOpsBudget,
  getSovereignStatus,
  getSovereignCatalog,
  downloadSovereignBinary,
  downloadSovereignModel,
  importSovereignModel,
  startSovereignModel,
  stopSovereignEngine,
  deleteSovereignModel,
  type HardwareProfile,
  type ModelRecommendation,
  type DetectRuntimesResult,
  type RuntimeStatus,
  type BenchmarkResult,
  type FinOpsSummary,
  type LocalRuntimeKind,
  type SovereignStatusResponse,
  type SovereignCatalogEntry,
} from '../lib/modelsApi';

const DEFAULT_USER_ID = 'desktop-user';

export interface ModelsHardwareViewProps {
  userId?: string;
  onOpenSetupWizard?: () => void;
  onNotify?: (toast: { type: ToastType; title: string; message?: string }) => void;
}

type LoadState = 'loading' | 'error' | 'empty' | 'success';

export function ModelsHardwareView({ userId = DEFAULT_USER_ID, onOpenSetupWizard, onNotify }: ModelsHardwareViewProps): React.ReactElement {
  const { addToast } = useToasts();
  const notify = useCallback(
    (type: ToastType, title: string, message?: string) => {
      addToast({ type, title, message, duration: 3000 });
      onNotify?.({ type, title, message });
    },
    [addToast, onNotify],
  );

  const [hardwareState, setHardwareState] = useState<LoadState>('loading');
  const [profile, setProfile] = useState<HardwareProfile | null>(null);
  const [recommendations, setRecommendations] = useState<ModelRecommendation[]>([]);
  const [contextLength, setContextLength] = useState<number>(8192);
  const [hardwareError, setHardwareError] = useState<string | null>(null);

  const [runtimeState, setRuntimeState] = useState<LoadState>('loading');
  const [runtimes, setRuntimes] = useState<DetectRuntimesResult | null>(null);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [busyModel, setBusyModel] = useState<string | null>(null);
  const [benchmarks, setBenchmarks] = useState<Record<string, BenchmarkResult>>({});

  const [finopsState, setFinopsState] = useState<LoadState>('loading');
  const [finops, setFinops] = useState<FinOpsSummary | null>(null);
  const [finopsError, setFinopsError] = useState<string | null>(null);
  const [dailyCap, setDailyCap] = useState<string>('');
  const [monthlyCap, setMonthlyCap] = useState<string>('');
  const [savingBudget, setSavingBudget] = useState(false);

  const [sovereignStatus, setSovereignStatus] = useState<SovereignStatusResponse | null>(null);
  const [sovereignCatalog, setSovereignCatalog] = useState<SovereignCatalogEntry[]>([]);
  const [sovereignRecId, setSovereignRecId] = useState<string | null>(null);
  const [sovereignBusy, setSovereignBusy] = useState<string | null>(null);
  const [importPath, setImportPath] = useState('');
  const [importName, setImportName] = useState('');
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadSovereign = useCallback(async () => {
    try {
      const [statusRes, catalogRes] = await Promise.all([
        getSovereignStatus(userId),
        getSovereignCatalog(userId),
      ]);
      if (!isMountedRef.current) return;
      setSovereignStatus(statusRes);
      setSovereignCatalog(catalogRes.models);
      setSovereignRecId(catalogRes.recommendationId);
    } catch {
      // Optional during offline unit tests that omit sovereign mocks
    }
  }, [userId]);

  const loadHardware = useCallback(async (forceRefresh = false) => {
    setHardwareState('loading');
    setHardwareError(null);
    try {
      const [hw, rec] = await Promise.all([
        getHardwareProfile(userId, forceRefresh),
        getModelRecommendations(userId, contextLength),
      ]);
      if (!isMountedRef.current) return;
      setProfile(hw.profile);
      setRecommendations(rec.recommendations);
      setHardwareState('success');
    } catch (err) {
      if (!isMountedRef.current) return;
      setHardwareError(err instanceof Error ? err.message : 'Failed to load hardware profile.');
      setHardwareState('error');
    }
  }, [userId, contextLength]);

  const loadRuntimes = useCallback(async () => {
    setRuntimeState('loading');
    setRuntimeError(null);
    try {
      const result = await getLocalRuntimes(userId);
      if (!isMountedRef.current) return;
      setRuntimes(result);
      const hasModels = result.ollama.models.length > 0 || result.llamaCpp.models.length > 0;
      setRuntimeState(hasModels || result.ollama.available || result.llamaCpp.available ? 'success' : 'empty');
    } catch (err) {
      if (!isMountedRef.current) return;
      setRuntimeError(err instanceof Error ? err.message : 'Failed to load local runtimes.');
      setRuntimeState('error');
    }
  }, [userId]);

  const loadFinops = useCallback(async () => {
    setFinopsState('loading');
    setFinopsError(null);
    try {
      const summary = await getFinOpsSummary(userId);
      if (!isMountedRef.current) return;
      setFinops(summary);
      setDailyCap(String(summary.budget.dailyUsdLimit));
      setMonthlyCap(String(summary.budget.monthlyUsdLimit));
      setFinopsState('success');
    } catch (err) {
      if (!isMountedRef.current) return;
      setFinopsError(err instanceof Error ? err.message : 'Failed to load FinOps summary.');
      setFinopsState('error');
    }
  }, [userId]);

  useEffect(() => {
    void loadHardware();
    void loadRuntimes();
    void loadFinops();
    void loadSovereign();
  }, [loadHardware, loadRuntimes, loadFinops, loadSovereign]);

  const handleInstallBinary = useCallback(async () => {
    setSovereignBusy('binary');
    try {
      await downloadSovereignBinary(userId, 'llama-server');
      notify('success', 'Native Engine Installed', 'llama-server binary is ready.');
      await loadSovereign();
    } catch (err) {
      notify('error', 'Binary Install Failed', err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setSovereignBusy(null);
    }
  }, [userId, notify, loadSovereign]);

  const handleDownloadCatalogModel = useCallback(async (catalogId: string) => {
    setSovereignBusy(`dl:${catalogId}`);
    try {
      const { model } = await downloadSovereignModel(userId, catalogId);
      notify('success', 'Model Downloaded', `${model.name} is ready to run locally.`);
      await loadSovereign();
    } catch (err) {
      notify('error', 'Model Download Failed', err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setSovereignBusy(null);
    }
  }, [userId, notify, loadSovereign]);

  const handleImportModel = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importPath.trim()) return;
    setSovereignBusy('import');
    try {
      const { model } = await importSovereignModel(userId, importPath.trim(), importName.trim() || undefined);
      setImportPath('');
      setImportName('');
      notify('success', 'GGUF Imported', `${model.name} registered in Sovereign Hub.`);
      await loadSovereign();
    } catch (err) {
      notify('error', 'Import Failed', err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setSovereignBusy(null);
    }
  }, [userId, importPath, importName, notify, loadSovereign]);

  const handleStartSovereign = useCallback(async (modelId: string) => {
    setSovereignBusy(`start:${modelId}`);
    try {
      await startSovereignModel(userId, modelId);
      notify('success', 'Sovereign Engine Started', `${modelId} is active on loopback.`);
      await loadSovereign();
    } catch (err) {
      notify('error', 'Engine Start Failed', err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setSovereignBusy(null);
    }
  }, [userId, notify, loadSovereign]);

  const handleStopSovereign = useCallback(async () => {
    setSovereignBusy('stop');
    try {
      await stopSovereignEngine(userId);
      notify('success', 'Sovereign Engine Stopped', 'Local inference worker shut down.');
      await loadSovereign();
    } catch (err) {
      notify('error', 'Engine Stop Failed', err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setSovereignBusy(null);
    }
  }, [userId, notify, loadSovereign]);

  const handleDeleteSovereignModel = useCallback(async (modelId: string) => {
    setSovereignBusy(`del:${modelId}`);
    try {
      await deleteSovereignModel(userId, modelId);
      notify('success', 'Model Removed', `Deleted ${modelId}.`);
      await loadSovereign();
    } catch (err) {
      notify('error', 'Delete Failed', err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setSovereignBusy(null);
    }
  }, [userId, notify, loadSovereign]);

  const handleUnload = useCallback(
    async (runtime: LocalRuntimeKind, model: string) => {
      setBusyModel(`${runtime}:${model}`);
      try {
        const res = await unloadModel(userId, runtime, model);
        notify(res.ok ? 'success' : 'error', res.ok ? 'VRAM Unloaded' : 'Unload Failed', res.message);
        await loadRuntimes();
      } catch (err) {
        notify('error', 'Unload Failed', err instanceof Error ? err.message : 'Unknown error');
      } finally {
        setBusyModel(null);
      }
    },
    [userId, notify, loadRuntimes],
  );

  const handleBenchmark = useCallback(
    async (runtime: LocalRuntimeKind, model: string) => {
      setBusyModel(`${runtime}:${model}`);
      try {
        const { benchmark } = await benchmarkModel(userId, runtime, model);
        setBenchmarks((prev) => ({ ...prev, [`${runtime}:${model}`]: benchmark }));
        notify('success', 'Benchmark Complete', `${benchmark.tokensPerSec} tok/s · TTFT ${benchmark.ttftMs} ms`);
      } catch (err) {
        notify('error', 'Benchmark Failed', err instanceof Error ? err.message : 'Unknown error');
      } finally {
        setBusyModel(null);
      }
    },
    [userId, notify],
  );

  const handleSaveBudget = useCallback(async () => {
    setSavingBudget(true);
    try {
      await setFinOpsBudget(userId, Number(dailyCap) || 0, Number(monthlyCap) || 0);
      notify('success', 'Budget Updated', 'Daily and monthly USD caps saved.');
      await loadFinops();
    } catch (err) {
      notify('error', 'Budget Update Failed', err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setSavingBudget(false);
    }
  }, [userId, dailyCap, monthlyCap, notify, loadFinops]);

  return (
    <div style={{ maxWidth: 1100, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
      <header style={{ marginBottom: 4 }}>
        <h1 style={{ fontSize: 22, fontWeight: 700, margin: '0 0 4px', letterSpacing: '-0.02em', color: 'var(--text-primary)' }}>
          Models, Hardware &amp; FinOps
        </h1>
        <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 13 }}>
          Hardware-aware local model recommendations, runtime lifecycle, and privacy/cost budgets.
        </p>
      </header>

      {/* Section 1: Hardware & Compatibility */}
      <Card
        title="Hardware & Compatibility"
        subtitle="Detected local hardware and model fit across your GPUs."
        action={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text-muted)' }}>
              Context
              <select
                aria-label="Context length"
                value={contextLength}
                onChange={(e) => setContextLength(Number(e.target.value))}
                style={{
                  padding: '4px 8px',
                  border: '1px solid var(--border-muted)',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--bg-panel)',
                  color: 'var(--text-primary)',
                  fontSize: 11,
                }}
              >
                <option value={4096}>4096</option>
                <option value={8192}>8192</option>
                <option value={32768}>32768</option>
              </select>
            </label>
            <Button variant="ghost" size="sm" onClick={() => void loadHardware(true)}>Refresh</Button>
          </div>
        }
      >
        {hardwareState === 'loading' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <Skeleton style={{ height: 14, width: '40%' }} />
            <Skeleton style={{ height: 14, width: '70%' }} />
            <Skeleton style={{ height: 14, width: '55%' }} />
          </div>
        )}
        {hardwareState === 'error' && <ErrorBanner message={hardwareError ?? 'Failed to load hardware.'} onDismiss={() => setHardwareError(null)} />}
        {hardwareState === 'success' && profile && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 10 }}>
              <Stat label="CPU" value={profile.cpuModel} />
              <Stat label="Cores" value={String(profile.cpuCores)} />
              <Stat label="RAM" value={`${profile.totalRamMb} MB`} />
              <Stat label="Free Disk" value={`${profile.freeDiskMb} MB`} />
              <Stat label="Backend" value={profile.accelerationBackend.toUpperCase()} />
              <Stat label="GPUs" value={profile.gpus.length > 0 ? profile.gpus.map((g) => `${g.name} (${g.freeVramMb}/${g.totalVramMb} MB)`).join(', ') : 'None (CPU)'} />
            </div>
            {recommendations.length === 0 ? (
              <EmptyState title="No recommendations" message="No models could be classified for this hardware." />
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                  <thead>
                    <tr style={{ textAlign: 'left', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', fontSize: 10 }}>
                      <th style={{ padding: '6px 8px' }}>Model</th>
                      <th style={{ padding: '6px 8px' }}>Fit</th>
                      <th style={{ padding: '6px 8px' }}>Quant</th>
                      <th style={{ padding: '6px 8px' }}>Est. VRAM</th>
                      <th style={{ padding: '6px 8px' }}>Runtime</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recommendations.map((r) => (
                      <tr key={r.modelId} style={{ borderTop: '1px solid var(--border-subtle)' }}>
                        <td style={{ padding: '6px 8px', color: 'var(--text-primary)', fontWeight: 600 }}>{r.name}</td>
                        <td style={{ padding: '6px 8px' }}><FitBadge fit={r.fit} /></td>
                        <td style={{ padding: '6px 8px', color: 'var(--text-secondary)' }}>{r.recommendedQuantization}</td>
                        <td style={{ padding: '6px 8px', color: 'var(--text-secondary)' }}>{r.estimatedVramMb} MB</td>
                        <td style={{ padding: '6px 8px', color: 'var(--text-muted)' }}>{r.suggestedRuntime}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Section 2: Sovereign Native Engine & Self-Hosted Cloud */}
      <Card
        title="Sovereign Engine & Self-Hosted Cloud"
        subtitle="Built-in NOXXIN-Native runtime (llama.cpp loopback) and optional self-hosted GPU cluster (noxxin-cloud)."
        action={
          <div style={{ display: 'flex', gap: 8 }}>
            {onOpenSetupWizard && (
              <Button variant="primary" size="sm" onClick={onOpenSetupWizard}>
                1-Click Setup Wizard
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => void loadSovereign()}>Refresh</Button>
          </div>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 }}>
            <div style={{ padding: '10px 12px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)', background: 'var(--bg-elevated)', display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>noxxin-native (Local)</strong>
                <Badge variant={sovereignStatus?.engine.running ? 'success' : 'muted'} size="sm">
                  {sovereignStatus?.engine.running ? 'Running' : 'Standby'}
                </Badge>
              </div>
              <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                Model: {sovereignStatus?.engine.modelId ?? sovereignStatus?.engine.lastActiveModelId ?? 'None'}
              </span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {!sovereignStatus?.engine.binaryAvailable && (
                  <Button size="sm" variant="secondary" isLoading={sovereignBusy === 'binary'} onClick={() => void handleInstallBinary()}>
                    Install llama-server
                  </Button>
                )}
                {sovereignStatus?.engine.running && (
                  <Button size="sm" variant="ghost" isLoading={sovereignBusy === 'stop'} onClick={() => void handleStopSovereign()}>
                    Stop Engine
                  </Button>
                )}
              </div>
            </div>

            <div style={{ padding: '10px 12px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)', background: 'var(--bg-elevated)', display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>noxxin-embeddings</strong>
                <Badge variant={sovereignStatus?.embeddings.configured ? 'success' : 'muted'} size="sm">
                  {sovereignStatus?.embeddings.configured ? 'Active' : 'Standby'}
                </Badge>
              </div>
              <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                Local vector retrieval ({sovereignStatus?.embeddings.model ?? 'noxxin-embed-nomic'})
              </span>
            </div>

            <div style={{ padding: '10px 12px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)', background: 'var(--bg-elevated)', display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>noxxin-cloud (Self-Hosted GPU)</strong>
                <Badge variant={sovereignStatus?.cloud.configured ? 'info' : 'muted'} size="sm">
                  {sovereignStatus?.cloud.configured ? 'Configured' : 'Not Configured'}
                </Badge>
              </div>
              <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                {sovereignStatus?.cloud.configured
                  ? `Host: ${sovereignStatus.cloud.endpointHost} · Model: ${sovereignStatus.cloud.model}`
                  : 'Set NOX_SOVEREIGN_CLOUD_URL to connect your own vLLM/SGLang GPU server (blocked in Local Only mode).'}
              </span>
            </div>
          </div>

          {sovereignStatus && sovereignStatus.installedModels.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <strong style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                Installed GGUF Models ({sovereignStatus.installedModels.length})
              </strong>
              {sovereignStatus.installedModels.map((m) => {
                const isRunning = sovereignStatus.engine.running && sovereignStatus.engine.modelId === m.id;
                return (
                  <div key={m.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)', background: 'var(--bg-base)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <strong style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>{m.name}</strong>
                      <Badge variant="muted" size="sm">{m.license}</Badge>
                      {isRunning && <Badge variant="success" size="sm">Active</Badge>}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      {isRunning ? (
                        <Button size="sm" variant="secondary" isLoading={sovereignBusy === 'stop'} onClick={() => void handleStopSovereign()}>Stop</Button>
                      ) : (
                        <Button size="sm" variant="primary" isLoading={sovereignBusy === `start:${m.id}`} onClick={() => void handleStartSovereign(m.id)}>Start</Button>
                      )}
                      <Button size="sm" variant="ghost" isLoading={sovereignBusy === `del:${m.id}`} onClick={() => void handleDeleteSovereignModel(m.id)}>Delete</Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {sovereignCatalog.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {sovereignCatalog.slice(0, 3).map((entry) => (
                <Button
                  key={entry.id}
                  size="sm"
                  variant={entry.id === sovereignRecId ? 'secondary' : 'ghost'}
                  isLoading={sovereignBusy === `dl:${entry.id}`}
                  onClick={() => void handleDownloadCatalogModel(entry.id)}
                >
                  Download {entry.name} ({entry.license})
                </Button>
              ))}
            </div>
          )}

          <form onSubmit={(e) => void handleImportModel(e)} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <input
              type="text"
              aria-label="Import local .gguf path"
              value={importPath}
              onChange={(e) => setImportPath(e.target.value)}
              placeholder="Import local .gguf path (e.g. C:\models\noxxin-core-v1.gguf)"
              style={{ flex: '1 1 280px', padding: '7px 10px', border: '1px solid var(--border-muted)', borderRadius: 'var(--radius-md)', background: 'var(--bg-panel)', color: 'var(--text-primary)', fontSize: 12 }}
            />
            <input
              type="text"
              aria-label="Custom GGUF name"
              value={importName}
              onChange={(e) => setImportName(e.target.value)}
              placeholder="Display name (optional)"
              style={{ width: 170, padding: '7px 10px', border: '1px solid var(--border-muted)', borderRadius: 'var(--radius-md)', background: 'var(--bg-panel)', color: 'var(--text-primary)', fontSize: 12 }}
            />
            <Button type="submit" size="sm" variant="secondary" isLoading={sovereignBusy === 'import'} isDisabled={!importPath.trim()}>
              Import Local .gguf
            </Button>
          </form>
        </div>
      </Card>

      {/* Section 3: Local Runtimes */}
      <Card
        title="Local Runtimes"
        subtitle="Ollama and llama.cpp availability, loaded models, and VRAM controls."
        action={<Button variant="ghost" size="sm" onClick={() => void loadRuntimes()}>Refresh</Button>}
      >
        {runtimeState === 'loading' && <Skeleton style={{ height: 60, width: '100%' }} />}
        {runtimeState === 'error' && <ErrorBanner message={runtimeError ?? 'Failed to load runtimes.'} onDismiss={() => setRuntimeError(null)} />}
        {runtimeState === 'empty' && <EmptyState title="No local runtimes" message="Start Ollama or llama-server to manage local models." />}
        {runtimeState === 'success' && runtimes && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <RuntimeRow runtime={runtimes.ollama} busyModel={busyModel} benchmarks={benchmarks} onUnload={handleUnload} onBenchmark={handleBenchmark} />
            <RuntimeRow runtime={runtimes.llamaCpp} busyModel={busyModel} benchmarks={benchmarks} onUnload={handleUnload} onBenchmark={handleBenchmark} />
          </div>
        )}
      </Card>

      {/* Section 3: FinOps & Privacy Budget */}
      <Card title="FinOps & Privacy Budget" subtitle="Today/month spend, token totals, and configurable USD caps.">
        {finopsState === 'loading' && <Skeleton style={{ height: 60, width: '100%' }} />}
        {finopsState === 'error' && <ErrorBanner message={finopsError ?? 'Failed to load FinOps.'} onDismiss={() => setFinopsError(null)} />}
        {finopsState === 'success' && finops && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 10 }}>
              <Stat label="Today Spend" value={`$${finops.todayUsd.toFixed(4)}`} />
              <Stat label="Month Spend" value={`$${finops.monthUsd.toFixed(4)}`} />
              <Stat label="Today Tokens" value={`${finops.todayTokensIn + finops.todayTokensOut}`} />
              <Stat label="Avg Latency" value={`${finops.avgLatencyMs} ms`} />
            </div>
            {finops.byProvider.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <h4 style={{ margin: 0, fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>By Provider</h4>
                {finops.byProvider.map((p) => (
                  <div key={p.providerId} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--text-secondary)' }}>
                    <span>{p.providerId}</span>
                    <span>${p.costUsd.toFixed(4)} · {p.requests} req</span>
                  </div>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: 'var(--text-muted)' }}>
                Daily USD Cap
                <input
                  type="number"
                  value={dailyCap}
                  onChange={(e) => setDailyCap(e.target.value)}
                  min={0}
                  step="0.01"
                  style={{ padding: '6px 10px', border: '1px solid var(--border-muted)', borderRadius: 'var(--radius-md)', background: 'var(--bg-panel)', color: 'var(--text-primary)', fontSize: 12, width: 140 }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: 'var(--text-muted)' }}>
                Monthly USD Cap
                <input
                  type="number"
                  value={monthlyCap}
                  onChange={(e) => setMonthlyCap(e.target.value)}
                  min={0}
                  step="0.01"
                  style={{ padding: '6px 10px', border: '1px solid var(--border-muted)', borderRadius: 'var(--radius-md)', background: 'var(--bg-panel)', color: 'var(--text-primary)', fontSize: 12, width: 140 }}
                />
              </label>
              <Button variant="primary" size="sm" onClick={() => void handleSaveBudget()} isLoading={savingBudget}>Save Caps</Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }): React.ReactElement {
  return (
    <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)', padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>{label}</span>
      <span style={{ fontSize: 13, color: 'var(--text-primary)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={value}>{value}</span>
    </div>
  );
}

function FitBadge({ fit }: { fit: ModelRecommendation['fit'] }): React.ReactElement {
  const map: Record<ModelRecommendation['fit'], { variant: 'success' | 'warning' | 'info' | 'error'; label: string }> = {
    optimal_gpu: { variant: 'success', label: 'Optimal GPU' },
    partial_offload: { variant: 'info', label: 'Partial Offload' },
    cpu_only: { variant: 'warning', label: 'CPU Only' },
    incompatible: { variant: 'error', label: 'Incompatible' },
  };
  const cfg = map[fit];
  return <Badge variant={cfg.variant} size="sm">{cfg.label}</Badge>;
}

interface RuntimeRowProps {
  runtime: RuntimeStatus;
  busyModel: string | null;
  benchmarks: Record<string, BenchmarkResult>;
  onUnload: (runtime: LocalRuntimeKind, model: string) => void;
  onBenchmark: (runtime: LocalRuntimeKind, model: string) => void;
}

function RuntimeRow({ runtime, busyModel, benchmarks, onUnload, onBenchmark }: RuntimeRowProps): React.ReactElement {
  const kind: LocalRuntimeKind = runtime.kind;
  return (
    <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)', padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="status-dot" style={{ width: 8, height: 8, borderRadius: '50%', background: runtime.available ? 'var(--success)' : 'var(--text-muted)' }} aria-hidden="true" />
          <span style={{ fontWeight: 600, fontSize: 13, color: 'var(--text-primary)' }}>{kind === 'ollama' ? 'Ollama' : 'llama.cpp'}</span>
          <Badge variant={runtime.available ? 'success' : 'muted'} size="sm">{runtime.available ? 'Online' : 'Offline'}</Badge>
        </div>
        <span style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>{runtime.baseUrl}</span>
      </div>
      {runtime.models.length === 0 ? (
        <p style={{ margin: 0, fontSize: 12, color: 'var(--text-muted)', fontStyle: 'italic' }}>
          {runtime.available ? 'No installed models.' : (runtime.error ?? 'Runtime unreachable.')}
        </p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {runtime.models.map((m) => {
            const key = `${kind}:${m.name}`;
            const bench = benchmarks[key];
            return (
              <div key={m.name} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)', fontWeight: 500 }}>{m.name}</span>
                  {m.loaded && <Badge variant="info" size="sm">Loaded</Badge>}
                  {m.vramMb != null && <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>{m.vramMb} MB VRAM</span>}
                  {bench && <span style={{ fontSize: 10, color: 'var(--success)', fontFamily: 'var(--font-mono)' }}>{bench.tokensPerSec} tok/s · TTFT {bench.ttftMs} ms</span>}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <Button variant="ghost" size="sm" onClick={() => onBenchmark(kind, m.name)} isDisabled={busyModel === key}>Benchmark</Button>
                  <Button variant="secondary" size="sm" onClick={() => onUnload(kind, m.name)} isDisabled={busyModel === key}>Unload VRAM</Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default ModelsHardwareView;