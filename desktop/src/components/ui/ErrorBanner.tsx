import React from 'react';

export interface ErrorBannerProps extends React.HTMLAttributes<HTMLDivElement> {
  message: string;
  code?: string;
  dismissible?: boolean;
  onDismiss?: () => void;
}

export function ErrorBanner({
  message,
  code,
  dismissible = true,
  onDismiss,
  className,
  style,
  ...props
}: ErrorBannerProps): React.ReactElement {
  return (
    <div
      role="alert"
      aria-live="polite"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        padding: '10px 14px',
        borderRadius: 'var(--radius-md)',
        border: '1px solid var(--error-border)',
        background: 'var(--error-bg)',
        color: 'var(--error)',
        fontSize: 12,
        lineHeight: 1.5,
        ...style,
      }}
      {...props}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
        <span
          style={{
            width: 16, height: 16, borderRadius: '50%', background: 'var(--error)', flexShrink: 0,
          }}
          aria-hidden="true"
        />
        <div style={{ minWidth: 0 }}>
          {code && (
            <span style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 2, display: 'block' }}>
              {code}
            </span>
          )}
          <span style={{ fontSize: 12 }}>{message}</span>
        </div>
      </div>
      {dismissible && (
        <button
          onClick={onDismiss}
          aria-label="Dismiss error"
          style={{
            background: 'transparent',
            border: 'none',
            color: 'var(--error)',
            cursor: 'pointer',
            padding: 4,
            borderRadius: 'var(--radius-sm)',
            fontSize: 14,
            lineHeight: 1,
            flexShrink: 0,
          }}
        >
          ✕
        </button>
      )}
    </div>
  );
}
