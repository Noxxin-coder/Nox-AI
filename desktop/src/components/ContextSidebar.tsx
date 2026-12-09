import React, { useCallback, useState } from 'react';
import type { DesktopSettings, OperatingMode } from '../lib/tauriBridge';
import { getSidecarStatus, restartSidecar } from '../lib/tauriBridge';
import { Button } from './ui/Button';

interface ContextSidebarProps {
  settings?: DesktopSettings;
  activeHub?: string;
  isOpen: boolean;
  onClose: () => void;
  onOpenChat?: () => void;
  onOpenModels?: () => void;
  onOpenFinops?: () => void;
  onOperatingModeChange?: (mode: OperatingMode) => void;
}

const HUB_CONTEXT: Record<string, { title: string; actions: Array<{ id?: string; label: string; hint?: string }> }> = {
  command: {
    title: 'Command Center',
    actions: [
      { id: 'open-models', label: 'Models & Hardware', hint: 'GPU / VRAM fit' },
      { id: 'open-finops', label: 'FinOps & Budgets', hint: 'Spend & USD caps' },
      { label: 'Run System Diagnostics', hint: 'Full health check' },
    ],
  },
  workspaces: {
    title: 'Workspaces',
    actions: [
      { label: 'New Workspace', hint: 'Create DAG project' },
      { label: 'Open Recent', hint: 'Recent workspaces' },
      { label: 'Workspace Settings', hint: 'Configure defaults' },
    ],
  },
  research: {
    title: 'Research',
    actions: [
      { label: 'Web Search', hint: 'Deep cited research' },
      { label: 'RAG Documents', hint: 'Knowledge base' },
      { label: 'Citation Manager', hint: 'Manage references' },
    ],
  },
  studio: {
    title: 'Studio',
    actions: [
      { label: 'Image Generation', hint: 'Local SD / image pipeline' },
      { label: 'Audio Generation', hint: 'Local TTS / STT pipeline' },
      { label: 'Video Generation', hint: 'Storyboard / video job' },
    ],
  },
  developer: {
    title: 'Developer',
    actions: [
      { label: 'Code Editor', hint: 'Workspace files & diffs' },
      { label: 'AI Completions', hint: 'Inline suggestions' },
      { label: 'Language Server', hint: 'LSP integration' },
    ],
  },
  memory: {
    title: 'Memory',
    actions: [
      { label: 'Conversation History', hint: 'Memory & thread recall' },
      { label: 'Knowledge Base', hint: 'SQLite-backed RAG' },
      { label: 'Memory Settings', hint: 'Retention policy' },
    ],
  },
  labs: {
    title: 'Labs & Control',
    actions: [
      { label: 'Feature Flags', hint: 'A/B experiments' },
      { label: 'Eval Runner', hint: 'Evaluation dashboard' },
      { label: 'Operator RBAC', hint: 'Role-based access' },
    ],
  },
};

export function ContextSidebar({
  settings,
  activeHub = 'command',
  isOpen,
  onClose,
  onOpenChat,
  onOpenModels,
  onOpenFinops,
  onOperatingModeChange,
}: ContextSidebarProps): React.ReactElement {
  const [sidecar, setSidecar] = useState<{ state: string; restartCount: number } | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const refreshStatus = useCallback(async () => {
    setRefreshing(true);
    const r = await getSidecarStatus();
    if (r.ok) setSidecar({ state: r.data.state, restartCount: r.data.restartCount });
    setRefreshing(false);
  }, []);

  const handleRestart = useCallback(async () => {
    const r = await restartSidecar();
    if (r.ok) await refreshStatus();
  }, [refreshStatus]);

  const currentHub = HUB_CONTEXT[activeHub] ?? HUB_CONTEXT.command;

  const handleAction = useCallback((id?: string) => {
    if (id === 'open-models') {
      onOpenModels?.();
      onClose();
    } else if (id === 'open-finops') {
      onOpenFinops?.();
      onClose();
    }
  }, [onOpenModels, onOpenFinops, onClose]);

  return (
    <aside
      style={{
        position: 'fixed',
        top: 'var(--topbar-h)',
        right: isOpen ? 0 : '-320px',
        width: 'var(--sidebar-width)',
        height: `calc(100vh - var(--topbar-h) - var(--statusbar-h))`,
        background: 'var(--sidebar-bg)',
        borderLeft: '1px solid var(--sidebar-border)',
        display: 'flex',
        flexDirection: 'column',
        zIndex: 200,
        transition: 'right 180ms ease',
        boxShadow: '-4px 0 16px rgba(0, 0, 0, 0.3)',
        overflowY: 'auto',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 18px', borderBottom: '1px solid var(--border-subtle)' }}>
        <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>{currentHub.title}</h3>
        <button
          onClick={onClose}
          aria-label="Close context sidebar"
          style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 4, fontSize: 14 }}
        >
          ✕
        </button>
      </div>

      <div style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <h4 style={{ margin: 0, fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
          Quick Actions
        </h4>
        {currentHub.actions.map((action, i) => (
          <Button
            key={i}
            variant="ghost"
            size="sm"
            onClick={() => handleAction(action.id)}
            style={{
              width: '100%',
              textAlign: 'left',
              justifyContent: 'space-between',
              background: 'transparent',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <span>{action.label}</span>
            <span style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>{action.hint}</span>
          </Button>
        ))}

        {(onOpenChat || onOpenModels || onOpenFinops) && (
          <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <h4 style={{ margin: 0, fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
              Intelligence &amp; FinOps
            </h4>
            {onOpenChat && (
              <Button variant="ghost" size="sm" onClick={() => { onOpenChat(); onClose(); }} style={{ width: '100%', textAlign: 'left', justifyContent: 'space-between', border: '1px solid var(--border-subtle)' }}>
                <span>Open Chat &amp; Canvas</span>
                <span style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>M5</span>
              </Button>
            )}
            {onOpenModels && (
              <Button variant="ghost" size="sm" onClick={() => handleAction('open-models')} style={{ width: '100%', textAlign: 'left', justifyContent: 'space-between', border: '1px solid var(--border-subtle)' }}>
                <span>Open Models &amp; Hardware</span>
                <span style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>M4</span>
              </Button>
            )}
            {onOpenFinops && (
              <Button variant="ghost" size="sm" onClick={() => handleAction('open-finops')} style={{ width: '100%', textAlign: 'left', justifyContent: 'space-between', border: '1px solid var(--border-subtle)' }}>
                <span>Open FinOps &amp; Budgets</span>
                <span style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>USD</span>
              </Button>
            )}
          </div>
        )}

        {onOperatingModeChange && settings && (
          <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <h4 style={{ margin: 0, fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
              Privacy Routing Gate
            </h4>
            <div style={{ display: 'flex', gap: 6 }}>
              {(['local', 'hybrid', 'cloud'] as const).map((mode) => (
                <Button
                  key={mode}
                  variant={settings.operatingMode === mode ? 'primary' : 'ghost'}
                  size="sm"
                  onClick={() => onOperatingModeChange(mode)}
                  style={{ flex: 1, textTransform: 'capitalize' }}
                >
                  {mode}
                </Button>
              ))}
            </div>
          </div>
        )}

        <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h4 style={{ margin: 0, fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
            Sidecar Controls
          </h4>
          <Button variant="ghost" size="sm" onClick={refreshStatus} disabled={refreshing} style={{ width: '100%', textAlign: 'left' }}>
            {refreshing ? 'Refreshing…' : 'Refresh Sidecar Status'}
          </Button>
          <Button variant="secondary" size="sm" onClick={handleRestart} style={{ width: '100%', textAlign: 'left' }}>
            Restart Sidecar
          </Button>
          {sidecar && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: 'var(--text-muted)' }}>
              <div>State: <span style={{ fontWeight: 600, color: sidecar.state === 'healthy' ? 'var(--success)' : 'var(--text-muted)' }}>{sidecar.state}</span></div>
              {sidecar.restartCount > 0 && <div>Restarts: {sidecar.restartCount}</div>}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
