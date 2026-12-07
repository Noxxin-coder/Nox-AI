/**
 * SovereignOnboardingModal.tsx — Zero-API 1-Click First-Run Sovereign Setup Wizard.
 *
 * Detects hardware readiness, recommends a commercial-safe Apache-2.0/MIT GGUF model,
 * supports 1-Click engine+model setup, local .gguf import, or continuing offline.
 * Strictly Arctic & Steel Blue design tokens. Zero direct DOM HTML injection.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  getSovereignCatalog,
  importSovereignModel,
  runSovereignSetup,
  startSovereignModel,
  type SovereignCatalogEntry,
  type SovereignOnboardingState,
} from '../lib/modelsApi';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { ErrorBanner } from './ui/ErrorBanner';

export interface SovereignOnboardingModalProps {
  isOpen: boolean;
  userId?: string;
  initialState: SovereignOnboardingState | null;
  onCompleted: () => void;
  onSkip: () => void;
}

function formatGb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'N/A';
  return `${(bytes / (1024 ** 3)).toFixed(1)} GB`;
}

export function SovereignOnboardingModal({
  isOpen,
  userId = 'desktop-user',
  initialState,
  onCompleted,
  onSkip,
}: SovereignOnboardingModalProps): React.ReactElement | null {
  const [catalog, setCatalog] = useState<SovereignCatalogEntry[]>([]);
  const [selectedCatalogId, setSelectedCatalogId] = useState<string>(
    initialState?.recommendedCatalogId ?? 'noxxin-core-3b-q4',
  );
  const [showImport, setShowImport] = useState(false);
  const [importPath, setImportPath] = useState('');
  const [importName, setImportName] = useState('');
  const [busyStage, setBusyStage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    if (initialState?.recommendedCatalogId) {
      setSelectedCatalogId(initialState.recommendedCatalogId);
    }
    let cancelled = false;
    void getSovereignCatalog(userId)
      .then((res) => {
        if (cancelled || !isMountedRef.current) return;
        setCatalog(Array.isArray(res?.models) ? res.models : []);
        if (!initialState?.recommendedCatalogId && res?.recommendationId) {
          setSelectedCatalogId(res.recommendationId);
        }
      })
      .catch(() => {
        // Non-fatal: fallback to recommendedCatalogId from initialState
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, userId, initialState]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busyStage) {
        onSkip();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, busyStage, onSkip]);

  const formatSetupError = (rawMessage: string, errorCode?: string, status?: number): string => {
    if (errorCode === 'BINARY_NOT_FOUND' || status === 424 || status === 503) {
      return `${rawMessage} — Place llama-server in Models & Hardware, import a local .gguf below, or choose "Use Offline Tools Only".`;
    }
    return rawMessage;
  };

  const handleOneClickSetup = useCallback(async () => {
    setBusyStage('Installing native engine & preparing Sovereign model...');
    setError(null);
    try {
      const result = await runSovereignSetup(userId, selectedCatalogId);
      if (!isMountedRef.current) return;
      if (!result.ok) {
        setError(formatSetupError(result.message || '1-Click Sovereign setup did not complete.', result.errorCode));
        return;
      }
      onCompleted();
    } catch (err) {
      if (!isMountedRef.current) return;
      const errObj = err as { code?: string; status?: number };
      const msg = err instanceof Error ? err.message : 'Sovereign setup failed.';
      setError(formatSetupError(msg, errObj.code, errObj.status));
    } finally {
      if (isMountedRef.current) setBusyStage(null);
    }
  }, [userId, selectedCatalogId, onCompleted]);

  const handleImportGguf = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importPath.trim()) return;
    setBusyStage('Importing custom .gguf model & booting Sovereign Engine...');
    setError(null);
    try {
      const { model } = await importSovereignModel(userId, importPath.trim(), importName.trim() || undefined);
      await startSovereignModel(userId, model.id);
      if (!isMountedRef.current) return;
      onCompleted();
    } catch (err) {
      if (!isMountedRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to import local .gguf model.');
    } finally {
      if (isMountedRef.current) setBusyStage(null);
    }
  }, [userId, importPath, importName, onCompleted]);

  if (!isOpen) return null;

  const selectedEntry = catalog.find((c) => c.id === selectedCatalogId);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="sovereign-onboarding-title"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 60,
        background: 'rgba(6, 12, 22, 0.72)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 580,
          background: 'var(--bg-elevated)',
          border: '1px solid var(--border-muted)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: '0 24px 60px rgba(0, 0, 0, 0.5)',
          padding: 24,
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
          color: 'var(--text-primary)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
              <Badge variant="info" size="sm">Sovereign First Run</Badge>
              <Badge variant="success" size="sm">Zero External API Keys</Badge>
            </div>
            <h2
              id="sovereign-onboarding-title"
              style={{ margin: 0, fontSize: 19, fontWeight: 700, letterSpacing: '-0.02em', color: 'var(--text-primary)' }}
            >
              NOXXIN AI — 1-Click Local Engine Setup
            </h2>
            <p style={{ margin: '6px 0 0', fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              Run private open-weights GGUF models completely offline on your PC.
              {initialState?.hardwareSummary ? ` Detected: ${initialState.hardwareSummary}.` : ''}
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={onSkip} aria-label="Close setup wizard">
            Close
          </Button>
        </div>

        {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

        <div
          style={{
            padding: 14,
            borderRadius: 'var(--radius-md)',
            border: '1px solid var(--border-subtle)',
            background: 'var(--bg-base)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 13, color: 'var(--text-primary)' }}>
              Recommended Sovereign Model
            </strong>
            <Badge variant="info" size="sm">
              {selectedEntry ? `${selectedEntry.license} · ${formatGb(selectedEntry.sizeBytes)}` : formatGb(initialState?.recommendedSizeBytes ?? 0)}
            </Badge>
          </div>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--text-muted)' }}>
            Choose Apache-2.0 / MIT GGUF Bundle
            <select
              aria-label="Sovereign catalog model"
              value={selectedCatalogId}
              onChange={(e) => setSelectedCatalogId(e.target.value)}
              disabled={Boolean(busyStage)}
              style={{
                padding: '8px 10px',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--border-muted)',
                background: 'var(--bg-panel)',
                color: 'var(--text-primary)',
                fontSize: 12.5,
              }}
            >
              {catalog.length > 0 ? (
                catalog.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name} ({entry.license}, {formatGb(entry.sizeBytes)})
                  </option>
                ))
              ) : (
                <option value={selectedCatalogId}>
                  {initialState?.recommendedModelName ?? selectedCatalogId}
                </option>
              )}
            </select>
          </label>

          {selectedEntry && (
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
              {selectedEntry.description}
            </div>
          )}

          {busyStage && (
            <div style={{ fontSize: 12, color: 'var(--accent)', fontFamily: 'var(--font-mono)' }}>
              {busyStage}
            </div>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 4 }}>
            <Button
              variant="primary"
              onClick={() => void handleOneClickSetup()}
              isLoading={Boolean(busyStage)}
            >
              Download &amp; Start (1-Click Setup)
            </Button>
            <Button
              variant="secondary"
              onClick={() => setShowImport((v) => !v)}
              isDisabled={Boolean(busyStage)}
            >
              {showImport ? 'Hide .gguf Import' : 'Import Local .gguf'}
            </Button>
          </div>
        </div>

        {showImport && (
          <form
            onSubmit={(e) => void handleImportGguf(e)}
            style={{
              padding: 14,
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--border-subtle)',
              background: 'var(--bg-base)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <strong style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>
              Import Existing Custom or Downloaded .gguf File
            </strong>
            <input
              type="text"
              aria-label="Local .gguf file path"
              value={importPath}
              onChange={(e) => setImportPath(e.target.value)}
              placeholder="C:\models\noxxin-core-v1-q4_k_m.gguf"
              style={{
                padding: '8px 10px',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--border-muted)',
                background: 'var(--bg-panel)',
                color: 'var(--text-primary)',
                fontSize: 12.5,
              }}
            />
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                aria-label="Custom model display name"
                value={importName}
                onChange={(e) => setImportName(e.target.value)}
                placeholder="Display name (optional)"
                style={{
                  flex: 1,
                  padding: '8px 10px',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--border-muted)',
                  background: 'var(--bg-panel)',
                  color: 'var(--text-primary)',
                  fontSize: 12.5,
                }}
              />
              <Button type="submit" variant="primary" isDisabled={!importPath.trim() || Boolean(busyStage)}>
                Import &amp; Launch
              </Button>
            </div>
          </form>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, paddingTop: 4 }}>
          <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            Offline Document Studio, Memory, and Hardware tools work even before installing a model.
          </span>
          <Button variant="ghost" size="sm" onClick={onSkip} isDisabled={Boolean(busyStage)}>
            Use Offline Tools Only
          </Button>
        </div>
      </div>
    </div>
  );
}

export default SovereignOnboardingModal;
