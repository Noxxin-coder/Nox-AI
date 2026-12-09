import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopSettings } from '../lib/tauriBridge';
import { getSidecarStatus } from '../lib/tauriBridge';
import { Button } from './ui/Button';
import { Badge } from './ui/Badge';

interface TopBarProps {
  settings: DesktopSettings;
  activeHub: string;
  onThemeToggle: () => void;
  onSettings: () => void;
  onToggleSplitPane: () => void;
  onRefresh: () => void;
  onRestartSidecar: () => void;
  onOpenCommandPalette: () => void;
}

const HUB_LABELS: Record<string, string> = {
  command: 'Command',
  workspaces: 'Workspaces',
  research: 'Research',
  studio: 'Studio',
  developer: 'Developer',
  memory: 'Memory',
  labs: 'Labs & Control',
  settings: 'Settings',
};

export function TopBar({
  settings,
  activeHub,
  onThemeToggle,
  onSettings,
  onToggleSplitPane,
  onRefresh,
  onRestartSidecar,
  onOpenCommandPalette,
}: TopBarProps): React.ReactElement {
  const [sidecar, setSidecar] = useState<{ state: string; port: number | null; skillsLoaded: number | null; modulesReady: number | null } | null>(null);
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
      if (r.ok) {
        setSidecar({
          state: r.data.state,
          port: r.data.port,
          skillsLoaded: r.data.skillsLoaded,
          modulesReady: r.data.modulesReady,
        });
      }
      const nextDelay = r.ok && r.data.state === 'starting' ? 600 : 3000;
      timer = setTimeout(poll, nextDelay);
    }
    void poll();
    return () => clearTimeout(timer);
  }, []);

  const handleOpenPalette = useCallback((e: React.KeyboardEvent) => {
    if (e.ctrlKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      onOpenCommandPalette();
    }
  }, [onOpenCommandPalette]);

  const hubLabel = HUB_LABELS[activeHub] || activeHub;

  return (
    <header
      onKeyDown={handleOpenPalette}
      style={{
        height: 'var(--topbar-h)',
        background: 'var(--topbar-bg)',
        borderBottom: '1px solid var(--topbar-border)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '0 20px',
        flexShrink: 0,
        zIndex: 100,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span
            style={{
              fontSize: 13,
              fontWeight: 600,
              color: 'var(--text-secondary)',
              textTransform: 'uppercase',
              letterSpacing: '0.06em',
              whiteSpace: 'nowrap',
            }}
          >
            {hubLabel}
          </span>
          <Badge variant="muted" size="sm" style={{ flexShrink: 0 }}>
            {settings.operatingMode.charAt(0).toUpperCase() + settings.operatingMode.slice(1)}
          </Badge>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
          <button
            onClick={onOpenCommandPalette}
            title="Command Palette (Ctrl+K)"
            aria-label="Open command palette"
            style={{
              display: 'flex', alignItems: 'center', gap: 6,
              padding: '6px 12px', borderRadius: 'var(--radius-pill)',
              border: '1px solid var(--border-muted)',
              background: 'var(--bg-elevated)', color: 'var(--text-primary)',
              fontSize: 12, fontWeight: 600, fontFamily: 'var(--font-mono)',
              cursor: 'pointer', flexShrink: 0,
            }}
          >
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>⌘K</span>
            <span>Command Palette</span>
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text-muted)' }}>
          <span
            className="status-dot"
            style={{
              background:
                sidecar?.state === 'healthy'
                  ? 'var(--success)'
                  : sidecar?.state === 'starting' || sidecar?.state === 'degraded'
                    ? 'var(--warning)'
                    : sidecar?.state === 'error'
                      ? 'var(--error)'
                      : 'var(--text-muted)',
            }}
            aria-hidden="true"
          />
          <span style={{ whiteSpace: 'nowrap' }}>{sidecar?.state ?? 'stopped'}</span>
          {sidecar?.port && <span>: {sidecar.port}</span>}
        </div>

        {sidecar?.skillsLoaded != null && (
          <span style={{ fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
            {sidecar.skillsLoaded} Skills
          </span>
        )}
        {sidecar?.modulesReady != null && (
          <span style={{ fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
            {sidecar.modulesReady} Modules
          </span>
        )}

        <Button variant="ghost" size="sm" onClick={onRefresh} title="Refresh diagnostics">
          ↻ Refresh
        </Button>
        <Button variant="ghost" size="sm" onClick={onRestartSidecar} title="Restart sidecar">
          ↻ Sidecar
        </Button>
        <Button variant="ghost" size="sm" onClick={onToggleSplitPane} title="Toggle inspector pane">
          ↕ Inspector
        </Button>
        <Button variant="ghost" size="sm" onClick={onThemeToggle} title={settings.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}>
          {settings.theme === 'dark' ? '☀️' : '🌙'}
        </Button>
        <Button variant="secondary" size="sm" onClick={onSettings} title="Settings">
          Settings
        </Button>
      </div>
    </header>
  );
}
