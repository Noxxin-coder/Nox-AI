import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopSettings, SidecarStatus, SystemSnapshot } from '../lib/tauriBridge';
import { getSidecarStatus, getSystemSnapshot } from '../lib/tauriBridge';

interface StatusBarProps {
  settings: DesktopSettings;
  activeHub: string;
  operatingMode?: string;
  onToggleTheme?: () => void;
  onToggleSplitPane?: () => void;
  onRestartSidecar?: () => void;
  hardwareSummary?: string;
  todaySpendUsd?: number;
  onHardwareClick?: () => void;
  onCostClick?: () => void;
}

export default function StatusBar({
  settings,
  activeHub = 'command',
  operatingMode,
  onToggleTheme,
  onToggleSplitPane,
  onRestartSidecar,
  hardwareSummary,
  todaySpendUsd,
  onHardwareClick,
  onCostClick,
}: StatusBarProps): React.ReactElement {
  const [sidecar, setSidecar] = useState<SidecarStatus | null>(null);
  const [snap, setSnap] = useState<SystemSnapshot | null>(null);
  const [sidecarError, setSidecarError] = useState(false);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => { isMountedRef.current = false; };
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const r = await getSidecarStatus();
      if (!isMountedRef.current) return;
      if (r.ok) { setSidecar(r.data); setSidecarError(false); }
      else setSidecarError(true);
      const delay = r.ok && r.data.state === 'starting' ? 600 : 3000;
      timer = setTimeout(poll, delay);
    }
    void poll();
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (document.hidden) { timer = setTimeout(poll, 5000); return; }
      const r = await getSystemSnapshot();
      if (!isMountedRef.current) return;
      if (r.ok) setSnap(r.data);
      timer = setTimeout(poll, 5000);
    }
    void poll();
    return () => clearTimeout(timer);
  }, []);

  const sidecarState = sidecarError ? 'error' : (sidecar?.state ?? 'stopped');
  const stateColor = sidecarStateColor(sidecarState);
  const mode = operatingMode ?? settings.operatingMode;

  const handleRestart = useCallback(async () => {
    await onRestartSidecar?.();
  }, [onRestartSidecar]);

  return (
    <div
      role="status"
      aria-label="Application status bar"
      style={{
        height: 'var(--statusbar-h)',
        background: 'var(--statusbar-bg)',
        borderTop: '1px solid var(--border-subtle)',
        display: 'flex',
        alignItems: 'center',
        padding: '0 12px',
        gap: 16,
        fontSize: 11,
        color: 'var(--text-muted)',
        flexShrink: 0,
        overflow: 'hidden',
      }}
    >
      {/* Active hub breadcrumb */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10 }}>▸</span>
        <span style={{ color: 'var(--text-primary)' }}>{activeHub}</span>
      </div>

      {/* Sidecar health */}
      <Pill>
        <span className="status-dot" style={{ background: stateColor }} aria-hidden="true" />
        <span style={{ whiteSpace: 'nowrap' }}>Sidecar: {sidecarState}</span>
        {sidecar?.port && <span style={{ whiteSpace: 'nowrap' }}>:{sidecar.port}</span>}
      </Pill>

      {sidecar?.skillsLoaded != null && (
        <Pill><span style={{ color: 'var(--text-secondary)' }}>{sidecar.skillsLoaded} Skills</span></Pill>
      )}
      {sidecar?.modulesReady != null && (
        <Pill><span style={{ color: 'var(--text-secondary)' }}>{sidecar.modulesReady} Modules</span></Pill>
      )}

      {/* Operating mode */}
      <Pill>
        <span style={{ textTransform: 'uppercase', letterSpacing: '0.06em', fontSize: 10, fontWeight: 700 }}>{mode}</span>
      </Pill>

      {/* Hardware / VRAM pill (clickable → Models & Hardware) */}
      {onHardwareClick && (
        <Pill
          title={hardwareSummary ?? 'Open Models & Hardware'}
          style={{ cursor: 'pointer' }}
        >
          <span
            role="button"
            tabIndex={0}
            aria-label="Open Models and Hardware"
            onClick={onHardwareClick}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') onHardwareClick(); }}
            style={{ whiteSpace: 'nowrap' }}
          >
            {hardwareSummary ?? 'HW'}
          </span>
        </Pill>
      )}

      {/* Today's spend pill (clickable → FinOps & Budgets) */}
      {onCostClick && (
        <Pill
          title="Open FinOps & Budgets"
          style={{ cursor: 'pointer' }}
        >
          <span
            role="button"
            tabIndex={0}
            aria-label="Open FinOps and Budgets"
            onClick={onCostClick}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') onCostClick(); }}
            style={{ whiteSpace: 'nowrap' }}
          >
            ${(todaySpendUsd ?? 0).toFixed(2)}
          </span>
        </Pill>
      )}

      {/* Spacer */}
      <div style={{ flex: 1 }} />

      {/* RAM pill */}
      {snap && (
        <Pill title={`${snap.usedRamMib} MiB / ${snap.totalRamMib} MiB`}>
          <span>RAM {Math.round((snap.usedRamMib / snap.totalRamMib) * 100)}%</span>
        </Pill>
      )}

      {/* CPU pill */}
      {snap && (
        <Pill title={`${snap.cpuCores} logical cores`}>
          <span>CPU {Math.round(snap.cpuUsagePercent)}%</span>
        </Pill>
      )}

      {/* Restart count badge */}
      {sidecar && sidecar.restartCount > 0 && (
        <Pill style={{ color: 'var(--warning)' }}><span>Restarts: {sidecar.restartCount}</span></Pill>
      )}

      {/* Action buttons */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
        <button
          onClick={handleRestart}
          disabled={!onRestartSidecar}
          title="Restart sidecar"
          aria-label="Restart sidecar"
          style={{
            background: 'transparent', border: '1px solid var(--border-muted)',
            color: 'var(--text-secondary)', padding: '2px 8px', borderRadius: 'var(--radius-sm)',
            fontSize: 11, cursor: !onRestartSidecar ? 'not-allowed' : 'pointer', flexShrink: 0,
          }}
        >
          ↻
        </button>
        <button
          onClick={onToggleSplitPane}
          disabled={!onToggleSplitPane}
          title="Toggle inspector pane"
          aria-label="Toggle inspector pane"
          style={{
            background: 'transparent', border: '1px solid var(--border-muted)',
            color: 'var(--text-secondary)', padding: '2px 8px', borderRadius: 'var(--radius-sm)',
            fontSize: 11, cursor: !onToggleSplitPane ? 'not-allowed' : 'pointer', flexShrink: 0,
          }}
        >
          ↕
        </button>
        <button
          onClick={onToggleTheme}
          disabled={!onToggleTheme}
          title={settings.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          aria-label={settings.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          style={{
            background: 'transparent', border: '1px solid var(--border-muted)',
            color: 'var(--text-secondary)', padding: '2px 8px', borderRadius: 'var(--radius-sm)',
            fontSize: 12, cursor: !onToggleTheme ? 'not-allowed' : 'pointer', flexShrink: 0,
          }}
        >
          {settings.theme === 'dark' ? '☀️' : '🌙'}
        </button>
      </div>
    </div>
  );
}

function sidecarStateColor(state: string): string {
  switch (state) {
    case 'healthy':  return 'var(--success)';
    case 'starting': return 'var(--warning)';
    case 'degraded': return 'var(--warning)';
    case 'error':    return 'var(--error)';
    default:         return 'var(--text-muted)';
  }
}

interface PillProps {
  children: React.ReactNode;
  title?: string;
  style?: React.CSSProperties;
}

function Pill({ children, title, style }: PillProps): React.ReactElement {
  return (
    <div
      title={title}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 5,
        padding: '1px 7px',
        borderRadius: 'var(--radius-pill)',
        border: '1px solid var(--border-subtle)',
        background: 'var(--bg-panel)',
        whiteSpace: 'nowrap',
        ...style,
      }}
    >
      {children}
    </div>
  );
}
