import React from 'react';

export type BadgeVariant = 'default' | 'success' | 'warning' | 'error' | 'info' | 'muted';

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
  size?: 'sm' | 'md';
}

const variantStyles: Record<BadgeVariant, React.CSSProperties> = {
  default: { background: 'var(--bg-elevated)', color: 'var(--text-primary)', border: '1px solid var(--border-muted)' },
  success: { background: 'var(--success-bg)', color: 'var(--success)', border: '1px solid var(--success-border)' },
  warning: { background: 'var(--warning-bg)', color: 'var(--warning)', border: '1px solid var(--warning-border)' },
  error:   { background: 'var(--error-bg)',   color: 'var(--error)',   border: '1px solid var(--error-border)' },
  info:    { background: 'var(--info-bg)',    color: 'var(--info)',    border: '1px solid var(--info-border)' },
  muted:   { background: 'var(--bg-hover)',   color: 'var(--text-muted)', border: '1px solid var(--border-subtle)' },
};

const sizeStyles: Record<'sm' | 'md', React.CSSProperties> = {
  sm: { padding: '1px 6px', fontSize: 10, minHeight: 18 },
  md: { padding: '2px 8px', fontSize: 11, minHeight: 22 },
};

export function Badge({
  variant = 'default',
  size = 'md',
  children,
  className,
  style,
  ...props
}: BadgeProps): React.ReactElement {
  return (
    <span
      style={{
        ...variantStyles[variant],
        ...sizeStyles[size],
        borderRadius: 'var(--radius-pill)',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 4,
        fontWeight: 600,
        letterSpacing: '0.02em',
        textTransform: 'uppercase',
        ...style,
      }}
      {...props}
    >
      {children}
    </span>
  );
}
