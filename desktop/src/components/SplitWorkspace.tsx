import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { SystemSnapshot } from '../lib/tauriBridge';
import { getSidecarStatus, getSystemSnapshot } from '../lib/tauriBridge';
import { Card } from './ui/Card';
import { EmptyState } from './ui/EmptyState';
import { Skeleton } from './ui/Skeleton';
import { Button } from './ui/Button';

const MIN_WIDTH = 260;
const MAX_WIDTH = 560;

export interface SplitWorkspaceProps {
  isOpen: boolean;
  width: number;
  onResize: (width: number) => void;
  children: React.ReactNode;
}

export function SplitWorkspace({
  isOpen,
  width,
  onResize,
  children,
}: SplitWorkspaceProps): React.ReactElement | null {
  const separatorRef = useRef<HTMLDivElement>(null);
  const isDraggingRef = useRef(false);
  const startXRef = useRef(0);
  const startWidthRef = useRef(width);

  const handleMouseMove = useCallback((e: MouseEvent) => {
    if (!isDraggingRef.current) return;
    const dx = e.clientX - startXRef.current;
    onResize(startWidthRef.current + dx);
  }, [onResize]);

  const handleMouseUp = useCallback(() => {
    isDraggingRef.current = false;
    document.removeEventListener('mousemove', handleMouseMove);
    document.removeEventListener('mouseup', handleMouseUp);
  }, [handleMouseMove]);

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isDraggingRef.current = true;
    startXRef.current = e.clientX;
    startWidthRef.current = width;
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
  }, [width, handleMouseMove, handleMouseUp]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      onResize(width - 20);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      onResize(width + 20);
    }
  }, [width, onResize]);

  if (!isOpen) return null;

  return (
    <div
      style={{
        position: 'fixed',
        top: 'var(--topbar-h)',
        right: 0,
        width,
        height: `calc(100vh - var(--topbar-h) - var(--statusbar-h))`,
        background: 'var(--split-bg)',
        borderLeft: '1px solid var(--split-border)',
        display: 'flex',
        flexDirection: 'column',
        zIndex: 150,
        boxShadow: '-4px 0 24px rgba(0, 0, 0, 0.3)',
        overflow: 'hidden',
      }}
    >
      <div
        ref={separatorRef}
        onMouseDown={handleMouseDown}
        onKeyDown={handleKeyDown}
        role="separator"
        aria-label="Resize inspector pane"
        aria-valuenow={width}
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={MAX_WIDTH}
        tabIndex={0}
        style={{
          width: '6px',
          cursor: 'ew-resize',
          background: 'var(--split-handle-bg)',
          position: 'absolute',
          left: 0,
          top: 0,
          bottom: 0,
          zIndex: 10,
          touchAction: 'none',
        }}
      />
      <div style={{ padding: '16px 18px', overflowY: 'auto', flex: 1 }}>
        {children}
      </div>
    </div>
  );
}

export interface InspectorPaneProps {
  onRestartSidecar: () => void;
}

export function InspectorPane({ onRestartSidecar }: InspectorPaneProps): React.ReactElement {
  const [sidecar, setSidecar] = useState<{ state: string; port: number | null; skillsLoaded: number | null; modulesReady: number | null; restartCount: number } | null>(null);
  const [snap, setSnap] = useState<SystemSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => { isMountedRef.current = false; };
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      setLoading(true);
      try {
        const [sR, snapR] = await Promise.all([getSidecarStatus(), getSystemSnapshot()]);
        if (!isMountedRef.current) return;
        if (sR.ok) {
          setSidecar({
            state: sR.data.state,
            port: sR.data.port,
            skillsLoaded: sR.data.skillsLoaded,
            modulesReady: sR.data.modulesReady,
            restartCount: sR.data.restartCount,
          });
        }
        if (snapR.ok) setSnap(snapR.data);
      } finally {
        if (isMountedRef.current) setLoading(false);
      }
      timer = setTimeout(poll, 5000);
    }
    void poll();
    return () => clearTimeout(timer);
  }, []);

  const handleRestart = async () => {
    await onRestartSidecar();
  };

  return (
    <>
      <Card title="Live Engine Inspector" loading={loading && !sidecar}>
        {sidecar ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>State</div>
                <div style={{ fontSize: 13, fontWeight: 600, color: sidecar.state === 'healthy' ? 'var(--success)' : 'var(--text-muted)' }}>{sidecar.state}</div>
              </div>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Port</div>
                <div style={{ fontSize: 13, fontWeight: 600, fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}>{sidecar.port ?? '—'}</div>
              </div>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>PID / Restarts</div>
                <div style={{ fontSize: 13, fontWeight: 600, fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}>{sidecar.restartCount}</div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 16, marginTop: 8 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Skills Loaded</div>
                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>{sidecar.skillsLoaded ?? '—'}</div>
              </div>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Modules Ready</div>
                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>{sidecar.modulesReady ?? '—'}</div>
              </div>
            </div>
          </div>
        ) : !loading ? (
          <EmptyState title="Sidecar unavailable" message="Could not reach the sidecar process." />
        ) : (
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <Skeleton width="60%" height={10} /><Skeleton width="40%" height={10} />
          </div>
        )}
      </Card>

      <Card title="Hardware Snapshot" loading={loading && !snap}>
        {snap ? (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 12 }}>
            <div style={{ background: 'var(--bg-elevated)', padding: '10px 12px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)' }}>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>CPU Cores</div>
              <div style={{ fontSize: 13, fontWeight: 600, fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>{snap.cpuCores}</div>
            </div>
            <div style={{ background: 'var(--bg-elevated)', padding: '10px 12px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)' }}>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>CPU Usage</div>
              <div style={{ fontSize: 13, fontWeight: 600, fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>{Math.round(snap.cpuUsagePercent)}%</div>
            </div>
            <div style={{ background: 'var(--bg-elevated)', padding: '10px 12px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)' }}>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Total RAM</div>
              <div style={{ fontSize: 13, fontWeight: 600, fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>{snap.totalRamMib} MiB</div>
            </div>
            <div style={{ background: 'var(--bg-elevated)', padding: '10px 12px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)' }}>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Used RAM</div>
              <div style={{ fontSize: 13, fontWeight: 600, fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>{snap.usedRamMib} MiB</div>
            </div>
          </div>
        ) : !loading ? (
          <EmptyState title="Hardware unavailable" message="sysinfo data not available." />
        ) : (
          <Skeleton width="100%" height={70} />
        )}
      </Card>

      <Card title="Keyboard Shortcuts" loading={false}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 10, fontSize: 11, fontFamily: 'var(--font-mono)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 8px', background: 'var(--bg-elevated)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-subtle)' }}>
            <span style={{ color: 'var(--text-muted)' }}>Ctrl+K</span>
            <span style={{ color: 'var(--text-secondary)' }}>Command Palette</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 8px', background: 'var(--bg-elevated)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-subtle)' }}>
            <span style={{ color: 'var(--text-muted)' }}>Ctrl+1..7</span>
            <span style={{ color: 'var(--text-secondary)' }}>Switch Hubs</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 8px', background: 'var(--bg-elevated)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-subtle)' }}>
            <span style={{ color: 'var(--text-muted)' }}>Ctrl+,</span>
            <span style={{ color: 'var(--text-secondary)' }}>Settings</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 8px', background: 'var(--bg-elevated)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-subtle)' }}>
            <span style={{ color: 'var(--text-muted)' }}>Ctrl+B</span>
            <span style={{ color: 'var(--text-secondary)' }}>Context Sidebar</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 8px', background: 'var(--bg-elevated)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-subtle)' }}>
            <span style={{ color: 'var(--text-muted)' }}>Ctrl+</span>
            <span style={{ color: 'var(--text-secondary)' }}>Inspector Pane</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 8px', background: 'var(--bg-elevated)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-subtle)' }}>
            <span style={{ color: 'var(--text-muted)' }}>Escape</span>
            <span style={{ color: 'var(--text-secondary)' }}>Close Modal</span>
          </div>
        </div>
      </Card>

      <div style={{ marginTop: 'auto', paddingTop: 16, borderTop: '1px solid var(--border-subtle)' }}>
        <Button variant="secondary" size="sm" onClick={handleRestart} style={{ width: '100%' }}>
          Restart Sidecar
        </Button>
      </div>
    </>
  );
}
