import React from 'react';

interface MilestonePlaceholderProps {
  hub: string;
  milestone: string;
  description: string;
}

export default function MilestonePlaceholder({
  hub,
  milestone,
  description,
}: MilestonePlaceholderProps): React.ReactElement {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100%',
        minHeight: 320,
        gap: 20,
        textAlign: 'center',
        maxWidth: 480,
        margin: '0 auto',
      }}
    >
      {/* Milestone badge */}
      <div
        aria-label={`Planned for Milestone ${milestone}`}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 8,
          padding: '6px 14px',
          borderRadius: 'var(--radius-pill)',
          border: '1px solid var(--border-accent)',
          background: 'var(--info-bg)',
          color: 'var(--accent)',
          fontSize: 12,
          fontWeight: 700,
          letterSpacing: '0.08em',
          textTransform: 'uppercase',
        }}
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>
        </svg>
        Milestone {milestone}
      </div>

      <h1
        style={{
          fontSize: 24,
          fontWeight: 700,
          color: 'var(--text-primary)',
          margin: 0,
          letterSpacing: '-0.02em',
        }}
      >
        {hub}
      </h1>

      <p
        style={{
          fontSize: 14,
          color: 'var(--text-muted)',
          margin: 0,
          lineHeight: 1.6,
        }}
      >
        {description}
      </p>

      {/* Architecture preview card */}
      <div
        style={{
          marginTop: 8,
          padding: '16px 20px',
          borderRadius: 'var(--radius-lg)',
          border: '1px solid var(--border-subtle)',
          background: 'var(--bg-panel)',
          width: '100%',
          textAlign: 'left',
        }}
      >
        <p
          style={{
            margin: 0,
            fontSize: 12,
            color: 'var(--text-muted)',
            lineHeight: 1.5,
          }}
        >
          <strong style={{ color: 'var(--text-secondary)', display: 'block', marginBottom: 6 }}>
            Architectural Status
          </strong>
          Planned in Milestone {milestone}. This hub is not yet implemented — the placeholder is intentional to prevent misleading non-functional controls.
          Current phase: <strong style={{ color: 'var(--accent)' }}>M1 — Foundation</strong>.
        </p>
      </div>
    </div>
  );
}
