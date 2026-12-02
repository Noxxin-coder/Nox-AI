import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import SettingsView from '../components/SettingsView';
import type { DesktopSettings, SecretKey } from '../lib/tauriBridge';
import {
  setSecret,
  deleteSecret,
  restartSidecar,
  getSidecarStatus,
  hasSecret,
  saveSettings,
  exportDiagnostics,
} from '../lib/tauriBridge';

vi.mock('../lib/tauriBridge', () => ({
  setSecret: vi.fn(),
  deleteSecret: vi.fn(),
  restartSidecar: vi.fn(),
  getSidecarStatus: vi.fn(),
  hasSecret: vi.fn(),
  saveSettings: vi.fn(),
  exportDiagnostics: vi.fn(),
}));

const defaultSettings: DesktopSettings = {
  theme: 'dark',
  operatingMode: 'local',
  launchOnStartup: false,
  minimizeToTray: true,
  releaseChannel: 'stable',
};

const SECRET_KEYS: SecretKey[] = [
  'NOX_GEMINI_API_KEY',
  'NOX_ANTHROPIC_API_KEY',
  'NOX_PROVIDER_API_KEY',
  'NOX_PROVIDER_BASE_URL',
  'BRAVE_SEARCH_API_KEY',
  'TAVILY_API_KEY',
];

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(setSecret).mockResolvedValue({ ok: true, data: null });
  vi.mocked(deleteSecret).mockResolvedValue({ ok: true, data: null });
  vi.mocked(restartSidecar).mockResolvedValue({ ok: true, data: null });
  vi.mocked(getSidecarStatus).mockResolvedValue({
    ok: true,
    data: {
      state: 'healthy',
      port: 54321,
      skillsLoaded: 10,
      modulesReady: 8,
      pid: 1234,
      restartCount: 0,
      lastError: null,
    },
  });
  vi.mocked(hasSecret).mockResolvedValue({ ok: true, data: false });
  vi.mocked(saveSettings).mockResolvedValue({ ok: true, data: null });
  vi.mocked(exportDiagnostics).mockResolvedValue({
    ok: true,
    data: {
      filePath: 'C:\\Users\\test\\AppData\\NOXXIN AI\\diagnostics\\noxxin-diagnostics-1234567890.json',
      sizeBytes: 1024,
      redactedCount: 3,
      generatedAt: new Date().toISOString(),
    },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SettingsView', () => {
  it('renders without crashing', () => {
    const { container } = render(
      <SettingsView settings={defaultSettings} onSave={vi.fn()} onClose={vi.fn()} />
    );
    expect(container.firstChild).toBeTruthy();
  });

  it('renders all 6 provider secret keys', () => {
    render(
      <SettingsView settings={defaultSettings} onSave={vi.fn()} onClose={vi.fn()} />
    );
    for (const key of SECRET_KEYS) {
      const label = key.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });

  it('does not use innerHTML or dangerouslySetInnerHTML', () => {
    const { container } = render(
      <SettingsView settings={defaultSettings} onSave={vi.fn()} onClose={vi.fn()} />
    );
    const html = container.innerHTML;
    expect(html).not.toContain('dangerouslySetInnerHTML');
  });

  it('calls setSecret then restartSidecar on save, shows success states', async () => {
    const setSecretMock = vi.mocked(setSecret);
    const restartMock = vi.mocked(restartSidecar);
    setSecretMock.mockResolvedValueOnce({ ok: true, data: null });
    restartMock.mockResolvedValueOnce({ ok: true, data: null });

    render(
      <SettingsView settings={defaultSettings} onSave={vi.fn()} onClose={vi.fn()} />
    );

    // Click "Set Key" for NOX_GEMINI_API_KEY to reveal input
    const setButtons = screen.getAllByRole('button', { name: /set key/i });
    expect(setButtons.length).toBeGreaterThan(0);
    fireEvent.click(setButtons[0]);

    // Type into the password input
    const input = screen.getByPlaceholderText(/paste your api key/i);
    fireEvent.change(input, { target: { value: 'test-secret-value-123' } });

    // Click Save (within the same secret row as the input)
    const saveButton = input.parentElement?.querySelector('button');
    expect(saveButton).toBeTruthy();
    fireEvent.click(saveButton!);

    // Should show loading state
    await waitFor(() => {
      expect(setSecretMock).toHaveBeenCalledWith('NOX_GEMINI_API_KEY', 'test-secret-value-123');
    });

    // Should call restartSidecar after setSecret
    await waitFor(() => {
      expect(restartMock).toHaveBeenCalled();
    });

    // Should show success message
    await waitFor(() => {
      expect(screen.getByText(/key saved & sidecar reloaded/i)).toBeInTheDocument();
    });
  });

  it('shows error state when setSecret fails', async () => {
    vi.mocked(setSecret).mockResolvedValueOnce({
      ok: false,
      error: { code: 'keyring_error', message: 'Keyring backend unavailable' },
    });

    const { container } = render(
      <SettingsView settings={defaultSettings} onSave={vi.fn()} onClose={vi.fn()} />
    );

    const setButtons = screen.getAllByRole('button', { name: /set key/i });
    fireEvent.click(setButtons[0]);

    const input = screen.getByPlaceholderText(/paste your api key/i);
    fireEvent.change(input, { target: { value: 'test-secret-value-123' } });

    const saveButton = input.parentElement?.querySelector('button');
    expect(saveButton).toBeTruthy();
    fireEvent.click(saveButton!);

    await waitFor(() => {
      expect(container.textContent).toContain('Keyring backend unavailable');
    });
  });

  it('calls deleteSecret then restartSidecar on delete', async () => {
    const deleteMock = vi.mocked(deleteSecret);
    const restartMock = vi.mocked(restartSidecar);
    deleteMock.mockResolvedValueOnce({ ok: true, data: null });
    restartMock.mockResolvedValueOnce({ ok: true, data: null });

    // First mark the key as present
    vi.mocked(hasSecret).mockResolvedValueOnce({ ok: true, data: true });

    render(
      <SettingsView settings={defaultSettings} onSave={vi.fn()} onClose={vi.fn()} />
    );

    // Wait for hasSecret to resolve so "Delete" button shows
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /delete/i })).toBeInTheDocument();
    });

    const deleteButtons = screen.getAllByRole('button', { name: /delete/i });
    fireEvent.click(deleteButtons[0]);

    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalled();
    });

    await waitFor(() => {
      expect(restartMock).toHaveBeenCalled();
    });

    await waitFor(() => {
      expect(screen.getByText(/key deleted & sidecar reloaded/i)).toBeInTheDocument();
    });
  });

  it('renders releaseChannel selector and persists selection via saveSettings', async () => {
    const saveMock = vi.mocked(saveSettings);
    saveMock.mockResolvedValueOnce({ ok: true, data: null });

    render(
      <SettingsView settings={defaultSettings} onSave={saveMock} onClose={vi.fn()} />
    );

    // Find and click Beta toggle
    const betaToggle = screen.getByRole('button', { name: /beta/i });
    expect(betaToggle).toBeInTheDocument();
    fireEvent.click(betaToggle);

    // Click Save Settings
    const saveButton = screen.getByRole('button', { name: /save settings/i });
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(saveMock).toHaveBeenCalledWith(
        expect.objectContaining({ releaseChannel: 'beta' }),
      );
    });
  });

  it('renders Export Redacted Diagnostics button and handles loading/success states', async () => {
    const exportMock = vi.mocked(exportDiagnostics);
    exportMock.mockResolvedValueOnce({
      ok: true,
      data: {
        filePath: '/tmp/noxxin-diagnostics-123.json',
        sizeBytes: 2048,
        redactedCount: 5,
        generatedAt: new Date().toISOString(),
      },
    });

    render(
      <SettingsView settings={defaultSettings} onSave={vi.fn()} onClose={vi.fn()} />
    );

    // Find and click Export button
    const exportButton = screen.getByRole('button', { name: /export redacted diagnostics/i });
    expect(exportButton).toBeInTheDocument();
    fireEvent.click(exportButton);

    // Should show loading state
    await waitFor(() => {
      expect(screen.getByText(/exporting/i)).toBeInTheDocument();
    });

    // Should call exportDiagnostics
    await waitFor(() => {
      expect(exportMock).toHaveBeenCalled();
    });

    // Should show success state with file path and redacted count
    await waitFor(() => {
      expect(screen.getByText(/diagnostics exported successfully/i)).toBeInTheDocument();
      expect(screen.getByText(/path:/i)).toBeInTheDocument();
      expect(screen.getByText(/redacted entries: 5/i)).toBeInTheDocument();
    });
  });

  it('handles exportDiagnostics error state', async () => {
    vi.mocked(exportDiagnostics).mockResolvedValueOnce({
      ok: false,
      error: { code: 'io_error', message: 'Failed to write diagnostics file' },
    });

    render(
      <SettingsView settings={defaultSettings} onSave={vi.fn()} onClose={vi.fn()} />
    );

    const exportButton = screen.getByRole('button', { name: /export redacted diagnostics/i });
    fireEvent.click(exportButton);

    await waitFor(() => {
      expect(screen.getByText(/export failed/i)).toBeInTheDocument();
      expect(screen.getByText(/failed to write diagnostics file/i)).toBeInTheDocument();
    });
  });

  it('renders updater status badge', () => {
    render(
      <SettingsView settings={defaultSettings} onSave={vi.fn()} onClose={vi.fn()} />
    );
    expect(screen.getByText(/signed updates configured at release build/i)).toBeInTheDocument();
    expect(screen.getByText(/zero silent telemetry/i)).toBeInTheDocument();
  });
});
