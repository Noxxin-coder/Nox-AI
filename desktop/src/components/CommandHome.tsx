import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { AppInfo, DesktopSettings, SidecarCredentials, SidecarStatus, SystemSnapshot } from '../lib/tauriBridge';
import { getAppInfo, getSidecarCredentials, getSidecarStatus, getSystemSnapshot, restartSidecar } from '../lib/tauriBridge';
import { ModelsHardwareView } from './ModelsHardwareView';
import { ChatWorkspaceView } from './ChatWorkspaceView';

export type CommandView = 'overview' | 'chat' | 'models';

interface CommandHomeProps {
  settings: DesktopSettings;
  view?: CommandView;
  onViewChange?: (view: CommandView) => void;
  onOpenSetupWizard?: () => void;
  refreshKey?: number;
}

interface ProvidersResponse {
  providers: Array<{ id: string; configured: boolean; model?: string; capabilities: string[]; circuitState: string }>;
}

interface ReadyzResponse {
  ready: boolean;
  skillsLoaded: number;
  modulesReady: number;
}

export default function CommandHome({ settings, view = 'overview', onViewChange, onOpenSetupWizard, refreshKey = 0 }: CommandHomeProps): React.ReactElement {
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [snap, setSnap] = useState<SystemSnapshot | null>(null);
  const [sidecar, setSidecar] = useState<SidecarStatus | null>(null);
  const [creds, setCreds] = useState<SidecarCredentials | null>(null);
  const [providers, setProviders] = useState<ProvidersResponse | null>(null);
  const [readyz, setReadyz] = useState<ReadyzResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isMounted = useRef(true);

  useEffect(() => {
    isMounted.current = true;
    return () => { isMounted.current = false; };
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [infoR, snapR, sidecarR] = await Promise.all([
        getAppInfo(),
        getSystemSnapshot(),
        getSidecarStatus(),
      ]);
      if (!isMounted.current) return;
      if (infoR.ok) setAppInfo(infoR.data);
      if (snapR.ok) setSnap(snapR.data);
      if (sidecarR.ok) {
        setSidecar(sidecarR.data);
        if (sidecarR.data.state !== 'healthy' && sidecarR.data.lastError) {
          setError(sidecarR.data.lastError);
        }
      }

      // Fetch sidecar HTTP data only when healthy
      if (sidecarR.ok && sidecarR.data.state === 'healthy') {
        const credsR = await getSidecarCredentials();
        if (!isMounted.current) return;
        if (credsR.ok) {
          setCreds(credsR.data);
          const headers = { Authorization: `Bearer ${credsR.data.sessionToken}` };
          const [readyzRes, providersRes] = await Promise.all([
            fetch(`${credsR.data.baseUrl}/readyz`, { headers }).catch(() => null),
            fetch(`${credsR.data.baseUrl}/api/v1/platform/providers`, { headers }).catch(() => null),
          ]);
          if (!isMounted.current) return;
          if (readyzRes?.ok) setReadyz(await readyzRes.json() as ReadyzResponse);
          if (providersRes?.ok) setProviders(await providersRes.json() as ProvidersResponse);
        }
      }
    } catch (e) {
      if (isMounted.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (isMounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh, refreshKey]);

  useEffect(() => {
    if (sidecar?.state !== 'starting') return;
    const t = setTimeout(() => { void refresh(); }, 700);
    return () => clearTimeout(t);
  }, [sidecar?.state, refresh]);

  const handleRestart = useCallback(async () => {
    setRestarting(true);
    await restartSidecar();
    await refresh();
    if (isMounted.current) setRestarting(false);
  }, [refresh]);

  return (
    <div style={{ maxWidth: 900, margin: '0 auto' }}>
      {/* Page header */}
      <header style={{ marginBottom: 28 }}>
        <h1 style={{ fontSize: 22, fontWeight: 700, margin: '0 0 4px', letterSpacing: '-0.02em', color: 'var(--text-primary)' }}>
          Command
        </h1>
        <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 13 }}>
          Live diagnostics dashboard — real-time Rust IPC + Sidecar health
        </p>
      </header>

      {/* View tabs */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 20, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 8 }}>
          <TabButton active={view === 'overview'} onClick={() => onViewChange?.('overview')}>System Overview</TabButton>
          <TabButton active={view === 'chat'} onClick={() => onViewChange?.('chat')}>Chat &amp; Canvas</TabButton>
          <TabButton active={view === 'models'} onClick={() => onViewChange?.('models')}>Models &amp; Hardware</TabButton>
        </div>
        {onOpenSetupWizard && (
          <button type="button" onClick={onOpenSetupWizard} style={actionButtonStyle(false)}>
            1-Click Sovereign Setup Wizard
          </button>
        )}
      </div>

      {view === 'models' ? (
        <ModelsHardwareView onOpenSetupWizard={onOpenSetupWizard} />
      ) : view === 'chat' ? (
        <ChatWorkspaceView defaultOperatingMode={settings.operatingMode} refreshKey={refreshKey} />
      ) : (
      <>

      {/* Error banner */}
      {error && (
        <div role="alert" style={{ marginBottom: 16, padding: '10px 14px', borderRadius: 'var(--radius-md)', border: '1px solid var(--error-border)', background: 'var(--error-bg)', color: 'var(--error)', fontSize: 13 }}>
          {error}
        </div>
      )}

      {/* Grid */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 16 }}>

        {/* App Info card */}
        <Card title="App Info" loading={loading && !appInfo}>
          {appInfo ? (
            <InfoList items={[
              ['App Version',    `v${appInfo.appVersion}`],
              ['OS',             `${appInfo.osType} ${appInfo.osVersion}`],
              ['Architecture',   appInfo.arch],
              ['App Data',       appInfo.appDataDir],
              ['Logs',           appInfo.logDir],
            ]} />
          ) : !loading ? <EmptyState message="IPC unavailable" /> : null}
        </Card>

        {/* Sidecar Status card */}
        <Card
          title="Sidecar Health"
          loading={loading && !sidecar}
          action={
            <button
              onClick={handleRestart}
              disabled={restarting}
              aria-label="Restart sidecar"
              style={actionButtonStyle(restarting)}
            >
              {restarting ? 'Restarting…' : 'Restart'}
            </button>
          }
        >
          {sidecar ? (
            <InfoList items={[
              ['State',         <StateChip state={sidecar.state} />],
              ['Port',          sidecar.port ? String(sidecar.port) : '—'],
              ['PID',           sidecar.pid ? String(sidecar.pid) : '—'],
              ['Restarts',      String(sidecar.restartCount)],
              ['Skills loaded', sidecar.skillsLoaded != null ? String(sidecar.skillsLoaded) : '—'],
              ['Modules ready', sidecar.modulesReady != null ? String(sidecar.modulesReady) : '—'],
            ]} />
          ) : !loading ? <EmptyState message="Sidecar not running" /> : null}
        </Card>

        {/* Readyz / platform card */}
        <Card title="Platform Readiness" loading={loading && !readyz}>
          {readyz ? (
            <InfoList items={[
              ['Ready',          <StateChip state={readyz.ready ? 'healthy' : 'degraded'} />],
              ['Skills loaded',  `${readyz.skillsLoaded} / 10`],
              ['Modules ready',  String(readyz.modulesReady)],
            ]} />
          ) : sidecar?.state !== 'healthy' && !loading ? (
            <EmptyState message="Waiting for sidecar" />
          ) : !loading ? (
            <EmptyState message="Readyz unavailable" />
          ) : null}
        </Card>

        {/* System snapshot */}
        <Card title="System Snapshot" loading={loading && !snap}>
          {snap ? (
            <InfoList items={[
              ['CPU Cores',    String(snap.cpuCores)],
              ['CPU Usage',   `${Math.round(snap.cpuUsagePercent)}%`],
              ['Total RAM',   `${snap.totalRamMib} MiB`],
              ['Used RAM',    `${snap.usedRamMib} MiB`],
              ['OS',          snap.osName],
              ['Host',        snap.hostName],
            ]} />
          ) : !loading ? <EmptyState message="sysinfo unavailable" /> : null}
        </Card>

        {/* Providers */}
        <Card title="AI Providers" loading={loading && !providers} wide>
          {providers ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {providers.providers.map((p) => (
                <div key={p.id} style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  padding: '8px 10px', borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--border-subtle)', background: 'var(--bg-elevated)',
                  gap: 10,
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className="status-dot" style={{ background: p.configured ? 'var(--success)' : 'var(--text-muted)' }} aria-hidden="true" />
                    <span style={{ fontWeight: 600, fontSize: 13, color: 'var(--text-secondary)' }}>{p.id}</span>
                    {p.model && <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{p.model}</span>}
                  </div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)', background: 'var(--bg-panel)', padding: '2px 6px', borderRadius: 'var(--radius-pill)', border: '1px solid var(--border-subtle)' }}>
                      {p.circuitState}
                    </span>
                    {p.configured
                      ? <span style={{ fontSize: 11, color: 'var(--success)', fontWeight: 600 }}>Configured</span>
                      : <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Not configured</span>
                    }
                  </div>
                </div>
              ))}
            </div>
          ) : !loading ? (
            <EmptyState message={creds ? 'Provider list unavailable' : 'Sidecar not ready'} />
          ) : null}
        </Card>

        {/* Operating mode + settings summary */}
        <Card title="Desktop Configuration">
          <InfoList items={[
            ['Operating Mode', <ModeBadge mode={settings.operatingMode} />],
            ['Theme',          settings.theme],
            ['Launch on startup', settings.launchOnStartup ? 'Yes' : 'No'],
            ['Minimize to tray',  settings.minimizeToTray  ? 'Yes' : 'No'],
          ]} />
        </Card>

      </div>

      {/* Refresh button */}
      <div style={{ marginTop: 24, display: 'flex', justifyContent: 'flex-end' }}>
        <button
          onClick={() => { void refresh(); }}
          disabled={loading}
          style={actionButtonStyle(loading)}
        >
          {loading ? 'Refreshing…' : '↻ Refresh All'}
        </button>
      </div>
      </>
      )}
    </div>
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }): React.ReactElement {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      style={{
        padding: '6px 14px',
        borderRadius: 'var(--radius-md)',
        border: active ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
        background: active ? 'var(--accent-muted)' : 'var(--bg-panel)',
        color: active ? 'var(--accent)' : 'var(--text-secondary)',
        fontSize: 13,
        fontWeight: 600,
        cursor: 'pointer',
        transition: 'background var(--transition-fast), color var(--transition-fast)',
      }}
    >
      {children}
    </button>
  );
}

/* ── Shared sub-components ───────────────────────────────────── */

interface CardProps {
  title: string;
  children?: React.ReactNode;
  loading?: boolean;
  action?: React.ReactNode;
  wide?: boolean;
}

function Card({ title, children, loading, action, wide }: CardProps): React.ReactElement {
  return (
    <div
      style={{
        background: 'var(--bg-panel)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-lg)',
        padding: '16px 18px',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        ...(wide ? { gridColumn: 'span 2' } : {}),
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <h2 style={{ margin: 0, fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
          {title}
        </h2>
        {action}
      </div>
      {loading ? <SkeletonBlock /> : children}
    </div>
  );
}

function SkeletonBlock(): React.ReactElement {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {[80, 65, 90, 70].map((w, i) => (
        <div key={i} className="skeleton" style={{ height: 14, width: `${w}%` }} />
      ))}
    </div>
  );
}

type InfoRow = [string, React.ReactNode];

function InfoList({ items }: { items: InfoRow[] }): React.ReactElement {
  return (
    <dl style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
      {items.map(([label, value]) => (
        <div key={label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <dt style={{ fontSize: 12, color: 'var(--text-muted)', flexShrink: 0 }}>{label}</dt>
          <dd style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)', textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '60%', fontWeight: 500 }}>
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function EmptyState({ message }: { message: string }): React.ReactElement {
  return <p style={{ margin: 0, fontSize: 12, color: 'var(--text-muted)', fontStyle: 'italic' }}>{message}</p>;
}

function StateChip({ state }: { state: string }): React.ReactElement {
  const color = state === 'healthy' ? 'var(--success)'
    : state === 'degraded' || state === 'starting' ? 'var(--warning)'
    : state === 'error' ? 'var(--error)'
    : 'var(--text-muted)';
  return (
    <span style={{ color, fontWeight: 600, fontSize: 12 }}>
      {state}
    </span>
  );
}

function ModeBadge({ mode }: { mode: string }): React.ReactElement {
  const color = mode === 'local' ? 'var(--success)'
    : mode === 'hybrid' ? 'var(--accent)'
    : 'var(--warning)';
  return <span style={{ color, fontWeight: 700, fontSize: 12, textTransform: 'uppercase' }}>{mode}</span>;
}

function actionButtonStyle(disabled: boolean): React.CSSProperties {
  return {
    padding: '5px 12px',
    borderRadius: 'var(--radius-md)',
    border: '1px solid var(--border-accent)',
    background: disabled ? 'var(--bg-elevated)' : 'var(--accent-muted)',
    color: disabled ? 'var(--text-disabled)' : 'var(--accent)',
    fontSize: 12,
    fontWeight: 600,
    cursor: disabled ? 'not-allowed' : 'pointer',
    transition: 'background var(--transition-fast), color var(--transition-fast)',
  };
}
