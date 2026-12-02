import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useToasts } from './ui/ToastStack';
import { Badge } from './ui/Badge';
import { EmptyState } from './ui/EmptyState';

export interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  commands: Array<{ id: string; label: string; description: string; category: string; shortcut?: string; keywords: string[]; execute: () => void | Promise<void> }>;
}

interface CommandOption {
  id: string;
  label: string;
  description: string;
  category: string;
  shortcut?: string;
  keywords: string[];
  execute: () => void | Promise<void>;
}

export function CommandPalette({
  isOpen,
  onClose,
  commands,
}: CommandPaletteProps): React.ReactElement | null {
  const { toasts, addToast, dismissToast } = useToasts();
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((c) => {
      const haystack = `${c.label} ${c.description} ${c.keywords.join(' ')}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [query, commands]);

  useEffect(() => {
    if (!isOpen) return;
    previouslyFocusedRef.current = document.activeElement as HTMLElement;
    setQuery('');
    setSelectedIndex(0);
    containerRef.current?.focus();
    return () => {
      if (previouslyFocusedRef.current) {
        previouslyFocusedRef.current.focus();
        previouslyFocusedRef.current = null;
      }
    };
  }, [isOpen]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((i) => Math.min(i + 1, filtered.length - 1));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((i) => Math.max(i - 1, 0));
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        const cmd = filtered[selectedIndex];
        if (cmd) {
          const result = cmd.execute();
          if (result instanceof Promise) {
            result.then(() => onClose()).catch(() => {
              addToast({ type: 'error', title: 'Command failed', message: `Execution of "${cmd.label}" failed`, dismissible: true });
              onClose();
            });
          } else {
            onClose();
          }
        }
        return;
      }
    },
    [filtered, selectedIndex, onClose, addToast]
  );

  const handleQueryChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setQuery(e.target.value);
    setSelectedIndex(0);
  }, []);

  const executeCommand = useCallback(async (cmd: CommandOption) => {
    const result = cmd.execute();
    if (result instanceof Promise) {
      await result.catch(() => {
        addToast({ type: 'error', title: 'Command failed', message: `Execution of "${cmd.label}" failed`, dismissible: true });
      });
    }
    onClose();
  }, [onClose, addToast]);

  if (!isOpen) return null;

  return (
    <div
      style={{
        position: 'fixed',
        top: 'var(--topbar-h)',
        left: '50%',
        transform: 'translateX(-50%)',
        width: 'min(600px, 90vw)',
        maxHeight: '70vh',
        background: 'var(--palette-bg)',
        border: '1px solid var(--palette-border)',
        borderRadius: 'var(--radius-lg)',
        boxShadow: 'var(--palette-shadow)',
        display: 'flex',
        flexDirection: 'column',
        zIndex: 9999,
        overflow: 'hidden',
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette"
    >
      <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border-subtle)', display: 'flex', alignItems: 'center', gap: 10 }}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ color: 'var(--accent)', flexShrink: 0 }}>
          <circle cx="11" cy="11" r="8" /><path d="m21 21-4.35-4.35" />
        </svg>
        <input
          autoFocus
          value={query}
          onChange={handleQueryChange}
          onKeyDown={handleKeyDown}
          placeholder="Type a command… (Ctrl+K to open, Escape to close)"
          style={{
            flex: 1, background: 'var(--palette-input-bg)', border: '1px solid var(--border-muted)',
            borderRadius: 'var(--radius-md)', padding: '8px 12px', color: 'var(--text-primary)',
            fontSize: 13, fontFamily: 'inherit', outline: 'none',
          }}
        />
      </div>

      <div style={{ overflowY: 'auto', padding: '4px 0' }} ref={containerRef} tabIndex={-1}>
        {filtered.length === 0 ? (
          <div style={{ padding: '24px 18px', textAlign: 'center', color: 'var(--palette-empty)' }}>
            <EmptyState title="No matching commands" message="Try a different keyword or browse all commands." />
          </div>
        ) : (
          filtered.map((cmd, i) => {
            const isSelected = i === selectedIndex;
            const isHub = cmd.id.startsWith('hub:');
            const isTheme = cmd.id === 'toggle:theme';
            const isMode = cmd.id.startsWith('mode:');
            return (
              <div
                key={cmd.id}
                onClick={() => executeCommand(cmd)}
                onMouseEnter={() => setSelectedIndex(i)}
                style={{
                  padding: '10px 18px',
                  cursor: 'pointer',
                  background: isSelected ? 'var(--palette-item-hover)' : 'transparent',
                  color: isSelected ? 'var(--text-primary)' : 'var(--text-secondary)',
                  fontSize: 13,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  borderBottom: '1px solid var(--border-subtle)',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  userSelect: 'none',
                }}
                role="option"
                aria-selected={isSelected}
              >
                <span style={{ fontWeight: 600, color: isSelected ? 'var(--accent)' : 'var(--text-primary)', flexShrink: 0 }}>{cmd.label}</span>
                {isHub && <Badge variant="muted" size="sm" style={{ flexShrink: 0 }}>Hub</Badge>}
                {isTheme && <Badge variant="info" size="sm" style={{ flexShrink: 0 }}>Theme</Badge>}
                {isMode && <Badge variant="warning" size="sm" style={{ flexShrink: 0 }}>Mode</Badge>}
                {cmd.shortcut && (
                  <span style={{ marginLeft: 'auto', fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', background: 'var(--bg-elevated)', padding: '2px 6px', borderRadius: 'var(--radius-sm)' }}>
                    {cmd.shortcut}
                  </span>
                )}
              </div>
            );
          })
        )}
      </div>

      {toasts.length > 0 && (
        <div style={{ padding: '8px 12px', borderTop: '1px solid var(--border-subtle)', background: 'var(--bg-elevated)' }}>
          {toasts.map((t) => (
            <div key={t.id} style={{ marginBottom: 6, padding: '6px 10px', background: t.type === 'error' ? 'var(--error-bg)' : 'var(--success-bg)', borderRadius: 'var(--radius-sm)', border: `1px solid ${t.type === 'error' ? 'var(--error-border)' : 'var(--success-border)'}`, color: t.type === 'error' ? 'var(--error)' : 'var(--success)', fontSize: 11, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontWeight: 600 }}>{t.title}</span>
              <span style={{ fontSize: 10, opacity: 0.8 }}>{t.message}</span>
              <button onClick={() => dismissToast(t.id)} style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontSize: 12, padding: 0 }}>✕</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
