import React from 'react';
import type { HubIdType as HubId } from '../App';
import type { Theme } from '../lib/tauriBridge';

interface RailItem {
  id: HubId;
  label: string;
  icon: React.ReactElement;
  badge?: string;
  shortcut?: string;
}

const RAIL_ITEMS: RailItem[] = [
  { id: 'command',    label: 'Command',      icon: <IconCommand />,   shortcut: 'Ctrl+1' },
  { id: 'workspaces', label: 'Workspaces',   icon: <IconWorkspaces />, badge: 'M3', shortcut: 'Ctrl+2' },
  { id: 'research',   label: 'Research',     icon: <IconResearch />,   badge: 'M5', shortcut: 'Ctrl+3' },
  { id: 'studio',     label: 'Studio',       icon: <IconStudio />,     badge: 'M6', shortcut: 'Ctrl+4' },
  { id: 'developer',  label: 'Developer',    icon: <IconDeveloper />,  badge: 'M9', shortcut: 'Ctrl+5' },
  { id: 'memory',     label: 'Memory',       icon: <IconMemory />,     badge: 'M3', shortcut: 'Ctrl+6' },
  { id: 'labs',       label: 'Labs',         icon: <IconLabs />,       badge: 'M7', shortcut: 'Ctrl+7' },
];

interface RailProps {
  activeHub: HubId;
  onNavigate: (hub: HubId) => void;
  onSettings: () => void;
  settingsActive: boolean;
  theme: Theme;
  onThemeToggle: () => void;
}

export default function Rail({
  activeHub,
  onNavigate,
  onSettings,
  settingsActive,
  theme,
  onThemeToggle,
}: RailProps): React.ReactElement {
  return (
    <nav
      aria-label="Main navigation"
      style={{
        width: 'var(--rail-width)',
        background: 'var(--rail-bg)',
        borderRight: '1px solid var(--border-subtle)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        padding: '12px 0',
        gap: 2,
        flexShrink: 0,
        overflowY: 'auto',
        overflowX: 'hidden',
      }}
    >
      {/* Brand mark */}
      <div
        aria-label="NOXXIN AI"
        style={{
          width: 36,
          height: 36,
          borderRadius: 10,
          background: 'linear-gradient(145deg, #3A7CA5, #1E4E6A)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: 16,
          flexShrink: 0,
          color: '#F0F2F4',
          fontWeight: 800,
          fontSize: 14,
          letterSpacing: '-0.03em',
        }}
      >
        NX
      </div>

      {/* Nav items */}
      {RAIL_ITEMS.map((item) => (
        <RailButton
          key={item.id}
          item={item}
          isActive={!settingsActive && activeHub === item.id}
          onClick={() => onNavigate(item.id)}
        />
      ))}

      {/* Spacer */}
      <div style={{ flex: 1 }} />

      {/* Theme toggle */}
      <button
        onClick={onThemeToggle}
        title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        style={railButtonBaseStyle(false)}
      >
        {theme === 'dark' ? <IconSun /> : <IconMoon />}
      </button>

      {/* Settings */}
      <RailButton
        item={{ id: 'command', label: 'Settings', icon: <IconSettings /> }}
        isActive={settingsActive}
        onClick={onSettings}
        overrideLabel="Settings"
      />
    </nav>
  );
}

function railButtonBaseStyle(isActive: boolean): React.CSSProperties {
  return {
    width: 44,
    height: 44,
    borderRadius: 10,
    border: 'none',
    background: isActive ? 'var(--accent-muted)' : 'transparent',
    color: isActive ? 'var(--accent)' : 'var(--text-muted)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    flexShrink: 0,
    position: 'relative',
    transition: 'background var(--transition-fast), color var(--transition-fast)',
  };
}

interface RailButtonProps {
  item: RailItem;
  isActive: boolean;
  onClick: () => void;
  overrideLabel?: string;
}

function RailButton({ item, isActive, onClick, overrideLabel }: RailButtonProps): React.ReactElement {
  const [hovered, setHovered] = React.useState(false);

  return (
    <button
      onClick={onClick}
      title={overrideLabel ?? item.label}
      aria-label={overrideLabel ?? item.label}
      aria-current={isActive ? 'page' : undefined}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        ...railButtonBaseStyle(isActive),
        background: isActive
          ? 'var(--accent-muted)'
          : hovered
            ? 'var(--bg-hover)'
            : 'transparent',
        color: isActive
          ? 'var(--accent)'
          : hovered
            ? 'var(--text-secondary)'
            : 'var(--text-muted)',
      }}
    >
      {item.icon}
      {item.badge && (
        <span
          aria-hidden="true"
          style={{
            position: 'absolute',
            top: 6,
            right: 6,
            fontSize: 8,
            fontWeight: 700,
            color: 'var(--text-muted)',
            lineHeight: 1,
            letterSpacing: '0.02em',
          }}
        >
          {item.badge}
        </span>
      )}
      {item.shortcut && (
        <span style={{ position: 'absolute', bottom: 6, right: 6, fontSize: 8, color: 'var(--text-disabled)', fontFamily: 'var(--font-mono)', letterSpacing: '0.02em' }}>
          {item.shortcut}
        </span>
      )}
    </button>
  );
}

/* ── SVG Icon components ───────────────────────────────────── */

function IconCommand(): React.ReactElement {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z"/>
    </svg>
  );
}

function IconWorkspaces(): React.ReactElement {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/>
      <rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>
    </svg>
  );
}

function IconResearch(): React.ReactElement {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/>
    </svg>
  );
}

function IconStudio(): React.ReactElement {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.22 4.22l2.12 2.12M17.66 17.66l2.12 2.12M2 12h3M19 12h3M4.22 19.78l2.12-2.12M17.66 6.34l2.12-2.12"/>
    </svg>
  );
}

function IconDeveloper(): React.ReactElement {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>
    </svg>
  );
}

function IconMemory(): React.ReactElement {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5"/><path d="M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3"/>
    </svg>
  );
}

function IconLabs(): React.ReactElement {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 3H5a2 2 0 0 0-2 2v4m6-6h10a2 2 0 0 1 2 2v4M9 3v11a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1V3M3 9h18"/>
    </svg>
  );
}

function IconSettings(): React.ReactElement {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
    </svg>
  );
}

function IconSun(): React.ReactElement {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/>
      <line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/>
      <line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/>
      <line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>
    </svg>
  );
}

function IconMoon(): React.ReactElement {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>
    </svg>
  );
}
