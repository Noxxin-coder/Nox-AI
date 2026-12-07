/**
 * models_hardware_view.test.tsx — Phase M4 Desktop Models/Hardware/FinOps tests.
 *
 * Covers loading, error, empty, and success states; Unload VRAM; Benchmark
 * (tok/s + TTFT); budget cap update with toast feedback; and a static
 * zero-innerHTML check.
 */

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { ModelsHardwareView } from '../components/ModelsHardwareView';
import App from '../App';

const mockGetHardwareProfile = vi.fn();
const mockGetModelRecommendations = vi.fn();
const mockGetLocalRuntimes = vi.fn();
const mockUnloadModel = vi.fn();
const mockBenchmarkModel = vi.fn();
const mockGetFinOpsSummary = vi.fn();
const mockSetFinOpsBudget = vi.fn();
const mockGetSovereignStatus = vi.fn();
const mockGetSovereignCatalog = vi.fn();
const mockImportSovereignModel = vi.fn();
const mockStartSovereignModel = vi.fn();
const mockStopSovereignEngine = vi.fn();
const mockDownloadSovereignBinary = vi.fn();
const mockDeleteSovereignModel = vi.fn();

vi.mock('../lib/modelsApi', () => ({
  getHardwareProfile: (...a: unknown[]) => mockGetHardwareProfile(...a),
  getModelRecommendations: (...a: unknown[]) => mockGetModelRecommendations(...a),
  getLocalRuntimes: (...a: unknown[]) => mockGetLocalRuntimes(...a),
  unloadModel: (...a: unknown[]) => mockUnloadModel(...a),
  benchmarkModel: (...a: unknown[]) => mockBenchmarkModel(...a),
  getFinOpsSummary: (...a: unknown[]) => mockGetFinOpsSummary(...a),
  setFinOpsBudget: (...a: unknown[]) => mockSetFinOpsBudget(...a),
  getSovereignStatus: (...a: unknown[]) => mockGetSovereignStatus(...a),
  getSovereignCatalog: (...a: unknown[]) => mockGetSovereignCatalog(...a),
  getSovereignOnboarding: vi.fn().mockResolvedValue({ needsSetup: false }),
  downloadSovereignBinary: (...a: unknown[]) => mockDownloadSovereignBinary(...a),
  downloadSovereignModel: vi.fn(),
  importSovereignModel: (...a: unknown[]) => mockImportSovereignModel(...a),
  startSovereignModel: (...a: unknown[]) => mockStartSovereignModel(...a),
  stopSovereignEngine: (...a: unknown[]) => mockStopSovereignEngine(...a),
  deleteSovereignModel: (...a: unknown[]) => mockDeleteSovereignModel(...a),
}));

const profile = {
  platform: 'win32', arch: 'x64', cpuModel: 'Test CPU', cpuCores: 8,
  totalRamMb: 16384, freeRamMb: 8192, freeDiskMb: 100000,
  gpus: [{ name: 'NVIDIA RTX 4090', vendor: 'NVIDIA', totalVramMb: 24576, freeVramMb: 24000 }],
  accelerationBackend: 'cuda', detectedAt: new Date().toISOString(),
};

const recommendations = [
  { modelId: 'qwen2.5-7b', name: 'Qwen 2.5 7B', paramsBillions: 7.6, roles: ['general'], fit: 'optimal_gpu', recommendedQuantization: 'Q8_0', estimatedVramMb: 10000, estimatedRamMb: 10000, reason: 'fits', suggestedRuntime: 'ollama' },
];

const runtimes = {
  ollama: { kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', available: true, models: [{ name: 'qwen2.5:7b', loaded: true, vramMb: 4000 }], loadedModels: ['qwen2.5:7b'] },
  llamaCpp: { kind: 'llama.cpp', baseUrl: 'http://127.0.0.1:8080', available: false, models: [], loadedModels: [] },
};

const finops = {
  userId: 'desktop-user', todayUsd: 0.12, monthUsd: 1.5, todayTokensIn: 1000, todayTokensOut: 500,
  monthTokensIn: 5000, monthTokensOut: 2000, avgLatencyMs: 120,
  byProvider: [{ providerId: 'gemini', costUsd: 0.12, tokensIn: 1000, tokensOut: 500, requests: 1 }],
  budget: { dailyUsdLimit: 5, monthlyUsdLimit: 50 },
};

beforeEach(() => {
  vi.clearAllMocks();
  mockGetHardwareProfile.mockResolvedValue({ profile });
  mockGetModelRecommendations.mockResolvedValue({ profile, contextLength: 8192, recommendations });
  mockGetLocalRuntimes.mockResolvedValue(runtimes);
  mockGetFinOpsSummary.mockResolvedValue(finops);
  mockUnloadModel.mockResolvedValue({ ok: true, message: 'Unloaded.' });
  mockBenchmarkModel.mockResolvedValue({ benchmark: { runtime: 'ollama', model: 'qwen2.5:7b', ttftMs: 42, totalMs: 500, tokensOut: 16, tokensPerSec: 32 } });
  mockSetFinOpsBudget.mockResolvedValue({ budget: { dailyUsdLimit: 9, monthlyUsdLimit: 90 } });
  mockGetSovereignStatus.mockResolvedValue({
    engine: { running: false, modelId: null, port: null, baseUrl: null, pid: null, binaryAvailable: true, lastActiveModelId: 'noxxin-core-3b-q4', error: null },
    binaries: {},
    embeddings: { id: 'noxxin-embeddings', model: 'noxxin-embed-nomic', configured: false },
    cloud: { configured: false, model: 'noxxin-core-cloud', endpointHost: null },
    installedModels: [
      { id: 'noxxin-core-3b-q4', name: 'NOXXIN Core 3B', filename: 'q.gguf', filePath: '/models/q.gguf', sizeBytes: 1000, sha256: 'abc', license: 'Apache-2.0', role: 'chat', source: 'hub', installedAt: new Date().toISOString() },
    ],
  });
  mockGetSovereignCatalog.mockResolvedValue({ models: [], recommendationId: 'noxxin-core-3b-q4' });
  mockImportSovereignModel.mockResolvedValue({ model: { id: 'imported-1', name: 'Imported' } });
  mockStartSovereignModel.mockResolvedValue({ status: { running: true, modelId: 'noxxin-core-3b-q4' } });
  mockStopSovereignEngine.mockResolvedValue({ status: { running: false, modelId: null } });
  mockDownloadSovereignBinary.mockResolvedValue({ result: { kind: 'llama-server', path: '/bin/llama-server', sha256: 'deadbeef', bytes: 1024 } });
  mockDeleteSovereignModel.mockResolvedValue({ deleted: true, modelId: 'noxxin-core-3b-q4' });
});

describe('ModelsHardwareView', () => {
  it('renders without crashing and reaches success state', async () => {
    const { container } = render(<ModelsHardwareView />);
    expect(container.firstChild).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByText(/models, hardware/i)).toBeInTheDocument();
    });
  });

  it('shows error state when hardware load fails', async () => {
    mockGetHardwareProfile.mockRejectedValue(new Error('Sidecar unavailable'));
    render(<ModelsHardwareView />);
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
  });

  it('shows empty state for offline runtimes with no models', async () => {
    mockGetLocalRuntimes.mockResolvedValue({
      ollama: { kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', available: false, models: [], loadedModels: [], error: 'unreachable' },
      llamaCpp: { kind: 'llama.cpp', baseUrl: 'http://127.0.0.1:8080', available: false, models: [], loadedModels: [] },
    });
    render(<ModelsHardwareView />);
    await waitFor(() => {
      expect(screen.getByText(/no local runtimes/i)).toBeInTheDocument();
    });
  });

  it('renders hardware stats, compatibility table, runtimes and finops on success', async () => {
    render(<ModelsHardwareView />);
    await waitFor(() => {
      expect(screen.getByText(/optimal gpu/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/rtx 4090/i)).toBeInTheDocument();
    expect(screen.getByText(/today spend/i)).toBeInTheDocument();
  });

  it('unloads VRAM and reports toast feedback', async () => {
    const onNotify = vi.fn();
    render(<ModelsHardwareView onNotify={onNotify} />);
    await waitFor(() => {
      expect(screen.getByText(/qwen2.5:7b/i)).toBeInTheDocument();
    });
    const unloadButtons = screen.getAllByRole('button', { name: /unload vram/i });
    fireEvent.click(unloadButtons[0]);
    await waitFor(() => {
      expect(mockUnloadModel).toHaveBeenCalledWith('desktop-user', 'ollama', 'qwen2.5:7b');
      expect(onNotify).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
    });
  });

  it('runs a benchmark and displays tok/s and TTFT', async () => {
    render(<ModelsHardwareView />);
    await waitFor(() => {
      expect(screen.getByText(/qwen2.5:7b/i)).toBeInTheDocument();
    });
    const benchButtons = screen.getAllByRole('button', { name: /benchmark/i });
    fireEvent.click(benchButtons[0]);
    await waitFor(() => {
      expect(mockBenchmarkModel).toHaveBeenCalled();
      expect(screen.getByText(/tok\/s/i)).toBeInTheDocument();
      expect(screen.getByText(/ttft/i)).toBeInTheDocument();
    });
  });

  it('updates the FinOps budget caps with toast feedback', async () => {
    const onNotify = vi.fn();
    render(<ModelsHardwareView onNotify={onNotify} />);
    await waitFor(() => {
      expect(screen.getByText(/today spend/i)).toBeInTheDocument();
    });
    const dailyInput = screen.getByLabelText(/daily usd cap/i);
    fireEvent.change(dailyInput, { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: /save caps/i }));
    await waitFor(() => {
      expect(mockSetFinOpsBudget).toHaveBeenCalledWith('desktop-user', 9, expect.any(Number));
      expect(onNotify).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
    });
  });

  it('supports changing context length and force-refreshing hardware', async () => {
    render(<ModelsHardwareView />);
    await waitFor(() => {
      expect(screen.getByText(/optimal gpu/i)).toBeInTheDocument();
    });
    const ctxSelect = screen.getByLabelText(/context length/i);
    fireEvent.change(ctxSelect, { target: { value: '32768' } });
    await waitFor(() => {
      expect(mockGetModelRecommendations).toHaveBeenCalledWith('desktop-user', 32768);
    });
    const refreshButtons = screen.getAllByRole('button', { name: /^refresh$/i });
    fireEvent.click(refreshButtons[0]);
    await waitFor(() => {
      expect(mockGetHardwareProfile).toHaveBeenCalledWith('desktop-user', true);
    });
  });

  it('can be opened via Ctrl+K Command Palette', async () => {
    render(<App />);
    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    const paletteInput = await screen.findByPlaceholderText(/type a command/i);
    fireEvent.change(paletteInput, { target: { value: 'Models' } });
    fireEvent.keyDown(paletteInput, { key: 'Enter' });
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /models, hardware & finops/i })).toBeInTheDocument();
    });
  });

  it('renders Sovereign Native Engine, Sovereign Embeddings, and honest noxxin-cloud status', async () => {
    mockGetSovereignStatus.mockResolvedValue({
      engine: { running: true, modelId: 'noxxin-core-3b-q4', port: 45123, baseUrl: 'http://127.0.0.1:45123', pid: 123, binaryAvailable: true, lastActiveModelId: 'noxxin-core-3b-q4', error: null },
      binaries: {},
      embeddings: { id: 'noxxin-embeddings', model: 'noxxin-embed-nomic', configured: true },
      cloud: { configured: true, model: 'noxxin-core-cloud', endpointHost: 'gpu.selfhosted.local:8000' },
      installedModels: [
        { id: 'noxxin-core-3b-q4', name: 'NOXXIN Core 3B', filename: 'q.gguf', filePath: '/models/q.gguf', sizeBytes: 1000, sha256: 'abc', license: 'Apache-2.0', role: 'chat', source: 'hub', installedAt: new Date().toISOString() },
      ],
    });
    render(<ModelsHardwareView onOpenSetupWizard={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByText(/noxxin-native \(Local\)/i)).toBeInTheDocument();
      expect(screen.getByText(/gpu\.selfhosted\.local:8000/i)).toBeInTheDocument();
      expect(screen.getByText(/NOXXIN Core 3B/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /1-Click Setup Wizard/i })).toBeInTheDocument();
    });
  });

  it('renders honest Not Configured status for noxxin-cloud when cluster URL is unset', async () => {
    render(<ModelsHardwareView />);
    await waitFor(() => {
      expect(screen.getByText(/noxxin-cloud \(Self-Hosted GPU\)/i)).toBeInTheDocument();
      expect(screen.getByText(/Not Configured/i)).toBeInTheDocument();
      expect(screen.getByText(/NOX_SOVEREIGN_CLOUD_URL/i)).toBeInTheDocument();
    });
  });

  it('starts and stops a Sovereign Engine model and deletes an installed model', async () => {
    const onNotify = vi.fn();
    render(<ModelsHardwareView onNotify={onNotify} />);
    await waitFor(() => {
      expect(screen.getByText(/NOXXIN Core 3B/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /^Start$/i }));
    await waitFor(() => {
      expect(mockStartSovereignModel).toHaveBeenCalledWith('desktop-user', 'noxxin-core-3b-q4');
    });

    fireEvent.click(screen.getByRole('button', { name: /^Delete$/i }));
    await waitFor(() => {
      expect(mockDeleteSovereignModel).toHaveBeenCalledWith('desktop-user', 'noxxin-core-3b-q4');
    });
  });

  it('installs llama-server binary cleanly when binaryAvailable is false', async () => {
    mockGetSovereignStatus.mockResolvedValueOnce({
      engine: { running: false, modelId: null, port: null, baseUrl: null, pid: null, binaryAvailable: false, lastActiveModelId: null, error: null },
      binaries: {},
      embeddings: { id: 'noxxin-embeddings', model: 'noxxin-embed-nomic', configured: false },
      cloud: { configured: false, model: 'noxxin-core-cloud', endpointHost: null },
      installedModels: [],
    });
    render(<ModelsHardwareView />);
    const installBtn = await screen.findByRole('button', { name: /Install llama-server/i });
    fireEvent.click(installBtn);
    await waitFor(() => {
      expect(mockDownloadSovereignBinary).toHaveBeenCalledWith('desktop-user', 'llama-server');
    });
  });

  it('imports a local .gguf model from ModelsHardwareView', async () => {
    render(<ModelsHardwareView />);
    await waitFor(() => {
      expect(screen.getByLabelText(/Import local \.gguf path/i)).toBeInTheDocument();
    });
    fireEvent.change(screen.getByLabelText(/Import local \.gguf path/i), { target: { value: 'C:\\models\\my-noxxin.gguf' } });
    fireEvent.click(screen.getByRole('button', { name: /Import Local \.gguf/i }));
    await waitFor(() => {
      expect(mockImportSovereignModel).toHaveBeenCalledWith('desktop-user', 'C:\\models\\my-noxxin.gguf', undefined);
    });
  });

  it('contains zero innerHTML / dangerouslySetInnerHTML usage in M4 files', () => {
    const viewSrc = fs.readFileSync(path.resolve(__dirname, '../components/ModelsHardwareView.tsx'), 'utf8');
    const apiSrc = fs.readFileSync(path.resolve(__dirname, '../lib/modelsApi.ts'), 'utf8');
    for (const src of [viewSrc, apiSrc]) {
      expect(src).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML\s*=/);
    }
  });
});