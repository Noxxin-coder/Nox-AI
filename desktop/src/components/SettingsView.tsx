import React, { useCallback, useEffect, useState } from 'react';
import type { DesktopSettings, SecretKey } from '../lib/tauriBridge';
import { deleteSecret, getSidecarStatus, hasSecret, restartSidecar, saveSettings, setSecret } from '../lib/tauriBridge';

const SECRET_KEYS: SecretKey[] = [
  'NOX_GEMINI_API_KEY',
  'NOX_ANTHROPIC_API_KEY',
  'NOX_PROVIDER_API_KEY',
  'NOX_PROVIDER_BASE_URL',
  'BRAVE_SEARCH_API_KEY',
  'TAVILY_API_KEY',
];

interface SettingsViewProps {
  settings: DesktopSettings;
  onSave: (s: DesktopSettings) => void;
  onClose: () => void;
}

export default function SettingsView({ settings, onSave, onClose }: SettingsViewProps): React.ReactElement {
  const [draft, setDraft] = useState<DesktopSettings>({ ...settings });
  const [saved, setSaved] = useState(false);
  const [secretPresence, setSecretPresence] = useState<Record<SecretKey, boolean>>({} as Record<SecretKey, boolean>);
  const [secretInputs, setSecretInputs] = useState<Record<SecretKey, string>>({} as Record<SecretKey, string>);
  const [secretBusy, setSecretBusy] = useState<Record<SecretKey, boolean>>({} as Record<SecretKey, boolean>);
  const [secretMsg, setSecretMsg] = useState<Record<SecretKey, { type: 'ok' | 'err'; text: string }>>({} as Record<SecretKey, { type: 'ok' | 'err'; text: string }>);

  // Load which secrets are present on mount
  useEffect(() => {
    void Promise.all(
      SECRET_KEYS.map(async (k) => {
        const r = await hasSecret(k);
        return [k, r.ok ? r.data : false] as [SecretKey, boolean];
      })
    ).then((entries) => {
      setSecretPresence(Object.fromEntries(entries) as Record<SecretKey, boolean>);
    });
  }, []);

  const handleSave = useCallback(() => {
    onSave(draft);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }, [draft, onSave]);

  const handleSetSecret = useCallback(async (key: SecretKey) => {
    const val = secretInputs[key];
    if (!val?.trim()) return;
    setSecretBusy((b) => ({ ...b, [key]: true }));
    const r = await setSecret(key, val.trim());
    setSecretBusy((b) => ({ ...b, [key]: false }));
    if (r.ok) {
      setSecretPresence((p) => ({ ...p, [key]: true }));
      setSecretInputs((i) => ({ ...i, [key]: '' }));
      setSecretMsg((m) => ({ ...m, [key]: { type: 'ok', text: 'Saved to OS Keyring.' } }));
      // Restart sidecar to pick up new keys
      await restartSidecar();
    } else {
      setSecretMsg((m) => ({ ...m, [key]: { type: 'err', text: r.error.message } }));
    }
    setTimeout(() => setSecretMsg((m) => { const n = { ...m }; delete (n as Partial<typeof m>)[key]; return n; }), 3000);
  }, [secretInputs]);

  const handleDeleteSecret = useCallback(async (key: SecretKey) => {
    setSecretBusy((b) => ({ ...b, [key]: true }));
    const r = await deleteSecret(key);
    setSecretBusy((b) => ({ ...b, [key]: false }));
    if (r.ok) {
      setSecretPresence((p) => ({ ...p, [key]: false }));
      setSecretMsg((m) => ({ ...m, [key]: { type: 'ok', text: 'Deleted from OS Keyring.' } }));
      await restartSidecar();
    } else {
      setSecretMsg((m) => ({ ...m, [key]: { type: 'err', text: r.error.message } }));
    }
    setTimeout(() => setSecretMsg((m) => { const n = { ...m }; delete (n as Partial<typeof m>)[key]; return n; }), 3000);
  }, []);

  return (
    <div style={{ maxWidth: 680, margin: '0 auto' }}>
      {/* Header */}
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 28, gap: 16 }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 700, margin: '0 0 4px', letterSpacing: '-0.02em', color: 'var(--text-primary)' }}>
            Settings
          </h1>
          <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 13 }}>
            Desktop configuration, provider keys & sidecar control
          </p>
        </div>
        <button onClick={onClose} aria-label="Close settings" style={{ ...ghostButtonStyle() }}>
          ✕ Close
        </button>
      </header>

      {/* General settings */}
      <Section title="General">
        <Field label="Operating Mode" description="Controls which AI providers the sidecar uses by default.">
          <div style={{ display: 'flex', gap: 8 }}>
            {(['local', 'hybrid', 'cloud'] as const).map((m) => (
              <ToggleButton
                key={m}
                label={m.charAt(0).toUpperCase() + m.slice(1)}
                active={draft.operatingMode === m}
                onClick={() => setDraft((d) => ({ ...d, operatingMode: m }))}
              />
            ))}
          </div>
        </Field>

        <Field label="Theme" description="Visual appearance of the desktop shell.">
          <div style={{ display: 'flex', gap: 8 }}>
            {(['dark', 'light'] as const).map((t) => (
              <ToggleButton
                key={t}
                label={t.charAt(0).toUpperCase() + t.slice(1)}
                active={draft.theme === t}
                onClick={() => setDraft((d) => ({ ...d, theme: t }))}
              />
            ))}
          </div>
        </Field>

        <Field label="Launch on Startup" description="Start NOXXIN AI Desktop automatically on login.">
          <Switch
            checked={draft.launchOnStartup}
            onChange={(v) => setDraft((d) => ({ ...d, launchOnStartup: v }))}
            label="Launch on startup"
          />
        </Field>

        <Field label="Minimize to Tray" description="Keep app running in the system tray when window is closed.">
          <Switch
            checked={draft.minimizeToTray}
            onChange={(v) => setDraft((d) => ({ ...d, minimizeToTray: v }))}
            label="Minimize to tray"
          />
        </Field>

        <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
          <button
            onClick={handleSave}
            style={{
              padding: '8px 20px',
              borderRadius: 'var(--radius-md)',
              border: 'none',
              background: 'var(--accent)',
              color: 'var(--text-primary)',
              fontWeight: 600,
              fontSize: 13,
              cursor: 'pointer',
            }}
          >
            {saved ? '✓ Saved' : 'Save Settings'}
          </button>
        </div>
      </Section>

      {/* Provider API Keys */}
      <Section
        title="Provider API Keys"
        description="Keys are stored securely in the OS Keyring (Windows Credential Manager / macOS Keychain / Linux Secret Service). They are NEVER echoed back to this interface."
      >
        {SECRET_KEYS.map((key) => (
          <SecretRow
            key={key}
            secretKey={key}
            isPresent={!!secretPresence[key]}
            value={secretInputs[key] ?? ''}
            busy={!!secretBusy[key]}
            message={secretMsg[key]}
            onChange={(v) => setSecretInputs((i) => ({ ...i, [key]: v }))}
            onSet={() => { void handleSetSecret(key); }}
            onDelete={() => { void handleDeleteSecret(key); }}
          />
        ))}
      </Section>

      {/* Sidecar control */}
      <Section title="Sidecar Control" description="Manage the local Nox-AI Node.js intelligence server.">
        <SidecarControl />
      </Section>
    </div>
  );
}

/* ── Sub-components ──────────────────────────────────────────── */

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }): React.ReactElement {
  return (
    <section style={{ marginBottom: 32 }}>
      <div style={{ marginBottom: 16 }}>
        <h2 style={{ margin: '0 0 4px', fontSize: 14, fontWeight: 700, color: 'var(--text-secondary)' }}>{title}</h2>
        {description && <p style={{ margin: 0, fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5 }}>{description}</p>}
      </div>
      <div style={{
        background: 'var(--bg-panel)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-lg)',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        gap: 1,
      }}>
        {children}
      </div>
    </section>
  );
}

function Field({ label, description, children }: { label: string; description?: string; children: React.ReactNode }): React.ReactElement {
  return (
    <div style={{
      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16,
      padding: '14px 18px', background: 'var(--bg-panel)', borderBottom: '1px solid var(--border-subtle)',
    }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)' }}>{label}</div>
        {description && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{description}</div>}
      </div>
      <div style={{ flexShrink: 0 }}>{children}</div>
    </div>
  );
}

function ToggleButton({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }): React.ReactElement {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      style={{
        padding: '6px 14px', borderRadius: 'var(--radius-md)',
        border: active ? '1px solid var(--accent)' : '1px solid var(--border-muted)',
        background: active ? 'var(--accent-muted)' : 'transparent',
        color: active ? 'var(--accent)' : 'var(--text-muted)',
        fontWeight: active ? 700 : 400, fontSize: 13, cursor: 'pointer',
        transition: 'all var(--transition-fast)',
      }}
    >
      {label}
    </button>
  );
}

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }): React.ReactElement {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      style={{
        width: 44, height: 24, borderRadius: 12, border: 'none',
        background: checked ? 'var(--accent)' : 'var(--bg-elevated)',
        position: 'relative', cursor: 'pointer', flexShrink: 0,
        transition: 'background var(--transition-base)',
      }}
    >
      <span style={{
        display: 'block', width: 18, height: 18, borderRadius: '50%', background: 'var(--text-primary)',
        position: 'absolute', top: 3, left: checked ? 23 : 3,
        transition: 'left var(--transition-base)',
        boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
      }} />
    </button>
  );
}

interface SecretRowProps {
  secretKey: SecretKey;
  isPresent: boolean;
  value: string;
  busy: boolean;
  message?: { type: 'ok' | 'err'; text: string };
  onChange: (v: string) => void;
  onSet: () => void;
  onDelete: () => void;
}

function SecretRow({ secretKey, isPresent, value, busy, message, onChange, onSet, onDelete }: SecretRowProps): React.ReactElement {
  const [showInput, setShowInput] = useState(false);
  const keyLabel = secretKey.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

  return (
    <div style={{ padding: '14px 18px', background: 'var(--bg-panel)', borderBottom: '1px solid var(--border-subtle)' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div>
          <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)' }}>{keyLabel}</span>
          <span style={{ marginLeft: 8, fontSize: 11, color: isPresent ? 'var(--success)' : 'var(--text-muted)', fontWeight: isPresent ? 600 : 400 }}>
            {isPresent ? '● Set in OS Keyring' : '○ Not configured'}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          {isPresent && (
            <button onClick={onDelete} disabled={busy} aria-label={`Delete ${keyLabel}`} style={ghostButtonStyle(busy)}>
              {busy ? '…' : 'Delete'}
            </button>
          )}
          <button onClick={() => setShowInput((v) => !v)} aria-expanded={showInput} style={ghostButtonStyle(false)}>
            {showInput ? 'Cancel' : isPresent ? 'Update' : 'Set Key'}
          </button>
        </div>
      </div>
      {showInput && (
        <div style={{ marginTop: 10, display: 'flex', gap: 8 }}>
          <input
            type="password"
            value={value}
            onChange={(e) => onChange(e.currentTarget.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') onSet(); }}
            placeholder="Paste your API key…"
            aria-label={`Enter ${keyLabel}`}
            autoComplete="off"
            spellCheck={false}
            style={{
              flex: 1, padding: '7px 10px',
              borderRadius: 'var(--radius-md)', border: '1px solid var(--border-muted)',
              background: 'var(--bg-elevated)', color: 'var(--text-primary)',
              fontSize: 13, outline: 'none',
            }}
          />
          <button
            onClick={onSet}
            disabled={busy || !value.trim()}
            style={{
              padding: '7px 16px', borderRadius: 'var(--radius-md)', border: 'none',
              background: 'var(--accent)', color: '#fff', fontWeight: 600, fontSize: 13,
              cursor: busy || !value.trim() ? 'not-allowed' : 'pointer',
              opacity: busy || !value.trim() ? 0.5 : 1,
            }}
          >
            {busy ? '…' : 'Save'}
          </button>
        </div>
      )}
      {message && (
        <p style={{ margin: '6px 0 0', fontSize: 12, color: message.type === 'ok' ? 'var(--success)' : 'var(--error)' }}>
          {message.text}
        </p>
      )}
    </div>
  );
}

function SidecarControl(): React.ReactElement {
  const [status, setStatus] = useState<string>('Loading…');
  const [restarting, setRestarting] = useState(false);

  useEffect(() => {
    getSidecarStatus().then((r) => {
      setStatus(r.ok ? r.data.state : 'unavailable');
    });
  }, []);

  const handleRestart = useCallback(async () => {
    setRestarting(true);
    await restartSidecar();
    const r = await getSidecarStatus();
    setStatus(r.ok ? r.data.state : 'unavailable');
    setRestarting(false);
  }, []);

  return (
    <div style={{ padding: '14px 18px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
      <div>
        <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)' }}>AI Sidecar State</span>
        <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--text-muted)' }}>{status}</span>
      </div>
      <button onClick={() => { void handleRestart(); }} disabled={restarting} style={ghostButtonStyle(restarting)}>
        {restarting ? 'Restarting…' : '↻ Restart Sidecar'}
      </button>
    </div>
  );
}

function ghostButtonStyle(disabled = false): React.CSSProperties {
  return {
    padding: '6px 12px', borderRadius: 'var(--radius-md)',
    border: '1px solid var(--border-muted)',
    background: 'transparent', color: disabled ? 'var(--text-disabled)' : 'var(--text-secondary)',
    fontSize: 12, fontWeight: 500, cursor: disabled ? 'not-allowed' : 'pointer',
    transition: 'background var(--transition-fast)',
  };
}
