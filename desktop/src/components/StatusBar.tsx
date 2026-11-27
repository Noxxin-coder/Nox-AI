import React, { useEffect, useRef, useState } from 'react';
import type { DesktopSettings, SidecarStatus, SystemSnapshot } from '../lib/tauriBridge';
import { getSidecarStatus, getSystemSnapshot } from '../lib/tauriBridge';

interface StatusBarProps {
  settings: DesktopSettings;
}

export default function StatusBar({ settings }: StatusBarProps): React.ReactElement {
  const [sidecar, setSidecar] = useState<SidecarStatus | null>(null);
  const [snap, setSnap] = useState<SystemSnapshot | null>(null);
  const [sidecarError, setSidecarError] = useState(false);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => { isMountedRef.current = false; };
  }, []);

  // Poll sidecar status every 3s
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const r = await getSidecarStatus();
      if (!isMountedRef.current) return;
      if (r.ok) { setSidecar(r.data); setSidecarError(false); }
      else setSidecarError(true);
      timer = setTimeout(poll, 3000);
    }
    void poll();
    return () => clearTimeout(timer);
  }, []);

  // Poll system snapshot every 5s (pauses when hidden)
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
      {/* Sidecar health */}
      <Pill>
        <span className="status-dot" style={{ background: stateColor }} aria-hidden="true" />
        <span>
          Sidecar:{' '}
          <span style={{ color: stateColor, fontWeight: 600 }}>
            {sidecarState}
          </span>
          {sidecar?.port ? ` :${sidecar.port}` : ''}
        </span>
      </Pill>

      {/* Skills loaded */}
      {sidecar?.skillsLoaded != null && (
        <Pill>
          <span style={{ color: 'var(--text-secondary)' }}>
            {sidecar.skillsLoaded} Skills
          </span>
        </Pill>
      )}

      {/* Modules ready */}
      {sidecar?.modulesReady != null && (
        <Pill>
          <span style={{ color: 'var(--text-secondary)' }}>
            {sidecar.modulesReady} Modules
          </span>
        </Pill>
      )}

      {/* Operating mode */}
      <Pill>
        <span style={{ textTransform: 'uppercase', letterSpacing: '0.06em', fontSize: 10, fontWeight: 700 }}>
          {settings.operatingMode}
        </span>
      </Pill>

      {/* Spacer */}
      <div style={{ flex: 1 }} />

      {/* RAM pill */}
      {snap && (
        <Pill title={`${snap.usedRamMib} MiB / ${snap.totalRamMib} MiB`}>
          <span>
            RAM {Math.round((snap.usedRamMib / snap.totalRamMib) * 100)}%
          </span>
        </Pill>
      )}

      {/* CPU pill */}
      {snap && (
        <Pill title={`${snap.cpuCores} logical cores`}>
          <span>
            CPU {Math.round(snap.cpuUsagePercent)}%
          </span>
        </Pill>
      )}

      {/* Restart count badge */}
      {sidecar && sidecar.restartCount > 0 && (
        <Pill style={{ color: 'var(--warning)' }}>
          <span>Restarts: {sidecar.restartCount}</span>
        </Pill>
      )}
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
