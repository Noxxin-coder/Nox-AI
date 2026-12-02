import React from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'success';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: 'sm' | 'md' | 'lg';
  isLoading?: boolean;
  isDisabled?: boolean;
}

const variantStyles: Record<ButtonVariant, React.CSSProperties> = {
  primary: {
    background: 'var(--accent)',
    color: '#FFFFFF',
    border: '1px solid var(--accent-active)',
  },
  secondary: {
    background: 'var(--bg-elevated)',
    color: 'var(--text-primary)',
    border: '1px solid var(--border-muted)',
  },
  ghost: {
    background: 'transparent',
    color: 'var(--text-secondary)',
    border: '1px solid transparent',
  },
  danger: {
    background: 'var(--error)',
    color: '#FFFFFF',
    border: '1px solid var(--error-border)',
  },
  success: {
    background: 'var(--success)',
    color: '#FFFFFF',
    border: '1px solid var(--success-border)',
  },
};

const sizeStyles: Record<'sm' | 'md' | 'lg', React.CSSProperties> = {
  sm: { padding: '4px 10px', fontSize: 12, minHeight: 28 },
  md: { padding: '8px 16px', fontSize: 13, minHeight: 36 },
  lg: { padding: '10px 20px', fontSize: 14, minHeight: 44 },
};

export function Button({
  variant = 'primary',
  size = 'md',
  isLoading = false,
  isDisabled = false,
  children,
  className,
  style,
  ...props
}: ButtonProps): React.ReactElement {
  const disabled = isDisabled || isLoading;
  return (
    <button
      disabled={disabled}
      aria-disabled={disabled || undefined}
      aria-busy={isLoading || undefined}
      style={{
        ...variantStyles[variant],
        ...sizeStyles[size],
        borderRadius: 'var(--radius-md)',
        cursor: disabled ? 'not-allowed' : 'pointer',
        fontWeight: 600,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        transition: 'background var(--transition-fast), border-color var(--transition-fast), color var(--transition-fast)',
        ...style,
      }}
      {...props}
    >
      {isLoading && (
        <span className="skeleton" style={{ width: 14, height: 14, display: 'inline-block' }} aria-hidden="true" />
      )}
      {children}
    </button>
  );
}
