import React, { useCallback, useState } from 'react';

export type ToastType = 'success' | 'error' | 'info';

export interface Toast {
  id: string;
  type: ToastType;
  title: string;
  message?: string;
  duration?: number;
  dismissible?: boolean;
  createdAt: number;
}

interface ToastStackProps {
  position: 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';
  maxToasts?: number;
}

const typeConfig: Record<ToastType, { bg: string; text: string; border: string; dot: string }> = {
  success: { bg: 'var(--toast-success-bg)', text: 'var(--toast-success-text)', border: 'var(--success-border)', dot: 'var(--success)' },
  error:   { bg: 'var(--toast-error-bg)',   text: 'var(--toast-error-text)',   border: 'var(--error-border)',   dot: 'var(--error)' },
  info:    { bg: 'var(--toast-info-bg)',    text: 'var(--toast-info-text)',    border: 'var(--info-border)',    dot: 'var(--info)' },
};

const positionStyles: Record<ToastStackProps['position'], React.CSSProperties> = {
  'top-right':    { top: 16, right: 16 },
  'top-left':     { top: 16, left: 16 },
  'bottom-right': { bottom: 16, right: 16 },
  'bottom-left':  { bottom: 16, left: 16 },
};

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const addToast = useCallback((toast: Omit<Toast, 'id' | 'createdAt'>) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const entry: Toast = { ...toast, id, createdAt: Date.now(), duration: toast.duration ?? 4000, dismissible: toast.dismissible ?? true };
    setToasts((prev) => [entry, ...prev]);
    return id;
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const dismissAll = useCallback(() => {
    setToasts([]);
  }, []);

  return { toasts, addToast, dismissToast, dismissAll };
}

export function ToastStack({
  position = 'top-right',
  maxToasts = 5,
}: ToastStackProps): React.ReactElement {
  const { toasts, dismissToast } = useToasts();

  const visible = toasts.slice(0, maxToasts);

  return (
    <div
      style={{
        position: 'fixed',
        ...positionStyles[position],
        zIndex: 9999,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        pointerEvents: 'none',
      }}
    >
      {visible.map((toast) => {
        const cfg = typeConfig[toast.type];
        const elapsed = Date.now() - toast.createdAt;
        const remaining = Math.max(0, (toast.duration ?? 4000) - elapsed);
        const showProgress = remaining > 0;

        return (
          <div
            key={toast.id}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '10px 14px',
              borderRadius: 'var(--radius-md)',
              border: `1px solid ${cfg.border}`,
              background: cfg.bg,
              color: cfg.text,
              fontSize: 12,
              lineHeight: 1.5,
              minWidth: 260,
              maxWidth: 400,
              boxShadow: 'var(--toast-shadow)',
              pointerEvents: 'auto',
              animation: 'slideIn 180ms ease-out',
            }}
          >
            <span
              style={{
                width: 10, height: 10, borderRadius: '50%', background: cfg.dot, flexShrink: 0,
              }}
              aria-hidden="true"
            />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 12, marginBottom: 2 }}>{toast.title}</div>
              {toast.message && <div style={{ fontSize: 11, opacity: 0.9 }}>{toast.message}</div>}
            </div>
            {toast.dismissible && (
              <button
                onClick={() => dismissToast(toast.id)}
                aria-label="Dismiss"
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: cfg.text,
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
            {showProgress && (
              <div
                style={{
                  position: 'absolute',
                  bottom: 0,
                  left: 0,
                  height: 3,
                  borderRadius: '0 0 var(--radius-md) var(--radius-md)',
                  background: cfg.dot,
                  width: `${(remaining / (toast.duration ?? 4000)) * 100}%`,
                  transition: 'width linear',
                }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
