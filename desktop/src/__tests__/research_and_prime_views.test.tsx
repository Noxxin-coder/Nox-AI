/**
 * research_and_prime_views.test.tsx — Wave 3 ResearchView & WorkspacesPrimeView tests.
 */

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { ResearchView } from '../components/ResearchView';
import { WorkspacesPrimeView } from '../components/WorkspacesPrimeView';

const mockListResearchReports = vi.fn();
const mockRunDeepResearch = vi.fn();
const mockListMcpServers = vi.fn();
const mockRegisterMcpServer = vi.fn();
const mockDeleteMcpServer = vi.fn();
const mockDiscoverMcpTools = vi.fn();
const mockCallMcpTool = vi.fn();

const mockListWorkspaces = vi.fn();
const mockCreateWorkspace = vi.fn();
const mockDeleteWorkspace = vi.fn();
const mockListPrimeRuns = vi.fn();
const mockStartPrimeRun = vi.fn();
const mockGetPrimeRun = vi.fn();
const mockPausePrimeRun = vi.fn();
const mockResumePrimeRun = vi.fn();
const mockCancelPrimeRun = vi.fn();

vi.mock('../lib/primeResearchApi', () => ({
  listResearchReports: (...a: unknown[]) => mockListResearchReports(...a),
  runDeepResearch: (...a: unknown[]) => mockRunDeepResearch(...a),
  listMcpServers: (...a: unknown[]) => mockListMcpServers(...a),
  registerMcpServer: (...a: unknown[]) => mockRegisterMcpServer(...a),
  deleteMcpServer: (...a: unknown[]) => mockDeleteMcpServer(...a),
  discoverMcpTools: (...a: unknown[]) => mockDiscoverMcpTools(...a),
  callMcpTool: (...a: unknown[]) => mockCallMcpTool(...a),
  listWorkspaces: (...a: unknown[]) => mockListWorkspaces(...a),
  createWorkspace: (...a: unknown[]) => mockCreateWorkspace(...a),
  deleteWorkspace: (...a: unknown[]) => mockDeleteWorkspace(...a),
  listPrimeRuns: (...a: unknown[]) => mockListPrimeRuns(...a),
  startPrimeRun: (...a: unknown[]) => mockStartPrimeRun(...a),
  getPrimeRun: (...a: unknown[]) => mockGetPrimeRun(...a),
  pausePrimeRun: (...a: unknown[]) => mockPausePrimeRun(...a),
  resumePrimeRun: (...a: unknown[]) => mockResumePrimeRun(...a),
  cancelPrimeRun: (...a: unknown[]) => mockCancelPrimeRun(...a),
}));

const sampleReport = {
  id: 'rep-1',
  userId: 'desktop-user',
  query: 'Local model quantization tradeoffs',
  subQueries: ['Local model quantization tradeoffs', 'Local model quantization tradeoffs architecture benchmarks limitations'],
  executiveSummary: 'Synthesized 2 unique source(s) across 2 sub-queries. Detected 1 potential cross-source divergence(s).',
  keyFindings: ['[Doc A] (https://a.example): Supports fast Q4 inference.'],
  contradictions: [
    { topic: 'Claim Divergence', sourceA: 'https://a.example', sourceB: 'https://b.example', detail: 'Sources disagree on Q4 accuracy.' },
  ],
  sources: [
    { url: 'https://a.example', title: 'Doc A', snippet: 'Supports fast Q4 inference.', subQuery: 'q1', retrievedAt: new Date().toISOString() },
  ],
  sanitizedContext: '<untrusted_external_content url="https://a.example">Supports fast Q4 inference.</untrusted_external_content>',
  providerConfigured: true,
  createdAt: new Date().toISOString(),
};

const sampleServer = {
  id: 'mcp-1',
  userId: 'desktop-user',
  name: 'Local Docs MCP',
  url: 'http://127.0.0.1:4100/mcp',
  allowedTools: ['search_docs'],
  enabled: true,
  createdAt: new Date().toISOString(),
};

const sampleRun = {
  id: 'run-1',
  userId: 'desktop-user',
  workspaceId: 'ws-1',
  goal: 'Design distributed cache layer',
  mode: 'debate' as const,
  privacyMode: 'hybrid' as const,
  status: 'paused' as const,
  nodes: [
    { id: 'pro', label: 'Proponent argument', role: 'ADVOCATE', dependsOn: [], depth: 0, status: 'completed' as const, retries: 0, output: 'Done pro' },
    { id: 'con', label: 'Counter-argument & risks', role: 'SKEPTIC', dependsOn: [], depth: 0, status: 'pending' as const, retries: 0 },
    { id: 'judge', label: 'Synthesize balanced verdict', role: 'JUDGE', dependsOn: ['pro', 'con'], depth: 1, status: 'pending' as const, retries: 0 },
  ],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

beforeEach(() => {
  vi.clearAllMocks();
  mockListResearchReports.mockResolvedValue({ reports: [sampleReport] });
  mockListMcpServers.mockResolvedValue({ servers: [sampleServer] });
  mockRunDeepResearch.mockResolvedValue({ report: { ...sampleReport, id: 'rep-2', query: 'Tauri IPC security' } });
  mockRegisterMcpServer.mockResolvedValue({ server: { ...sampleServer, id: 'mcp-2', name: 'Added MCP' } });
  mockDiscoverMcpTools.mockResolvedValue({ serverInfo: {}, tools: [{ name: 'search_docs', description: 'Search docs' }] });
  mockCallMcpTool.mockResolvedValue({ result: { hits: ['Nox Desktop'] } });

  mockListWorkspaces.mockResolvedValue({
    workspaces: [{ id: 'ws-1', userId: 'desktop-user', name: 'Core Repo', rootPath: null, privacyMode: 'hybrid', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }],
  });
  mockCreateWorkspace.mockResolvedValue({
    workspace: { id: 'ws-2', userId: 'desktop-user', name: 'Local Vault', rootPath: null, privacyMode: 'local_only', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  });
  mockListPrimeRuns.mockResolvedValue({ runs: [sampleRun], modes: ['autonomous', 'debate'] });
  mockGetPrimeRun.mockResolvedValue({
    run: sampleRun,
    checkpoints: [{ id: 'cp-1', runId: 'run-1', nodeId: 'pro', status: 'completed', snapshotJson: '{}', createdAt: new Date().toISOString() }],
  });
  mockStartPrimeRun.mockResolvedValue({ run: { ...sampleRun, id: 'run-2', status: 'completed' }, checkpoints: [] });
  mockResumePrimeRun.mockResolvedValue({ run: { ...sampleRun, status: 'completed' } });
  mockCancelPrimeRun.mockResolvedValue({ run: { ...sampleRun, status: 'cancelled' } });
});

describe('Wave 3: ResearchView & WorkspacesPrimeView', () => {
  it('renders Deep Research citations, contradictions, and runs new query + MCP tools', async () => {
    render(<ResearchView operatingMode="hybrid" />);

    await waitFor(() => {
      expect(screen.getByText('Research & MCP Workbench')).toBeInTheDocument();
      expect(screen.getByText(/Untrusted Isolation/i)).toBeInTheDocument();
      expect(screen.getByText(/Cross-Source Contradictions/i)).toBeInTheDocument();
    });

    const queryInput = screen.getByLabelText('Research query');
    fireEvent.change(queryInput, { target: { value: 'Tauri IPC security' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run Research' }));

    await waitFor(() => {
      expect(mockRunDeepResearch).toHaveBeenCalledWith('desktop-user', expect.objectContaining({ query: 'Tauri IPC security', privacyMode: 'hybrid' }));
    });

    fireEvent.click(screen.getByRole('button', { name: /MCP Servers/i }));
    await waitFor(() => {
      expect(screen.getByText('Local Docs MCP')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Discover Tools' }));
    await waitFor(() => {
      expect(screen.getByText('search_docs')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Run Tool' }));
    await waitFor(() => {
      expect(mockCallMcpTool).toHaveBeenCalledWith('desktop-user', 'mcp-1', 'search_docs', {});
      expect(screen.getByText(/Nox Desktop/)).toBeInTheDocument();
    });
  });

  it('renders Workspaces & 12-mode PRIME DAG orchestrator with Resume/Cancel controls', async () => {
    render(<WorkspacesPrimeView operatingMode="hybrid" />);

    await waitFor(() => {
      expect(screen.getByText('Core Repo')).toBeInTheDocument();
    });
    expect(screen.getByText('Proponent argument')).toBeInTheDocument();
    expect(screen.getByText(/Checkpoints \(1\)/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await waitFor(() => {
      expect(mockResumePrimeRun).toHaveBeenCalledWith('desktop-user', 'run-1');
    });

    fireEvent.click(screen.getByRole('button', { name: /Simulation/i }));
    fireEvent.change(screen.getByLabelText('PRIME goal'), { target: { value: 'Simulate cache failover' } });
    fireEvent.click(screen.getByRole('button', { name: 'Launch PRIME Run' }));

    await waitFor(() => {
      expect(mockStartPrimeRun).toHaveBeenCalledWith(
        'desktop-user',
        expect.objectContaining({ goal: 'Simulate cache failover', mode: 'simulation' }),
      );
    });
  });

  it('contains zero unsafe DOM HTML sinks in Wave 3 desktop files', () => {
    const files = [
      path.resolve(__dirname, '../components/ResearchView.tsx'),
      path.resolve(__dirname, '../components/WorkspacesPrimeView.tsx'),
      path.resolve(__dirname, '../lib/primeResearchApi.ts'),
      path.resolve(__dirname, '../lib/sidecarFetch.ts'),
    ];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write|allow-scripts|\beval\(|new Function\(/);
    }
  });
});
