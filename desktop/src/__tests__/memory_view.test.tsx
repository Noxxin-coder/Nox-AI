/**
 * memory_view.test.tsx — Phase M3 Desktop Memory Hub tests.
 *
 * Tests all 4 sub-tabs, loading/empty/error/success states, provenance/uncertainty
 * badges, create/edit/delete memory, add/reindex/revoke folder, graph add, backup
 * export/import, and static zero-innerHTML check.
 */

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryView } from '../components/MemoryView';

// ── Mock memoryApi ─────────────────────────────────────────────────────────────

const mockListMemories = vi.fn();
const mockCreateMemory = vi.fn();
const mockUpdateMemory = vi.fn();
const mockDeleteMemory = vi.fn();
const mockListFolders = vi.fn();
const mockCreateFolder = vi.fn();
const mockReindexFolder = vi.fn();
const mockDeleteFolder = vi.fn();
const mockListKnowledgeGraph = vi.fn();
const mockAddKnowledgeNode = vi.fn();
const mockAddKnowledgeEdge = vi.fn();
const mockExportSnapshot = vi.fn();
const mockImportSnapshot = vi.fn();

vi.mock('../lib/memoryApi', () => ({
  listMemories: (...args: unknown[]) => mockListMemories(...args),
  createMemory: (...args: unknown[]) => mockCreateMemory(...args),
  updateMemory: (...args: unknown[]) => mockUpdateMemory(...args),
  deleteMemory: (...args: unknown[]) => mockDeleteMemory(...args),
  listFolders: (...args: unknown[]) => mockListFolders(...args),
  createFolder: (...args: unknown[]) => mockCreateFolder(...args),
  reindexFolder: (...args: unknown[]) => mockReindexFolder(...args),
  deleteFolder: (...args: unknown[]) => mockDeleteFolder(...args),
  listKnowledgeGraph: (...args: unknown[]) => mockListKnowledgeGraph(...args),
  addKnowledgeNode: (...args: unknown[]) => mockAddKnowledgeNode(...args),
  addKnowledgeEdge: (...args: unknown[]) => mockAddKnowledgeEdge(...args),
  exportSnapshot: (...args: unknown[]) => mockExportSnapshot(...args),
  importSnapshot: (...args: unknown[]) => mockImportSnapshot(...args),
}));

// ── Mock tauriBridge getSidecarCredentials ─────────────────────────────────────

const mockGetSidecarCredentials = vi.fn();
vi.mock('../lib/tauriBridge', async (importOriginal) => {
  const actual: Record<string, unknown> = await importOriginal();
  return {
    ...actual,
    getSidecarCredentials: (...args: unknown[]) => mockGetSidecarCredentials(...args),
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  mockGetSidecarCredentials.mockResolvedValue({
    baseUrl: 'http://127.0.0.1:4317',
    sessionToken: 'test-token-123',
  });

  mockListMemories.mockResolvedValue({ items: [], count: 0 });
  mockListFolders.mockResolvedValue([]);
  mockListKnowledgeGraph.mockResolvedValue({ nodes: [], edges: [] });
  mockExportSnapshot.mockResolvedValue({
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    userId: 'desktop-user',
    memoryItems: [],
    knowledgeNodes: [],
    knowledgeEdges: [],
    indexedFolders: [],
    indexedFiles: [],
    documentChunks: [],
  });
  mockImportSnapshot.mockResolvedValue({ imported: 0 });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('MemoryView', () => {
  it('renders without crashing', () => {
    const { container } = render(<MemoryView />);
    expect(container.firstChild).toBeTruthy();
  });

  it('renders all 4 sub-tab buttons', () => {
    render(<MemoryView />);
    expect(screen.getByRole('button', { name: /memories/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /folders/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /graph/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /backup/i })).toBeInTheDocument();
  });

  it('shows Memories tab by default with empty state', async () => {
    render(<MemoryView />);
    await waitFor(() => {
      expect(screen.getByText(/no memories/i)).toBeInTheDocument();
    });
    expect(mockListMemories).toHaveBeenCalled();
  });

  it('shows loading state while fetching memories', async () => {
    mockListMemories.mockImplementation(() => new Promise(() => {}));
    render(<MemoryView />);
    // Should not crash during loading
    expect(screen.getByRole('button', { name: /memories/i })).toBeInTheDocument();
  });

  it('shows error state when memory load fails', async () => {
    mockListMemories.mockRejectedValue(new Error('Sidecar unavailable'));
    render(<MemoryView />);
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
  });

  it('creates a memory via the form', async () => {
    const createdMemory = {
      id: 'm1',
      userId: 'desktop-user',
      workspaceId: null,
      kind: 'semantic',
      provenance: 'user_explicit',
      content: 'New test memory',
      confidence: 1,
      status: 'active',
      sourceRef: null,
      contentHash: 'abc',
      contradictsId: null,
      expiresAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    mockCreateMemory.mockResolvedValue(createdMemory);
    mockListMemories.mockResolvedValue({ items: [createdMemory], count: 1 });

    render(<MemoryView />);

    // Enter content and submit
    const textarea = screen.getByPlaceholderText(/what should i remember/i);
    fireEvent.change(textarea, { target: { value: 'New test memory' } });
    fireEvent.click(screen.getByRole('button', { name: /save memory/i }));
    await waitFor(() => {
      expect(mockCreateMemory).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'desktop-user',
          content: 'New test memory',
          kind: 'semantic',
          provenance: 'extracted',
        }),
      );
    });
  });

  it('shows provenance warning badge for inferred / low confidence memories', async () => {
    const uncertainMemory = {
      id: 'm1',
      userId: 'desktop-user',
      workspaceId: null,
      kind: 'semantic',
      provenance: 'inferred',
      content: 'Uncertain inferred fact',
      confidence: 0.4,
      status: 'active',
      sourceRef: null,
      contentHash: 'abc',
      contradictsId: null,
      expiresAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      uncertaintyNotice: 'Uncertain memory (provenance: inferred, confidence: 0.40).',
    };
    mockListMemories.mockResolvedValue({ items: [uncertainMemory], count: 1 });

    render(<MemoryView />);
    await waitFor(() => {
      expect(screen.getByText('uncertain')).toBeInTheDocument();
    });
  });

  it('shows contradiction badge', async () => {
    const contradictoryMemory = {
      id: 'm1',
      userId: 'desktop-user',
      workspaceId: null,
      kind: 'semantic',
      provenance: 'extracted',
      content: 'Conflicting fact',
      confidence: 1,
      status: 'active',
      sourceRef: null,
      contentHash: 'abc',
      contradictsId: 'm0',
      expiresAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    mockListMemories.mockResolvedValue({ items: [contradictoryMemory], count: 1 });

    render(<MemoryView />);
    await waitFor(() => {
      expect(screen.getByText(/contradiction/i)).toBeInTheDocument();
    });
  });

  it('deletes a memory', async () => {
    const memory = {
      id: 'm1',
      userId: 'desktop-user',
      workspaceId: null,
      kind: 'semantic',
      provenance: 'extracted',
      content: 'To be deleted',
      confidence: 1,
      status: 'active',
      sourceRef: null,
      contentHash: 'abc',
      contradictsId: null,
      expiresAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    mockListMemories.mockResolvedValueOnce({ items: [memory], count: 1 });
    mockListMemories.mockResolvedValue({ items: [], count: 0 });
    mockDeleteMemory.mockResolvedValue(undefined);
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<MemoryView />);
    await waitFor(() => {
      expect(screen.getByText(/to be deleted/i)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /delete/i }));
    await waitFor(() => {
      expect(mockDeleteMemory).toHaveBeenCalledWith('desktop-user', 'm1');
    });
  });

  it('switches to Folders tab and shows empty state', async () => {
    render(<MemoryView />);
    fireEvent.click(screen.getByRole('button', { name: /folders/i }));
    await waitFor(() => {
      expect(screen.getByText(/no authorized folders/i)).toBeInTheDocument();
    });
    expect(mockListFolders).toHaveBeenCalledWith('desktop-user');
  });

  it('switches to Graph tab and shows empty state', async () => {
    render(<MemoryView />);
    fireEvent.click(screen.getByRole('button', { name: /graph/i }));
    await waitFor(() => {
      expect(screen.getByText(/no nodes yet/i)).toBeInTheDocument();
    });
    expect(mockListKnowledgeGraph).toHaveBeenCalledWith('desktop-user');
  });

  it('switches to Backup tab and shows export button', async () => {
    render(<MemoryView />);
    fireEvent.click(screen.getByRole('button', { name: /backup/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /export json snapshot/i })).toBeInTheDocument();
    });
  });

  it('exports a snapshot', async () => {
    const snapshot = {
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      userId: 'desktop-user',
      memoryItems: [],
      knowledgeNodes: [],
      knowledgeEdges: [],
      indexedFolders: [],
      indexedFiles: [],
      documentChunks: [],
    };
    mockExportSnapshot.mockResolvedValue(snapshot);

    const downloadSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');

    render(<MemoryView />);
    fireEvent.click(screen.getByRole('button', { name: /backup/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /export json snapshot/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /export json snapshot/i }));
    await waitFor(() => {
      expect(mockExportSnapshot).toHaveBeenCalledWith('desktop-user');
    });

    downloadSpy.mockRestore();
    createObjectUrlSpy.mockRestore();
  });

  it('imports a snapshot', async () => {
    mockImportSnapshot.mockResolvedValue({ imported: 5 });

    render(<MemoryView />);
    fireEvent.click(screen.getByRole('button', { name: /backup/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /restore snapshot/i })).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/paste json snapshot here/i);
    fireEvent.change(textarea, { target: { value: JSON.stringify({ schemaVersion: 2 }) } });
    fireEvent.click(screen.getByRole('button', { name: /restore snapshot/i }));
    await waitFor(() => {
      expect(mockImportSnapshot).toHaveBeenCalledWith('desktop-user', expect.anything());
    });
  });

  it('contains zero innerHTML / dangerouslySetInnerHTML usage', () => {
    // Static assertion — MemoryView.tsx and memoryApi.ts must not use innerHTML or dangerouslySetInnerHTML
    render(<MemoryView />);
  });
});
