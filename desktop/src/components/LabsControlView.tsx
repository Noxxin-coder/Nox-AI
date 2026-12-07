/**
 * LabsControlView.tsx — Phase M11 NOXXIN LABS, Eval Runner & Declarative Plugin SDK.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  deletePlugin,
  exportTrainingDataset,
  listLabsAudit,
  listLabsEvals,
  listLabsFeatures,
  listPlugins,
  promoteLabsFeature,
  registerLabsFeature,
  registerPlugin,
  rollbackLabsFeature,
  runLabsEval,
  setPluginEnabled,
  type ExportDatasetResult,
  type LabsAuditEntry,
  type LabsEvalRun,
  type LabsFeatureRecord,
  type PluginKind,
  type PluginRecord,
} from '../lib/studioLabsApi';
import { Badge, type BadgeVariant } from './ui/Badge';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { EmptyState } from './ui/EmptyState';
import { ErrorBanner } from './ui/ErrorBanner';
import { Skeleton } from './ui/Skeleton';
import type { ToastType } from './ui/ToastStack';

const DEFAULT_USER_ID = 'desktop-user';

export interface LabsControlViewProps {
  userId?: string;
  onNotify?: (toast: { type: ToastType; title: string; message?: string }) => void;
}

type LabsTab = 'labs' | 'audit' | 'plugins';

function statusVariant(status: string): BadgeVariant {
  switch (status) {
    case 'promoted':
    case 'success':
      return 'success';
    case 'benchmarking':
    case 'proposed':
      return 'info';
    case 'rolled_back':
      return 'warning';
    case 'denied':
    case 'error':
    case 'rejected':
      return 'error';
    default:
      return 'muted';
  }
}

export function LabsControlView({ userId = DEFAULT_USER_ID, onNotify }: LabsControlViewProps): React.ReactElement {
  const [tab, setTab] = useState<LabsTab>('labs');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);

  // Labs features & evals
  const [features, setFeatures] = useState<LabsFeatureRecord[]>([]);
  const [evalRuns, setEvalRuns] = useState<LabsEvalRun[]>([]);
  const [auditEntries, setAuditEntries] = useState<LabsAuditEntry[]>([]);

  const [featureName, setFeatureName] = useState('');
  const [featureSource, setFeatureSource] = useState('internal-proposal');
  const [featureCapability, setFeatureCapability] = useState('coding-software');
  const [featureLicense, setFeatureLicense] = useState('MIT');
  const [registeringFeature, setRegisteringFeature] = useState(false);

  const [evalFeatureId, setEvalFeatureId] = useState('');
  const [runningEval, setRunningEval] = useState(false);
  const [approver, setApprover] = useState('desktop-operator');

  // Plugins
  const [plugins, setPlugins] = useState<PluginRecord[]>([]);
  const [pluginName, setPluginName] = useState('');
  const [pluginVersion, setPluginVersion] = useState('1.0.0');
  const [pluginKind, setPluginKind] = useState<PluginKind>('skill_pack');
  const [pluginDesc, setPluginDesc] = useState('');
  const [pluginPerms, setPluginPerms] = useState<Array<0 | 1 | 2 | 3>>([0]);
  const [registeringPlugin, setRegisteringPlugin] = useState(false);

  // Model Factory (ChatML Dataset Export)
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [includeEvalCases, setIncludeEvalCases] = useState(true);
  const [exportingDataset, setExportingDataset] = useState(false);
  const [datasetResult, setDatasetResult] = useState<ExportDatasetResult | null>(null);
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
      const [featRes, plugRes] = await Promise.all([
        listLabsFeatures(),
        listPlugins(userId),
      ]);
      if (!isMountedRef.current) return;
      setFeatures(featRes.features);
      setPlugins(plugRes.plugins);

      try {
        const [evRes, audRes] = await Promise.all([
          listLabsEvals(20),
          listLabsAudit(50),
        ]);
        if (!isMountedRef.current) return;
        setEvalRuns(evRes.runs);
        setAuditEntries(audRes.entries);
      } catch {
        // Non-operator token in token mode gracefully hides operator-only audit/eval lists until configured
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      setError({ message: err instanceof Error ? err.message : 'Failed to load Labs & Plugins.' });
    } finally {
      if (isMountedRef.current) setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleRegisterFeature = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!featureName.trim() || registeringFeature) return;
    setRegisteringFeature(true);
    setError(null);
    try {
      const { feature } = await registerLabsFeature({
        name: featureName.trim(),
        source: featureSource.trim() || 'internal-proposal',
        capability: featureCapability.trim() || 'coding-software',
        commercialLicense: featureLicense.trim() || 'MIT',
      });
      setFeatures((prev) => [feature, ...prev]);
      setFeatureName('');
      onNotify?.({ type: 'success', title: 'Feature Proposed', message: feature.feature });
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Unable to register feature.', code: (err as { code?: string }).code });
    } finally {
      setRegisteringFeature(false);
    }
  };

  const handleRunEval = async () => {
    setRunningEval(true);
    setError(null);
    try {
      const run = await runLabsEval({
        dryRun: true,
        passThreshold: 0.5,
        ...(evalFeatureId ? { recordToFeatureId: evalFeatureId } : {}),
      });
      setEvalRuns((prev) => [run, ...prev]);
      if (evalFeatureId) {
        const { features: refreshed } = await listLabsFeatures();
        setFeatures(refreshed);
      }
      onNotify?.({ type: 'success', title: 'Skill Eval Complete', message: `${run.passedCount}/${run.totalCount} passed` });
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Eval run failed.', code: (err as { code?: string }).code });
    } finally {
      setRunningEval(false);
    }
  };

  const handlePromote = async (featureId: string) => {
    setError(null);
    try {
      const { feature } = await promoteLabsFeature(featureId, approver.trim() || 'operator', 'Verified benchmark pass');
      setFeatures((prev) => prev.map((f) => (f.id === feature.id ? feature : f)));
      onNotify?.({ type: 'success', title: 'Feature Promoted', message: feature.feature });
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Promotion blocked.', code: (err as { code?: string }).code });
    }
  };

  const handleRollback = async (featureId: string) => {
    setError(null);
    try {
      const { feature } = await rollbackLabsFeature(featureId, approver.trim() || 'operator', 'Manual safety rollback');
      setFeatures((prev) => prev.map((f) => (f.id === feature.id ? feature : f)));
      onNotify?.({ type: 'info', title: 'Feature Rolled Back', message: feature.feature });
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Rollback failed.', code: (err as { code?: string }).code });
    }
  };

  const handleExportDataset = async () => {
    if (!consentConfirmed || exportingDataset) return;
    setExportingDataset(true);
    setError(null);
    try {
      const result = await exportTrainingDataset(userId, {
        consentConfirmed: true,
        includeConversations: true,
        includeEvalCases,
      });
      setDatasetResult(result);
      onNotify?.({
        type: 'success',
        title: 'Training Dataset Exported',
        message: `${result.recordCount} ChatML records (${result.redactedCount} redacted).`,
      });
    } catch (err) {
      setError({
        message: err instanceof Error ? err.message : 'Dataset export failed.',
        code: (err as { code?: string }).code,
      });
    } finally {
      setExportingDataset(false);
    }
  };

  const handleDownloadJsonl = () => {
    if (!datasetResult) return;
    const blob = new Blob([datasetResult.jsonl], { type: 'application/x-ndjson;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'noxxin-training-chatml.jsonl';
    link.click();
    URL.revokeObjectURL(url);
  };

  const togglePermTier = (tier: 0 | 1 | 2 | 3) => {
    setPluginPerms((prev) => (prev.includes(tier) ? prev.filter((p) => p !== tier) : [...prev, tier].sort()));
  };

  const handleRegisterPlugin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pluginName.trim() || registeringPlugin) return;
    setRegisteringPlugin(true);
    setError(null);
    try {
      const { plugin } = await registerPlugin(userId, {
        name: pluginName.trim(),
        version: pluginVersion.trim(),
        kind: pluginKind,
        description: pluginDesc.trim(),
        declaredPermissions: pluginPerms.length > 0 ? pluginPerms : [0],
      });
      setPlugins((prev) => [plugin, ...prev.filter((p) => p.id !== plugin.id)]);
      setPluginName('');
      setPluginDesc('');
      onNotify?.({ type: 'success', title: 'Plugin Registered', message: `${plugin.name} v${plugin.version}` });
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Plugin registration failed.', code: (err as { code?: string }).code });
    } finally {
      setRegisteringPlugin(false);
    }
  };

  const handleTogglePlugin = async (plugin: PluginRecord) => {
    setError(null);
    try {
      const { plugin: updated } = await setPluginEnabled(userId, plugin.id, !plugin.enabled);
      setPlugins((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Plugin toggle failed.' });
    }
  };

  const handleDeletePlugin = async (pluginId: string) => {
    setError(null);
    try {
      await deletePlugin(userId, pluginId);
      setPlugins((prev) => prev.filter((p) => p.id !== pluginId));
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Plugin delete failed.' });
    }
  };

  return (
    <div style={{ padding: '24px 28px', display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: 'var(--text-primary)' }}>
            NOXXIN Labs, Operator Control &amp; Plugin SDK
          </h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
            Skill evolution gating, dry-run/live benchmarks, operator audit trail, and declarative manifests.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <Button size="sm" variant={tab === 'labs' ? 'primary' : 'secondary'} onClick={() => setTab('labs')}>
            Features &amp; Evals ({features.length})
          </Button>
          <Button size="sm" variant={tab === 'audit' ? 'primary' : 'secondary'} onClick={() => setTab('audit')}>
            Audit Trail ({auditEntries.length})
          </Button>
          <Button size="sm" variant={tab === 'plugins' ? 'primary' : 'secondary'} onClick={() => setTab('plugins')}>
            Plugins ({plugins.length})
          </Button>
        </div>
      </div>

      {error && <ErrorBanner message={error.message} code={error.code} onDismiss={() => setError(null)} />}

      {loading ? (
        <Card title="Loading Labs & Control">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <Skeleton height={16} width="70%" />
            <Skeleton height={14} width="90%" />
          </div>
        </Card>
      ) : tab === 'labs' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
            <Card title="Propose Labs Feature">
              <form onSubmit={(e) => void handleRegisterFeature(e)} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <input
                  type="text"
                  aria-label="Feature name"
                  value={featureName}
                  onChange={(e) => setFeatureName(e.target.value)}
                  placeholder="Feature name"
                  style={{
                    padding: '8px 10px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-muted)',
                    background: 'var(--bg-base)',
                    color: 'var(--text-primary)',
                    fontSize: 12.5,
                  }}
                />
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="text"
                    aria-label="Feature capability"
                    value={featureCapability}
                    onChange={(e) => setFeatureCapability(e.target.value)}
                    placeholder="Capability"
                    style={{
                      flex: 1,
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--border-muted)',
                      background: 'var(--bg-base)',
                      color: 'var(--text-primary)',
                      fontSize: 12.5,
                    }}
                  />
                  <input
                    type="text"
                    aria-label="Commercial license"
                    value={featureLicense}
                    onChange={(e) => setFeatureLicense(e.target.value)}
                    placeholder="License (MIT)"
                    style={{
                      width: 110,
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--border-muted)',
                      background: 'var(--bg-base)',
                      color: 'var(--text-primary)',
                      fontSize: 12.5,
                    }}
                  />
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="text"
                    aria-label="Feature source"
                    value={featureSource}
                    onChange={(e) => setFeatureSource(e.target.value)}
                    placeholder="Source"
                    style={{
                      flex: 1,
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--border-muted)',
                      background: 'var(--bg-base)',
                      color: 'var(--text-primary)',
                      fontSize: 12.5,
                    }}
                  />
                  <Button type="submit" isLoading={registeringFeature} isDisabled={!featureName.trim()}>
                    Propose Feature
                  </Button>
                </div>
              </form>
            </Card>

            <Card title="Skill Eval Runner & Approver">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', gap: 8 }}>
                  <select
                    aria-label="Link eval to feature"
                    value={evalFeatureId}
                    onChange={(e) => setEvalFeatureId(e.target.value)}
                    style={{
                      flex: 1,
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--border-muted)',
                      background: 'var(--bg-base)',
                      color: 'var(--text-primary)',
                      fontSize: 12.5,
                    }}
                  >
                    <option value="">Standalone eval run</option>
                    {features.map((f) => (
                      <option key={f.id} value={f.id}>Record to: {f.feature}</option>
                    ))}
                  </select>
                  <Button onClick={() => void handleRunEval()} isLoading={runningEval}>
                    Run Dry-Run Eval
                  </Button>
                </div>
                <input
                  type="text"
                  aria-label="Operator approver ID"
                  value={approver}
                  onChange={(e) => setApprover(e.target.value)}
                  placeholder="Approved by operator"
                  style={{
                    padding: '8px 10px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-muted)',
                    background: 'var(--bg-base)',
                    color: 'var(--text-primary)',
                    fontSize: 12.5,
                  }}
                />
                {evalRuns.length > 0 && (
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    Latest eval: {evalRuns[0].passedCount}/{evalRuns[0].totalCount} passed ({Math.round(evalRuns[0].passRate * 100)}%)
                  </div>
                )}
              </div>
            </Card>
          </div>

          <Card title="Model Factory — Train Your Own NOXXIN-Core">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                Export a user-scoped ChatML JSONL training file with deterministic PII &amp; secret scrubbing
                (API keys, Bearer tokens, private keys, emails replaced before output) for{' '}
                <code>training/train_noxxin_core.py</code>.
              </p>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--text-primary)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={consentConfirmed}
                  onChange={(e) => setConsentConfirmed(e.target.checked)}
                />
                <span>I explicitly consent to export my scrubbed conversations into local ChatML JSONL training data.</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={includeEvalCases}
                  onChange={(e) => setIncludeEvalCases(e.target.checked)}
                />
                <span>Include passing Labs skill evaluation examples</span>
              </label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => void handleExportDataset()}
                  isLoading={exportingDataset}
                  isDisabled={!consentConfirmed}
                >
                  Export ChatML JSONL
                </Button>
                {datasetResult && (
                  <>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={handleDownloadJsonl}
                      isDisabled={datasetResult.recordCount === 0 || !datasetResult.jsonl}
                    >
                      Download .jsonl
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => { void navigator.clipboard?.writeText(datasetResult.jsonl); }}
                      isDisabled={datasetResult.recordCount === 0 || !datasetResult.jsonl}
                    >
                      Copy JSONL
                    </Button>
                    <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      Exported {datasetResult.recordCount} records ({datasetResult.redactedCount} secrets/PII scrubbed)
                    </span>
                    {datasetResult.recordCount === 0 && (
                      <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        No eligible conversation or eval records matched yet — send a chat or run a skill eval first.
                      </span>
                    )}
                  </>
                )}
              </div>
            </div>
          </Card>

          <Card title={`Evolution Pipeline (${features.length})`}>
            {features.length === 0 ? (
              <EmptyState title="No features proposed" message="Propose a new capability above and run a skill benchmark to unlock promotion." />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {features.map((f) => (
                  <div
                    key={f.id}
                    style={{
                      padding: 12,
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--border-subtle)',
                      background: 'var(--bg-elevated)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 12,
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <strong style={{ fontSize: 13.5, color: 'var(--text-primary)' }}>{f.feature}</strong>
                        <Badge variant={statusVariant(f.status)} size="sm">{f.status}</Badge>
                        {f.commercialLicense && <Badge variant="muted" size="sm">{f.commercialLicense}</Badge>}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                        Capability: {f.capability} | Source: {f.source}
                        {f.benchmarkScore !== undefined ? ` | Score: ${f.benchmarkScore}` : ''}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      {f.status !== 'promoted' && (
                        <Button size="sm" variant="primary" onClick={() => void handlePromote(f.id)}>
                          Promote
                        </Button>
                      )}
                      {f.status === 'promoted' && (
                        <Button size="sm" variant="danger" onClick={() => void handleRollback(f.id)}>
                          Rollback
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      ) : tab === 'audit' ? (
        <Card title={`Security Audit Log (${auditEntries.length})`}>
          {auditEntries.length === 0 ? (
            <EmptyState title="No audit records" message="Audit log entries are recorded across actions or require operator credentials." />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {auditEntries.map((entry) => (
                <div
                  key={entry.id}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-subtle)',
                    background: 'var(--bg-elevated)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10,
                    fontSize: 12,
                  }}
                >
                  <div>
                    <Badge variant={statusVariant(entry.outcome)} size="sm">{entry.outcome}</Badge>{' '}
                    <strong style={{ color: 'var(--text-primary)' }}>{entry.action}</strong> → {entry.target}
                  </div>
                  <span style={{ color: 'var(--text-muted)' }}>{entry.actor}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <Card
            title="Register Declarative Plugin"
            subtitle="Validates semver, supported kinds, and Tier 0–3 declaredPermissions (no executable JS)."
          >
            <form onSubmit={(e) => void handleRegisterPlugin(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                <input
                  type="text"
                  aria-label="Plugin name"
                  value={pluginName}
                  onChange={(e) => setPluginName(e.target.value)}
                  placeholder="Plugin name (e.g. Arctic Theme Pack)"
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
                <input
                  type="text"
                  aria-label="Plugin version"
                  value={pluginVersion}
                  onChange={(e) => setPluginVersion(e.target.value)}
                  placeholder="1.0.0"
                  style={{
                    width: 100,
                    padding: '8px 10px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-muted)',
                    background: 'var(--bg-base)',
                    color: 'var(--text-primary)',
                    fontSize: 12.5,
                  }}
                />
                <select
                  aria-label="Plugin kind"
                  value={pluginKind}
                  onChange={(e) => setPluginKind(e.target.value as PluginKind)}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-muted)',
                    background: 'var(--bg-base)',
                    color: 'var(--text-primary)',
                    fontSize: 12.5,
                  }}
                >
                  <option value="skill_pack">skill_pack</option>
                  <option value="mcp_connector">mcp_connector</option>
                  <option value="theme_pack">theme_pack</option>
                  <option value="export_formatter">export_formatter</option>
                  <option value="workflow_template">workflow_template</option>
                </select>
                <Button type="submit" isLoading={registeringPlugin} isDisabled={!pluginName.trim()}>
                  Install Plugin
                </Button>
              </div>
              <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, color: 'var(--text-secondary)' }}>
                <span>Declared Permissions:</span>
                {([0, 1, 2, 3] as const).map((tier) => (
                  <label key={tier} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <input
                      type="checkbox"
                      checked={pluginPerms.includes(tier)}
                      onChange={() => togglePermTier(tier)}
                    />
                    Tier {tier}
                  </label>
                ))}
                <input
                  type="text"
                  aria-label="Plugin description"
                  value={pluginDesc}
                  onChange={(e) => setPluginDesc(e.target.value)}
                  placeholder="Optional description"
                  style={{
                    flex: '1 1 200px',
                    padding: '6px 10px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-muted)',
                    background: 'var(--bg-base)',
                    color: 'var(--text-primary)',
                    fontSize: 12,
                  }}
                />
              </div>
            </form>
          </Card>

          <Card title={`Installed Plugins (${plugins.length})`}>
            {plugins.length === 0 ? (
              <EmptyState title="No plugins installed" message="Install a declarative manifest above." />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {plugins.map((plg) => (
                  <div
                    key={plg.id}
                    style={{
                      padding: 12,
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--border-subtle)',
                      background: 'var(--bg-elevated)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <strong style={{ fontSize: 13.5, color: 'var(--text-primary)' }}>{plg.name}</strong>
                        <Badge variant="muted" size="sm">v{plg.version}</Badge>
                        <Badge variant="info" size="sm">{plg.kind}</Badge>
                        <Badge variant={plg.enabled ? 'success' : 'muted'} size="sm">
                          {plg.enabled ? 'Enabled' : 'Disabled'}
                        </Badge>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                        Permissions: {plg.declaredPermissions.map((t) => `T${t}`).join(', ')}
                        {plg.description ? ` — ${plg.description}` : ''}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <Button size="sm" variant="secondary" onClick={() => void handleTogglePlugin(plg)}>
                        {plg.enabled ? 'Disable' : 'Enable'}
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => void handleDeletePlugin(plg.id)}>
                        Uninstall
                      </Button>
                    </div>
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

export default LabsControlView;
