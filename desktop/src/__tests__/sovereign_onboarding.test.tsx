/**
 * sovereign_onboarding.test.tsx — First-run 1-Click Sovereign Onboarding Wizard & App lifecycle tests.
 */

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { SovereignOnboardingModal } from '../components/SovereignOnboardingModal';
import App from '../App';

const mockGetSovereignOnboarding = vi.fn();
const mockGetSovereignCatalog = vi.fn();
const mockRunSovereignSetup = vi.fn();
const mockImportSovereignModel = vi.fn();
const mockStartSovereignModel = vi.fn();

vi.mock('../lib/modelsApi', () => ({
  getHardwareProfile: vi.fn().mockResolvedValue({
    profile: {
      platform: 'win32',
      arch: 'x64',
      cpuModel: 'Test CPU',
      cpuCores: 8,
      totalRamMb: 16384,
      freeRamMb: 8192,
      freeDiskMb: 100000,
      gpus: [],
      accelerationBackend: 'cpu',
      detectedAt: new Date().toISOString(),
    },
  }),
  getModelRecommendations: vi.fn().mockResolvedValue({ profile: null, contextLength: 8192, recommendations: [] }),
  getLocalRuntimes: vi.fn().mockResolvedValue({
    ollama: { kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', available: false, models: [], loadedModels: [] },
    llamaCpp: { kind: 'llama.cpp', baseUrl: 'http://127.0.0.1:8080', available: false, models: [], loadedModels: [] },
  }),
  unloadModel: vi.fn(),
  benchmarkModel: vi.fn(),
  getFinOpsSummary: vi.fn().mockResolvedValue({
    userId: 'desktop-user',
    todayUsd: 0,
    monthUsd: 0,
    todayTokensIn: 0,
    todayTokensOut: 0,
    monthTokensIn: 0,
    monthTokensOut: 0,
    avgLatencyMs: 0,
    byProvider: [],
    budget: { dailyUsdLimit: 10, monthlyUsdLimit: 100 },
  }),
  setFinOpsBudget: vi.fn(),
  getSovereignStatus: vi.fn().mockResolvedValue({
    engine: { running: false, modelId: null, port: null, baseUrl: null, pid: null, binaryAvailable: false, lastActiveModelId: null, error: null },
    binaries: {},
    embeddings: { id: 'noxxin-embeddings', model: 'noxxin-embed-nomic', configured: false },
    cloud: { configured: false, model: 'noxxin-core-cloud', endpointHost: null },
    installedModels: [],
  }),
  getSovereignOnboarding: (...a: unknown[]) => mockGetSovereignOnboarding(...a),
  getSovereignCatalog: (...a: unknown[]) => mockGetSovereignCatalog(...a),
  runSovereignSetup: (...a: unknown[]) => mockRunSovereignSetup(...a),
  downloadSovereignBinary: vi.fn(),
  downloadSovereignModel: vi.fn(),
  importSovereignModel: (...a: unknown[]) => mockImportSovereignModel(...a),
  startSovereignModel: (...a: unknown[]) => mockStartSovereignModel(...a),
  stopSovereignEngine: vi.fn(),
  deleteSovereignModel: vi.fn(),
}));

const defaultOnboardingState = {
  needsSetup: true,
  hasBinary: false,
  installedModelCount: 0,
  activeModelId: null,
  lastActiveModelId: null,
  recommendedCatalogId: 'noxxin-core-3b-q4',
  recommendedModelName: 'NOXXIN Core 3B (Qwen2.5-3B Q4_K_M)',
  recommendedSizeBytes: 2_100_000_000,
  hardwareSummary: '8 CPU cores · 16 GB RAM (CPU)',
};

const sampleCatalog = [
  {
    id: 'noxxin-core-3b-q4',
    name: 'NOXXIN Core 3B (Qwen2.5-3B Q4_K_M)',
    repo: 'Qwen/Qwen2.5-3B-Instruct-GGUF',
    filename: 'qwen2.5-3b-instruct-q4_k_m.gguf',
    downloadUrl: 'https://huggingface.co/example/3b.gguf',
    license: 'Apache-2.0',
    commercialAllowed: true,
    sizeBytes: 2_100_000_000,
    minRamMb: 4096,
    minVramMb: 3072,
    quantization: 'Q4_K_M',
    roles: ['chat'],
    description: 'Fast Apache-2.0 model.',
  },
  {
    id: 'noxxin-core-7b-q4',
    name: 'NOXXIN Core 7B (Qwen2.5-7B Q4_K_M)',
    repo: 'Qwen/Qwen2.5-7B-Instruct-GGUF',
    filename: 'qwen2.5-7b-instruct-q4_k_m.gguf',
    downloadUrl: 'https://huggingface.co/example/7b.gguf',
    license: 'Apache-2.0',
    commercialAllowed: true,
    sizeBytes: 4_700_000_000,
    minRamMb: 8192,
    minVramMb: 6144,
    quantization: 'Q4_K_M',
    roles: ['chat', 'coding'],
    description: 'Balanced 7B model.',
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  mockGetSovereignOnboarding.mockResolvedValue(defaultOnboardingState);
  mockGetSovereignCatalog.mockResolvedValue({ models: sampleCatalog, recommendationId: 'noxxin-core-3b-q4' });
  mockRunSovereignSetup.mockResolvedValue({ ok: true, modelId: 'noxxin-core-3b-q4', message: 'Sovereign Engine running.' });
  mockImportSovereignModel.mockResolvedValue({ model: { id: 'custom-gguf', name: 'Custom GGUF' } });
  mockStartSovereignModel.mockResolvedValue({ status: { running: true, modelId: 'custom-gguf' } });
});

describe('SovereignOnboardingModal', () => {
  it('does not render when isOpen is false', () => {
    render(
      <SovereignOnboardingModal
        isOpen={false}
        initialState={defaultOnboardingState}
        onCompleted={vi.fn()}
        onSkip={vi.fn()}
      />,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('renders hardware summary, license badges, and recommended catalog options', async () => {
    render(
      <SovereignOnboardingModal
        isOpen={true}
        initialState={defaultOnboardingState}
        onCompleted={vi.fn()}
        onSkip={vi.fn()}
      />,
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(/Zero External API Keys/i)).toBeInTheDocument();
    expect(screen.getByText(/8 CPU cores/i)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByLabelText(/Sovereign catalog model/i)).toHaveValue('noxxin-core-3b-q4');
    });
  });

  it('allows switching catalog model and executing 1-Click Setup', async () => {
    const onCompleted = vi.fn();
    render(
      <SovereignOnboardingModal
        isOpen={true}
        initialState={defaultOnboardingState}
        onCompleted={onCompleted}
        onSkip={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Sovereign catalog model/i)).toBeInTheDocument();
    });
    fireEvent.change(screen.getByLabelText(/Sovereign catalog model/i), { target: { value: 'noxxin-core-7b-q4' } });
    fireEvent.click(screen.getByRole('button', { name: /Download & Start \(1-Click Setup\)/i }));

    await waitFor(() => {
      expect(mockRunSovereignSetup).toHaveBeenCalledWith('desktop-user', 'noxxin-core-7b-q4');
      expect(onCompleted).toHaveBeenCalledTimes(1);
    });
  });

  it('surfaces error message cleanly when 1-Click Setup fails', async () => {
    mockRunSovereignSetup.mockResolvedValue({ ok: false, errorCode: 'BINARY_NOT_FOUND', message: 'Offline binary missing' });
    const onCompleted = vi.fn();
    render(
      <SovereignOnboardingModal
        isOpen={true}
        initialState={defaultOnboardingState}
        onCompleted={onCompleted}
        onSkip={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Download & Start \(1-Click Setup\)/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Offline binary missing');
    });
    expect(onCompleted).not.toHaveBeenCalled();
  });

  it('imports a custom local .gguf file and starts Sovereign Engine', async () => {
    const onCompleted = vi.fn();
    render(
      <SovereignOnboardingModal
        isOpen={true}
        initialState={defaultOnboardingState}
        onCompleted={onCompleted}
        onSkip={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Import Local \.gguf/i }));
    fireEvent.change(screen.getByLabelText(/Local \.gguf file path/i), { target: { value: 'C:\\models\\my-noxxin.gguf' } });
    fireEvent.change(screen.getByLabelText(/Custom model display name/i), { target: { value: 'My NOXXIN' } });
    fireEvent.click(screen.getByRole('button', { name: /Import & Launch/i }));

    await waitFor(() => {
      expect(mockImportSovereignModel).toHaveBeenCalledWith('desktop-user', 'C:\\models\\my-noxxin.gguf', 'My NOXXIN');
      expect(mockStartSovereignModel).toHaveBeenCalledWith('desktop-user', 'custom-gguf');
      expect(onCompleted).toHaveBeenCalled();
    });
  });

  it('calls onSkip when Use Offline Tools Only or Close is clicked', async () => {
    const onSkip = vi.fn();
    render(
      <SovereignOnboardingModal
        isOpen={true}
        initialState={defaultOnboardingState}
        onCompleted={vi.fn()}
        onSkip={onSkip}
      />,
    );
    await waitFor(() => {
      expect(mockGetSovereignCatalog).toHaveBeenCalled();
    });
    fireEvent.click(screen.getByRole('button', { name: /Use Offline Tools Only/i }));
    expect(onSkip).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /Close setup wizard/i }));
    expect(onSkip).toHaveBeenCalledTimes(2);
  });

  it('closes cleanly on Escape key press when idle', async () => {
    const onSkip = vi.fn();
    render(
      <SovereignOnboardingModal
        isOpen={true}
        initialState={defaultOnboardingState}
        onCompleted={vi.fn()}
        onSkip={onSkip}
      />,
    );
    await waitFor(() => {
      expect(mockGetSovereignCatalog).toHaveBeenCalled();
    });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onSkip).toHaveBeenCalledTimes(1);
  });

  it('surfaces error cleanly when importing a local .gguf fails', async () => {
    mockImportSovereignModel.mockRejectedValueOnce(new Error('Invalid GGUF magic header'));
    const onCompleted = vi.fn();
    render(
      <SovereignOnboardingModal
        isOpen={true}
        initialState={defaultOnboardingState}
        onCompleted={onCompleted}
        onSkip={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Import Local \.gguf/i }));
    fireEvent.change(screen.getByLabelText(/Local \.gguf file path/i), { target: { value: 'C:\\bad.gguf' } });
    fireEvent.click(screen.getByRole('button', { name: /Import & Launch/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Invalid GGUF magic header');
    });
    expect(onCompleted).not.toHaveBeenCalled();
  });

  it('auto-opens in App when needsSetup=true and persists skip flag across mounts', async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Use Offline Tools Only/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(window.localStorage.getItem('noxxin.onboarding.skipped')).toBe('1');
  });

  it('does not auto-open when previously skipped, and opens manually via button', async () => {
    window.localStorage.setItem('noxxin.onboarding.skipped', '1');
    render(<App />);
    await waitFor(() => {
      expect(mockGetSovereignOnboarding).toHaveBeenCalled();
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /1-Click Sovereign Setup Wizard/i }));
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
  });

  it('renders gracefully without crashing when initialState is null and catalog fetch fails', async () => {
    mockGetSovereignCatalog.mockRejectedValueOnce(new Error('Sidecar starting'));
    render(
      <SovereignOnboardingModal
        isOpen={true}
        initialState={null}
        onCompleted={vi.fn()}
        onSkip={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(screen.getByLabelText(/Sovereign catalog model/i)).toHaveValue('noxxin-core-3b-q4');
    });
  });

  it('contains zero innerHTML, dangerouslySetInnerHTML, or purple colors', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../components/SovereignOnboardingModal.tsx'), 'utf8');
    expect(src).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML/);
    expect(src.toLowerCase()).not.toMatch(/purple|violet|#[0-9a-f]*a855f7|#[0-9a-f]*7c3aed/);
  });
});
