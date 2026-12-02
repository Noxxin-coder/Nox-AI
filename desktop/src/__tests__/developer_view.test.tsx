/**
 * developer_view.test.tsx — Wave 4 Developer & Data IDE + NOXXIN CONTROL tests.
 */

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { DeveloperView } from '../components/DeveloperView';

const mockListWorkspaces = vi.fn();
const mockListDevFiles = vi.fn();
const mockReadDevFile = vi.fn();
const mockWriteDevFile = vi.fn();
const mockDeleteDevFile = vi.fn();
const mockRunDevPreset = vi.fn();
const mockGetDevGitStatus = vi.fn();
const mockAnalyzeData = vi.fn();
const mockListControlApprovals = vi.fn();
const mockListControlLedger = vi.fn();
const mockDecideControlApproval = vi.fn();
const mockRollbackControlAction = vi.fn();

vi.mock('../lib/primeResearchApi', () => ({
  listWorkspaces: (...a: unknown[]) => mockListWorkspaces(...a),
}));

vi.mock('../lib/devControlApi', () => ({
  listDevFiles: (...a: unknown[]) => mockListDevFiles(...a),
  readDevFile: (...a: unknown[]) => mockReadDevFile(...a),
  writeDevFile: (...a: unknown[]) => mockWriteDevFile(...a),
  deleteDevFile: (...a: unknown[]) => mockDeleteDevFile(...a),
  runDevPreset: (...a: unknown[]) => mockRunDevPreset(...a),
  getDevGitStatus: (...a: unknown[]) => mockGetDevGitStatus(...a),
  analyzeData: (...a: unknown[]) => mockAnalyzeData(...a),
  listControlApprovals: (...a: unknown[]) => mockListControlApprovals(...a),
  listControlLedger: (...a: unknown[]) => mockListControlLedger(...a),
  decideControlApproval: (...a: unknown[]) => mockDecideControlApproval(...a),
  rollbackControlAction: (...a: unknown[]) => mockRollbackControlAction(...a),
}));

const sampleLedgerEntry = {
  id: 'led-1',
  userId: 'desktop-user',
  tier: 1 as const,
  actionType: 'dev.write_file',
  target: 'src/index.ts',
  status: 'executed',
  detail: 'Updated file (22 chars)',
  rollbackJson: '{"workspaceRoot":"C:/repo","resolvedPath":"C:/repo/src/index.ts","existed":true,"previousContent":"// old"}',
  rolledBackAt: null,
  createdAt: new Date().toISOString(),
};

const sampleApproval = {
  id: 'app-1',
  userId: 'desktop-user',
  ledgerId: 'led-2',
  tier: 3 as const,
  actionType: 'dev.delete_file',
  target: 'src/index.ts',
  payloadJson: '{}',
  status: 'pending' as const,
  decisionNote: null,
  decidedAt: null,
  createdAt: new Date().toISOString(),
};

beforeEach(() => {
  vi.clearAllMocks();
  mockListWorkspaces.mockResolvedValue({
    workspaces: [{ id: 'ws-1', name: 'Main Repo', rootPath: 'C:/repo', privacyMode: 'hybrid' }],
  });
  mockListDevFiles.mockResolvedValue({
    root: 'C:/repo',
    files: [{ path: 'src/index.ts', name: 'index.ts', kind: 'file', size: 22 }],
  });
  mockReadDevFile.mockResolvedValue({ path: 'src/index.ts', content: 'export const v = 1;', bytes: 19 });
  mockWriteDevFile.mockResolvedValue({ path: 'src/index.ts', bytes: 20, ledgerEntry: sampleLedgerEntry });
  mockRunDevPreset.mockResolvedValue({
    result: { preset: 'node_version', exitCode: 0, stdout: 'v26.13.1\n', stderr: '', ledgerId: 'led-3' },
  });
  mockListControlApprovals.mockResolvedValue({ approvals: [sampleApproval] });
  mockListControlLedger.mockResolvedValue({ ledger: [sampleLedgerEntry] });
  mockDecideControlApproval.mockResolvedValue({ approval: { ...sampleApproval, status: 'approved' } });
  mockRollbackControlAction.mockResolvedValue({ ledgerEntry: { ...sampleLedgerEntry, actionType: 'control.rollback' } });
  mockAnalyzeData.mockResolvedValue({
    report: {
      title: 'Benchmark Sample',
      format: 'csv',
      rowCount: 2,
      columnCount: 3,
      columns: [
        { name: 'name', inferredType: 'string', nullCount: 0 },
        { name: 'latency_ms', inferredType: 'number', nullCount: 0, min: 45, max: 120, avg: 82.5 },
      ],
      previewRows: [],
      summaryText: 'Analyzed "Benchmark Sample" (CSV): 2 row(s), 3 column(s).',
      exports: { markdown: '| Column |', json: '{}', csv: 'name,latency_ms', html: '<table></table>' },
    },
  });
});

describe('Wave 4: DeveloperView & CONTROL / Data Studio', () => {
  it('browses workspace files, edits & saves, runs allowlisted node_version preset', async () => {
    render(<DeveloperView />);

    await waitFor(() => {
      expect(screen.getByDisplayValue('C:/repo')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Browse Files' }));
    await waitFor(() => {
      expect(screen.getByText('src/index.ts')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('src/index.ts'));
    await waitFor(() => {
      expect(screen.getByLabelText('Code editor')).toHaveValue('export const v = 1;');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save File (Tier 1)' }));
    await waitFor(() => {
      expect(mockWriteDevFile).toHaveBeenCalledWith('desktop-user', 'C:/repo', 'src/index.ts', 'export const v = 1;');
    });

    fireEvent.click(screen.getByRole('button', { name: 'node_version' }));
    await waitFor(() => {
      expect(screen.getByText(/v26\.13\.1/)).toBeInTheDocument();
    });
  });

  it('approves Tier 3 queue items, executes Rollback, and runs Data Analyzer', async () => {
    render(<DeveloperView />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /CONTROL \(1\)/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /CONTROL \(1\)/i }));
    await waitFor(() => {
      expect(screen.getByText(/Tier 3: dev\.delete_file/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => {
      expect(mockDecideControlApproval).toHaveBeenCalledWith('desktop-user', 'app-1', 'approved');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Rollback' }));
    await waitFor(() => {
      expect(mockRollbackControlAction).toHaveBeenCalledWith('desktop-user', 'led-1');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Data Analyzer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Analyze Dataset' }));
    await waitFor(() => {
      expect(screen.getByText(/Benchmark Sample — Schema & Stats/)).toBeInTheDocument();
      expect(screen.getByText(/Avg 82\.5/)).toBeInTheDocument();
    });
  });

  it('contains zero unsafe DOM HTML sinks in Wave 4 desktop files', () => {
    for (const rel of ['../components/DeveloperView.tsx', '../lib/devControlApi.ts']) {
      const content = fs.readFileSync(path.resolve(__dirname, rel), 'utf8');
      expect(content).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write|allow-scripts|\beval\(|new Function\(/);
    }
  });
});
