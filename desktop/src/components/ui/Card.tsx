import React from 'react';

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  title?: string;
  subtitle?: string;
  loading?: boolean;
  action?: React.ReactNode;
  wide?: boolean;
  padded?: boolean;
}

export function Card({
  title,
  subtitle,
  loading,
  action,
  wide,
  padded = true,
  children,
  className,
  style,
  ...props
}: CardProps): React.ReactElement {
  return (
    <div
      style={{
        background: 'var(--bg-panel)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-lg)',
        padding: padded ? '16px 18px' : 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        ...(wide ? { width: '100%' } : {}),
        ...style,
      }}
      {...props}
    >
      {title || subtitle || action ? (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div>
            {title && (
              <h2
                style={{
                  margin: 0,
                  fontSize: 12,
                  fontWeight: 700,
                  color: 'var(--text-muted)',
                  textTransform: 'uppercase',
                  letterSpacing: '0.07em',
                }}
              >
                {title}
              </h2>
            )}
            {subtitle && (
              <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)' }}>{subtitle}</p>
            )}
          </div>
          {action}
        </div>
      ) : null}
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
