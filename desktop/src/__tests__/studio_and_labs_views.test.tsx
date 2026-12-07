/**
 * studio_and_labs_views.test.tsx — Wave 5 StudioView, LabsControlView & Zero-Placeholder 7-Hub Tests.
 */

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import App from '../App';
import { StudioView } from '../components/StudioView';
import { LabsControlView } from '../components/LabsControlView';

const mockListStudioAdapters = vi.fn();
const mockListStudioJobs = vi.fn();
const mockCreateStudioJob = vi.fn();
const mockCancelStudioJob = vi.fn();
const mockFetchStudioAssetText = vi.fn();

const mockListLabsFeatures = vi.fn();
const mockRegisterLabsFeature = vi.fn();
const mockRunLabsEval = vi.fn();
const mockListLabsEvals = vi.fn();
const mockPromoteLabsFeature = vi.fn();
const mockRollbackLabsFeature = vi.fn();
const mockListLabsAudit = vi.fn();
const mockExportTrainingDataset = vi.fn();

const mockListPlugins = vi.fn();
const mockRegisterPlugin = vi.fn();
const mockSetPluginEnabled = vi.fn();
const mockDeletePlugin = vi.fn();

vi.mock('../lib/studioLabsApi', () => ({
  listStudioAdapters: (...a: unknown[]) => mockListStudioAdapters(...a),
  listStudioJobs: (...a: unknown[]) => mockListStudioJobs(...a),
  createStudioJob: (...a: unknown[]) => mockCreateStudioJob(...a),
  cancelStudioJob: (...a: unknown[]) => mockCancelStudioJob(...a),
  fetchStudioAssetText: (...a: unknown[]) => mockFetchStudioAssetText(...a),
  listLabsFeatures: (...a: unknown[]) => mockListLabsFeatures(...a),
  registerLabsFeature: (...a: unknown[]) => mockRegisterLabsFeature(...a),
  runLabsEval: (...a: unknown[]) => mockRunLabsEval(...a),
  listLabsEvals: (...a: unknown[]) => mockListLabsEvals(...a),
  promoteLabsFeature: (...a: unknown[]) => mockPromoteLabsFeature(...a),
  rollbackLabsFeature: (...a: unknown[]) => mockRollbackLabsFeature(...a),
  listLabsAudit: (...a: unknown[]) => mockListLabsAudit(...a),
  exportTrainingDataset: (...a: unknown[]) => mockExportTrainingDataset(...a),
  listPlugins: (...a: unknown[]) => mockListPlugins(...a),
  registerPlugin: (...a: unknown[]) => mockRegisterPlugin(...a),
  setPluginEnabled: (...a: unknown[]) => mockSetPluginEnabled(...a),
  deletePlugin: (...a: unknown[]) => mockDeletePlugin(...a),
}));

vi.mock('../lib/primeResearchApi', () => ({
  listResearchReports: vi.fn().mockResolvedValue({ reports: [] }),
  listMcpServers: vi.fn().mockResolvedValue({ servers: [] }),
  listWorkspaces: vi.fn().mockResolvedValue({ workspaces: [] }),
  listPrimeRuns: vi.fn().mockResolvedValue({ runs: [], modes: [] }),
}));

vi.mock('../lib/devControlApi', () => ({
  listControlApprovals: vi.fn().mockResolvedValue({ approvals: [] }),
  listControlLedger: vi.fn().mockResolvedValue({ ledger: [] }),
}));

const sampleFeature = {
  id: 'feat-1',
  feature: 'Streaming Citation Engine',
  source: 'internal-proposal',
  capability: 'web-research',
  status: 'benchmarking',
  commercialLicense: 'MIT',
  benchmarkScore: 0.92,
  createdAt: new Date().toISOString(),
};

const samplePlugin = {
  id: 'arctic-pack',
  userId: 'desktop-user',
  name: 'Arctic Pack',
  version: '1.0.0',
  kind: 'theme_pack' as const,
  description: 'Arctic theme preset',
  declaredPermissions: [0] as Array<0 | 1 | 2 | 3>,
  entryConfig: {},
  enabled: true,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

beforeEach(() => {
  vi.clearAllMocks();
  mockListStudioAdapters.mockResolvedValue({
    adapters: [
      { mediaType: 'document', configured: true, licenseInfo: { name: 'MIT Local', commercialSafe: true } },
      { mediaType: 'image', configured: false, licenseInfo: { name: 'None', commercialSafe: true } },
      { mediaType: 'audio', configured: false, licenseInfo: { name: 'None', commercialSafe: true } },
      { mediaType: 'video', configured: false, licenseInfo: { name: 'None', commercialSafe: true } },
      { mediaType: '3d', configured: false, licenseInfo: { name: 'None', commercialSafe: true } },
    ],
  });
  mockListStudioJobs.mockResolvedValue({
    jobs: [
      {
        id: 'job-1',
        userId: 'desktop-user',
        prompt: 'Write architecture notes',
        mediaType: 'document',
        status: 'completed',
        assetId: 'asset-1',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ],
  });
  mockCreateStudioJob.mockResolvedValue({
    job: {
      id: 'job-2',
      userId: 'desktop-user',
      prompt: 'Build release memo',
      mediaType: 'document',
      status: 'queued',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  });
  mockFetchStudioAssetText.mockResolvedValue('# Architecture Spec\n\nVerified.');

  mockListLabsFeatures.mockResolvedValue({ features: [sampleFeature] });
  mockRegisterLabsFeature.mockResolvedValue({
    feature: { ...sampleFeature, id: 'feat-2', feature: 'New Feature', status: 'proposed', benchmarkScore: undefined },
  });
  mockRunLabsEval.mockResolvedValue({
    id: 'eval-1',
    createdAt: new Date().toISOString(),
    dryRun: true,
    passRate: 1,
    passedCount: 10,
    totalCount: 10,
    results: [],
  });
  mockListLabsEvals.mockResolvedValue({ runs: [], limit: 20 });
  mockPromoteLabsFeature.mockResolvedValue({ feature: { ...sampleFeature, status: 'promoted' } });
  mockRollbackLabsFeature.mockResolvedValue({ feature: { ...sampleFeature, status: 'rolled_back' } });
  mockListLabsAudit.mockResolvedValue({
    entries: [
      {
        id: 'aud-1',
        timestamp: new Date().toISOString(),
        actor: 'desktop-operator',
        action: 'labs.promote',
        target: 'feat-1',
        outcome: 'success',
      },
    ],
    limit: 50,
  });

  mockListPlugins.mockResolvedValue({ plugins: [samplePlugin], kinds: ['theme_pack'] });
  mockRegisterPlugin.mockResolvedValue({
    plugin: { ...samplePlugin, id: 'custom-export', name: 'Custom Export', kind: 'export_formatter' },
  });
  mockSetPluginEnabled.mockResolvedValue({ plugin: { ...samplePlugin, enabled: false } });
  mockDeletePlugin.mockResolvedValue({ deleted: true });
  mockExportTrainingDataset.mockResolvedValue({
    format: 'chatml-jsonl',
    recordCount: 3,
    redactedCount: 1,
    exportedAt: new Date().toISOString(),
    jsonl: '{"messages":[{"role":"system","content":"You are NOXXIN-Core"},{"role":"user","content":"Hi"},{"role":"assistant","content":"Hello"}]}',
  });
});

describe('Wave 5: StudioView, LabsControlView & 7-Hub Parity', () => {
  it('renders Studio adapters, submits job, and safely previews asset', async () => {
    render(<StudioView />);

    await waitFor(() => {
      expect(screen.getByText('NOXXIN Studio')).toBeInTheDocument();
    });
    // Wait for loading to complete and jobs to appear
    await waitFor(() => {
      expect(screen.getByText('Write architecture notes')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Preview Asset' }));
    await waitFor(() => {
      expect(screen.getByText(/Architecture Spec/)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Studio prompt'), { target: { value: 'Build release memo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Asset' }));
    await waitFor(() => {
      expect(mockCreateStudioJob).toHaveBeenCalledWith(
        'desktop-user',
        expect.objectContaining({ prompt: 'Build release memo', mediaType: 'document' }),
      );
    });
  });

  it('renders honest Not Running, Offline Native, Sovereign Local, and Cloud API badges in StudioView', async () => {
    mockListStudioAdapters.mockResolvedValue({
      adapters: [
        { mediaType: 'document', configured: true, mode: 'offline_native', licenseInfo: { name: 'NOXXIN Native Offline', commercialSafe: true } },
        { mediaType: 'image', configured: true, mode: 'sovereign_local', licenseInfo: { name: 'sd-server Local', commercialSafe: true } },
        { mediaType: 'audio', configured: false, mode: 'not_running', licenseInfo: { name: 'None', commercialSafe: true } },
        { mediaType: 'video', configured: true, mode: 'cloud_api', licenseInfo: { name: 'External Cloud', commercialSafe: true } },
        { mediaType: '3d', configured: false, licenseInfo: { name: 'None', commercialSafe: true } },
      ],
    });
    render(<StudioView />);
    await waitFor(() => {
      expect(screen.getByText('Offline Native')).toBeInTheDocument();
      expect(screen.getByText('Sovereign Local')).toBeInTheDocument();
      expect(screen.getByText('Cloud API')).toBeInTheDocument();
      expect(screen.getAllByText('Not Running')).toHaveLength(2);
      expect(screen.getByText(/Setup hint: Configure local audio worker/i)).toBeInTheDocument();
    });
  });

  it('handles 0-record Model Factory export empty state and export error banner cleanly', async () => {
    mockExportTrainingDataset.mockResolvedValueOnce({
      format: 'chatml-jsonl',
      recordCount: 0,
      redactedCount: 0,
      exportedAt: new Date().toISOString(),
      jsonl: '',
    });
    render(<LabsControlView />);
    await waitFor(() => {
      expect(screen.getByText(/Model Factory/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText(/I explicitly consent to export/i));
    fireEvent.click(screen.getByRole('button', { name: /Export ChatML JSONL/i }));

    await waitFor(() => {
      expect(screen.getByText(/Exported 0 records \(0 secrets\/PII scrubbed\)/i)).toBeInTheDocument();
      expect(screen.getByText(/No eligible conversation or eval records matched yet/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Download \.jsonl/i })).toBeDisabled();
    });

    mockExportTrainingDataset.mockRejectedValueOnce(new Error('CONSENT_REQUIRED'));
    fireEvent.click(screen.getByRole('button', { name: /Export ChatML JSONL/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/CONSENT_REQUIRED/);
    });
  });

  it('requires explicit unchecked consent checkbox in Labs Model Factory before exporting ChatML JSONL', async () => {
    render(<LabsControlView />);
    await waitFor(() => {
      expect(screen.getByText(/Model Factory/i)).toBeInTheDocument();
    });

    const exportBtn = screen.getByRole('button', { name: /Export ChatML JSONL/i });
    expect(exportBtn).toBeDisabled();

    const consentBox = screen.getByLabelText(/I explicitly consent to export/i) as HTMLInputElement;
    expect(consentBox.checked).toBe(false);
    fireEvent.click(consentBox);
    expect(exportBtn).not.toBeDisabled();

    fireEvent.click(exportBtn);
    await waitFor(() => {
      expect(mockExportTrainingDataset).toHaveBeenCalledWith(
        'desktop-user',
        expect.objectContaining({ consentConfirmed: true, includeConversations: true }),
      );
      expect(screen.getByText(/Exported 3 records \(1 secrets\/PII scrubbed\)/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Download \.jsonl/i })).toBeInTheDocument();
    });
  });

  it('runs Labs feature proposal, dry-run eval, promotion, audit log, and Plugin SDK install', async () => {
    render(<LabsControlView />);

    await waitFor(() => {
      expect(screen.getByText('Streaming Citation Engine')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Run Dry-Run Eval' }));
    await waitFor(() => {
      expect(mockRunLabsEval).toHaveBeenCalledWith(expect.objectContaining({ dryRun: true }));
    });

    fireEvent.click(screen.getByRole('button', { name: 'Promote' }));
    await waitFor(() => {
      expect(mockPromoteLabsFeature).toHaveBeenCalledWith('feat-1', 'desktop-operator', 'Verified benchmark pass');
    });

    fireEvent.click(screen.getByRole('button', { name: /Audit Trail/i }));
    await waitFor(() => {
      expect(screen.getByText(/labs\.promote/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Plugins/i }));
    await waitFor(() => {
      expect(screen.getByText('Arctic Pack')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Plugin name'), { target: { value: 'Custom Export' } });
    fireEvent.click(screen.getByRole('button', { name: 'Install Plugin' }));
    await waitFor(() => {
      expect(mockRegisterPlugin).toHaveBeenCalledWith(
        'desktop-user',
        expect.objectContaining({ name: 'Custom Export', version: '1.0.0' }),
      );
    });
  });

  it('renders all 7 Desktop Hubs with ZERO MilestonePlaceholder panels', async () => {
    render(<App />);

    for (const shortcut of ['ctrl+2', 'ctrl+3', 'ctrl+4', 'ctrl+5', 'ctrl+6', 'ctrl+7', 'ctrl+1']) {
      fireEvent.keyDown(document, { key: shortcut.slice(-1), ctrlKey: true });
      await waitFor(() => {
        expect(screen.queryByText(/planned for Milestone/i)).not.toBeInTheDocument();
      });
    }
  });

  it('contains zero unsafe DOM HTML sinks or eval in Wave 5 files', () => {
    const files = [
      path.resolve(__dirname, '../App.tsx'),
      path.resolve(__dirname, '../components/StudioView.tsx'),
      path.resolve(__dirname, '../components/LabsControlView.tsx'),
      path.resolve(__dirname, '../lib/studioLabsApi.ts'),
    ];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write|allow-scripts|\beval\(|new Function\(/);
    }
    const appSrc = fs.readFileSync(path.resolve(__dirname, '../App.tsx'), 'utf8');
    expect(appSrc).not.toContain('MilestonePlaceholder');
  });
});
