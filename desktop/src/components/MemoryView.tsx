/**
 * MemoryView.tsx — Phase M3 Desktop Memory Hub.
 *
 * Four sub-tabs: Memories, Authorized Folders, Knowledge Graph, Backup & Restore.
 * Calls /api/v1/memory/v2/* via memoryApi.ts using sidecar credentials from
 * getSidecarCredentials(). No direct DOM HTML injection. Zero tokens
 * in localStorage. M2 semantic token palette only (Arctic & Steel Blue).
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Badge,
  Card,
  EmptyState,
  ErrorBanner,
  Skeleton,
  ToastStack,
  useToasts,
} from './ui/index';
import {
  createMemory,
  deleteMemory,
  exportSnapshot,
  addKnowledgeEdge,
  addKnowledgeNode,
  importSnapshot,
  listFolders,
  listKnowledgeGraph,
  listMemories,
  reindexFolder,
  createFolder,
  updateMemory,
  deleteFolder,
  type IndexedFolder,
  type KnowledgeEdge,
  type KnowledgeNode,
  type SearchResult,
  type FolderStats,
} from '../lib/memoryApi';

type Tab = 'memories' | 'folders' | 'graph' | 'backup';

const DEFAULT_USER_ID = 'desktop-user';

function toTitleCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');
}

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export function MemoryView(): React.ReactElement {
  const { addToast } = useToasts();
  const [tab, setTab] = useState<Tab>('memories');
  const [loading, setLoading] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);

  // Memories tab state
  const [memories, setMemories] = useState<SearchResult[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterKind, setFilterKind] = useState<string | null>(null);
  const [filterProvenance, setFilterProvenance] = useState<string | null>(null);
  const [createContent, setCreateContent] = useState('');
  const [createKind, setCreateKind] = useState('semantic');
  const [createProvenance, setCreateProvenance] = useState('extracted');
  const [editId, setEditId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');

  // Folders tab state
  const [folders, setFolders] = useState<IndexedFolder[]>([]);
  const [folderPath, setFolderPath] = useState('');

  // Graph tab state
  const [nodes, setNodes] = useState<KnowledgeNode[]>([]);
  const [edges, setEdges] = useState<KnowledgeEdge[]>([]);
  const [graphEntityType, setGraphEntityType] = useState('concept');
  const [graphName, setGraphName] = useState('');
  const [graphSourceNode, setGraphSourceNode] = useState('');
  const [graphTargetNode, setGraphTargetNode] = useState('');
  const [graphRelation, setGraphRelation] = useState('related_to');

  // Backup tab state
  const [importJson, setImportJson] = useState('');

  const isLoading = (key: string) => Boolean(loading[key]);
  const setLoadingState = (key: string, value: boolean) => {
    setLoading((prev) => ({ ...prev, [key]: value }));
  };

  const showError = useCallback((message: string) => {
    setError(message);
    addToast({ type: 'error', title: 'Memory Error', message, duration: 6000 });
  }, [addToast]);

  const showSuccess = useCallback((message: string) => {
    addToast({ type: 'success', title: 'Memory', message, duration: 3000 });
  }, [addToast]);

  // ── Memories tab ────────────────────────────────────────────────────────────

  const loadMemories = useCallback(async () => {
    setLoadingState('memories', true);
    setError(null);
    try {
      const result = await listMemories({
        userId: DEFAULT_USER_ID,
        query: searchQuery,
        kind: filterKind,
        provenance: filterProvenance,
        limit: 50,
      });
      setMemories(result.items);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load memories.';
      showError(message);
    } finally {
      setLoadingState('memories', false);
    }
  }, [searchQuery, filterKind, filterProvenance, showError]);

  useEffect(() => {
    loadMemories();
  }, [loadMemories]);

  const handleCreateMemory = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createContent.trim()) return;
    setLoadingState('create', true);
    try {
      await createMemory({
        userId: DEFAULT_USER_ID,
        content: createContent,
        kind: createKind as any,
        provenance: createProvenance as any,
      });
      setCreateContent('');
      setCreateKind('semantic');
      setCreateProvenance('extracted');
      showSuccess('Memory created.');
      await loadMemories();
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Failed to create memory.');
    } finally {
      setLoadingState('create', false);
    }
  }, [createContent, createKind, createProvenance, loadMemories, showError]);

  const handleUpdateMemory = useCallback(async (id: string) => {
    const content = editContent.trim();
    if (!content) return;
    setLoadingState(`edit-${id}`, true);
    try {
      await updateMemory(DEFAULT_USER_ID, id, { content });
      setEditId(null);
      setEditContent('');
      showSuccess('Memory updated.');
      await loadMemories();
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Failed to update memory.');
    } finally {
      setLoadingState(`edit-${id}`, false);
    }
  }, [editContent, loadMemories, showError]);

  const handleDeleteMemory = useCallback(async (id: string) => {
    if (!window.confirm('Delete this memory?')) return;
    setLoadingState(`delete-${id}`, true);
    try {
      await deleteMemory(DEFAULT_USER_ID, id);
      showSuccess('Memory deleted.');
      await loadMemories();
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Failed to delete memory.');
    } finally {
      setLoadingState(`delete-${id}`, false);
    }
  }, [loadMemories, showError]);

  // Need updateMemory import - it's not imported yet. Let me add it.
  // Actually I'll import it below.

  // ── Folders tab ─────────────────────────────────────────────────────────────

  const loadFolders = useCallback(async () => {
    setLoadingState('folders', true);
    try {
      const result = await listFolders(DEFAULT_USER_ID);
      setFolders(result);
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Failed to load folders.');
    } finally {
      setLoadingState('folders', false);
    }
  }, [showError]);

  useEffect(() => {
    if (tab === 'folders') loadFolders();
  }, [tab, loadFolders]);

  const handleAddFolder = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderPath.trim()) return;
    setLoadingState('add-folder', true);
    try {
      await createFolder(DEFAULT_USER_ID, folderPath.trim());
      setFolderPath('');
      showSuccess('Folder authorized.');
      await loadFolders();
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Failed to authorize folder.');
    } finally {
      setLoadingState('add-folder', false);
    }
  }, [folderPath, loadFolders, showError]);

  // ── Graph tab ───────────────────────────────────────────────────────────────

  const loadGraph = useCallback(async () => {
    setLoadingState('graph', true);
    try {
      const result = await listKnowledgeGraph(DEFAULT_USER_ID);
      setNodes(result.nodes);
      setEdges(result.edges);
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Failed to load knowledge graph.');
    } finally {
      setLoadingState('graph', false);
    }
  }, [showError]);

  useEffect(() => {
    if (tab === 'graph') loadGraph();
  }, [tab, loadGraph]);

  const handleAddNode = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!graphName.trim()) return;
    setLoadingState('add-node', true);
    try {
      await addKnowledgeNode({
        userId: DEFAULT_USER_ID,
        workspaceId: null,
        entityType: graphEntityType,
        name: graphName,
      });
      setGraphName('');
      showSuccess('Node added.');
      await loadGraph();
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Failed to add node.');
    } finally {
      setLoadingState('add-node', false);
    }
  }, [graphEntityType, graphName, loadGraph, showError]);

  const handleAddEdge = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!graphSourceNode.trim() || !graphTargetNode.trim() || !graphRelation.trim()) return;
    setLoadingState('add-edge', true);
    try {
      await addKnowledgeEdge({
        userId: DEFAULT_USER_ID,
        sourceNodeId: graphSourceNode,
        targetNodeId: graphTargetNode,
        relation: graphRelation,
      });
      setGraphSourceNode('');
      setGraphTargetNode('');
      setGraphRelation('related_to');
      showSuccess('Relation added.');
      await loadGraph();
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Failed to add relation.');
    } finally {
      setLoadingState('add-edge', false);
    }
  }, [graphSourceNode, graphTargetNode, graphRelation, loadGraph, showError]);

  // ── Backup tab ──────────────────────────────────────────────────────────────

  const handleExport = useCallback(async () => {
    setLoadingState('export', true);
    try {
      const snapshot = await exportSnapshot(DEFAULT_USER_ID);
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `noxxin-memory-${snapshot.exportedAt.slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showSuccess(`Exported ${snapshot.memoryItems.length} memories.`);
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Failed to export snapshot.');
    } finally {
      setLoadingState('export', false);
    }
  }, [showError]);

  const handleImport = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importJson.trim()) return;
    setLoadingState('import', true);
    try {
      const snapshot = JSON.parse(importJson);
      const result = await importSnapshot(DEFAULT_USER_ID, snapshot);
      setImportJson('');
      showSuccess(`Imported ${result.imported} items.`);
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Failed to import snapshot.');
    } finally {
      setLoadingState('import', false);
    }
  }, [importJson, showError]);

  // ── Render ──────────────────────────────────────────────────────────────────

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        background: 'var(--bg-base)',
        color: 'var(--text-primary)',
        fontFamily: 'var(--font-sans)',
      }}
    >
      <ToastStack position="top-right" maxToasts={5} />

      {error && (
        <ErrorBanner message={error} dismissible onDismiss={() => setError(null)} />
      )}

      <div style={{ padding: '20px 24px', display: 'flex', gap: 8, borderBottom: '1px solid var(--border-subtle)' }}>
        {['memories', 'folders', 'graph', 'backup'].map((t) => (
          <Button
            key={t}
            variant={tab === t ? 'primary' : 'ghost'}
            size="sm"
            onClick={() => setTab(t as Tab)}
            style={{ textTransform: 'none', fontSize: 13 }}
          >
            {toTitleCase(t)}
          </Button>
        ))}
      </div>

      <div style={{ flex: 1, overflow: 'auto', padding: '20px 24px', display: 'grid', gridTemplateColumns: '1fr', gap: 16 }}>
        {tab === 'memories' && (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 240px', gap: 16, alignItems: 'end' }}>
              <Card title="Search Memories" subtitle="Hybrid BM25 + vector search across your memory store." padded>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <input
                    type="text"
                    placeholder="Search memories…"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    style={{
                      flex: 1, minWidth: 200, padding: '8px 12px', border: '1px solid var(--border-muted)',
                      borderRadius: 'var(--radius-md)', background: 'var(--bg-panel)', color: 'var(--text-primary)',
                      fontSize: 13, fontFamily: 'var(--font-sans)',
                    }}
                  />
                  <select
                    value={filterKind ?? ''}
                    onChange={(e) => setFilterKind(e.target.value || null)}
                    style={{
                      padding: '8px 12px', border: '1px solid var(--border-muted)', borderRadius: 'var(--radius-md)',
                      background: 'var(--bg-panel)', color: 'var(--text-primary)', fontSize: 13,
                    }}
                  >
                    <option value="">All kinds</option>
                    {['semantic', 'preference', 'conversation', 'project', 'technical', 'document'].map((k) => (
                      <option key={k} value={k}>{toTitleCase(k)}</option>
                    ))}
                  </select>
                  <select
                    value={filterProvenance ?? ''}
                    onChange={(e) => setFilterProvenance(e.target.value || null)}
                    style={{
                      padding: '8px 12px', border: '1px solid var(--border-muted)', borderRadius: 'var(--radius-md)',
                      background: 'var(--bg-panel)', color: 'var(--text-primary)', fontSize: 13,
                    }}
                  >
                    <option value="">All provenance</option>
                    {['user_explicit', 'extracted', 'retrieved', 'inferred'].map((p) => (
                      <option key={p} value={p}>{toTitleCase(p)}</option>
                    ))}
                  </select>
                </div>
                {isLoading('memories') ? (
                  <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
                    <Skeleton style={{ height: 14, width: '40%' }} />
                    <Skeleton style={{ height: 14, width: '25%' }} />
                  </div>
                ) : memories.length === 0 ? (
                  <EmptyState title="No memories" message="Create your first memory or run a search." />
                ) : (
                  <div style={{ marginTop: 12, maxHeight: 400, overflowY: 'auto' }}>
                    {memories.map((m) => (
                      <Card key={m.id} padded style={{ padding: '10px 14px', marginBottom: 8 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--text-primary)', marginBottom: 2 }}>
                              {m.content}
                            </div>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              <Badge variant="muted" size="sm">{m.kind}</Badge>
                              <Badge variant="muted" size="sm">{m.provenance}</Badge>
                              <Badge variant="info" size="sm">{Math.round(m.confidence * 100)}%</Badge>
                              {m.contradictsId && <Badge variant="warning" size="sm">contradiction</Badge>}
                              {m.uncertaintyNotice && (
                                <Badge variant="warning" size="sm" title={m.uncertaintyNotice}>
                                  uncertain
                                </Badge>
                              )}
                            </div>
                            {m.uncertaintyNotice && (
                              <p style={{ fontSize: 11, color: 'var(--warning)', marginTop: 4, lineHeight: 1.4 }}>
                                {m.uncertaintyNotice}
                              </p>
                            )}
                          </div>
                          <div style={{ display: 'flex', gap: 6 }}>
                            {editId === m.id ? (
                              <>
                                <input
                                  type="text"
                                  value={editContent}
                                  onChange={(e) => setEditContent(e.target.value)}
                                  style={{
                                    padding: '6px 10px', border: '1px solid var(--border-accent)', borderRadius: 'var(--radius-md)',
                                    background: 'var(--bg-panel)', color: 'var(--text-primary)', fontSize: 12, flex: 1, minWidth: 0,
                                  }}
                                />
                                <Button variant="ghost" size="sm" onClick={() => handleUpdateMemory(m.id)} isLoading={isLoading(`edit-${m.id}`)}>Save</Button>
                                <Button variant="ghost" size="sm" onClick={() => { setEditId(null); setEditContent(''); }}>Cancel</Button>
                              </>
                            ) : (
                              <>
                                <Button variant="ghost" size="sm" onClick={() => { setEditId(m.id); setEditContent(m.content); }} style={{ padding: '4px 8px', fontSize: 12 }}>Edit</Button>
                                <Button variant="danger" size="sm" onClick={() => handleDeleteMemory(m.id)} isLoading={isLoading(`delete-${m.id}`)} style={{ padding: '4px 8px', fontSize: 12 }}>Delete</Button>
                              </>
                            )}
                          </div>
                        </div>
                        <div style={{ marginTop: 6, fontSize: 11, color: 'var(--text-muted)' }}>
                          {formatDate(m.createdAt)} · {m.status}
                        </div>
                      </Card>
                    ))}
                  </div>
                )}
              </Card>

              <Card title="Create Memory" subtitle="Add a new memory record to your store." padded>
                <form onSubmit={handleCreateMemory} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <textarea
                    placeholder="What should I remember?"
                    value={createContent}
                    onChange={(e) => setCreateContent(e.target.value)}
                    rows={3}
                    style={{
                      width: '100%', padding: '10px 12px', border: '1px solid var(--border-muted)', borderRadius: 'var(--radius-md)',
                      background: 'var(--bg-panel)', color: 'var(--text-primary)', fontSize: 13, fontFamily: 'var(--font-sans)',
                      resize: 'vertical',
                    }}
                  />
                  <div style={{ display: 'flex', gap: 10 }}>
                    <select
                      value={createKind}
                      onChange={(e) => setCreateKind(e.target.value)}
                      style={{
                        flex: 1, padding: '8px 12px', border: '1px solid var(--border-muted)', borderRadius: 'var(--radius-md)',
                        background: 'var(--bg-panel)', color: 'var(--text-primary)', fontSize: 12,
                      }}
                    >
                      {['semantic', 'preference', 'conversation', 'project', 'technical', 'document'].map((k) => (
                        <option key={k} value={k}>{toTitleCase(k)}</option>
                      ))}
                    </select>
                    <select
                      value={createProvenance}
                      onChange={(e) => setCreateProvenance(e.target.value)}
                      style={{
                        flex: 1, padding: '8px 12px', border: '1px solid var(--border-muted)', borderRadius: 'var(--radius-md)',
                        background: 'var(--bg-panel)', color: 'var(--text-primary)', fontSize: 12,
                      }}
                    >
                      {['user_explicit', 'extracted', 'retrieved', 'inferred'].map((p) => (
                        <option key={p} value={p}>{toTitleCase(p)}</option>
                      ))}
                    </select>
                  </div>
                  <Button variant="primary" type="submit" isLoading={isLoading('create')} disabled={!createContent.trim()}>
                    Save Memory
                  </Button>
                </form>
              </Card>
            </div>
          </>
        )}

        {tab === 'folders' && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 260px', gap: 16 }}>
            <Card title="Authorized Folders" subtitle="Folders indexed into your memory store." padded>
              {isLoading('folders') ? (
                <div style={{ padding: 20, display: 'flex', gap: 8 }}>
                  <Skeleton style={{ height: 14, width: '30%' }} />
                  <Skeleton style={{ height: 14, width: '20%' }} />
                </div>
              ) : folders.length === 0 ? (
                <EmptyState title="No authorized folders" message="Add a folder to begin indexing files into memory." />
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {folders.map((f) => (
                    <Card key={f.id} padded style={{ padding: '10px 14px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                        <div>
                          <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--text-primary)' }}>{f.rootPath}</div>
                          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                            {f.fileCount} files · {f.chunkCount} chunks · {formatDate(f.lastIndexedAt)}
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <Button variant="ghost" size="sm" onClick={() => {}}>Browse</Button>
                          <Button variant="secondary" size="sm" onClick={() => {
                            setLoadingState(`reindex-${f.id}`, true);
                            reindexFolder(DEFAULT_USER_ID, f.id)
                              .then((stats: FolderStats) => {
                                showSuccess(`Re-indexed: ${stats.scanned} scanned, ${stats.updated} updated, ${stats.removed} removed.`);
                                return loadFolders();
                              })
                              .catch((err) => showError(err instanceof Error ? err.message : 'Re-index failed.'))
                              .finally(() => setLoadingState(`reindex-${f.id}`, false));
                          }} isLoading={isLoading(`reindex-${f.id}`)}>Re-index</Button>
                          <Button variant="danger" size="sm" onClick={() => {
                            if (!window.confirm('Revoke this folder?')) return;
                            setLoadingState(`revoke-${f.id}`, true);
                            deleteFolder(DEFAULT_USER_ID, f.id)
                              .then(() => {
                                showSuccess('Folder revoked.');
                                return loadFolders();
                              })
                              .catch((err) => showError(err instanceof Error ? err.message : 'Failed to revoke folder.'))
                              .finally(() => setLoadingState(`revoke-${f.id}`, false));
                          }}>Revoke</Button>
                        </div>
                      </div>
                    </Card>
                  ))}
                </div>
              )}
            </Card>

            <Card title="Add Folder" subtitle="Authorize a folder for memory indexing." padded>
              <form onSubmit={handleAddFolder} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <input
                  type="text"
                  placeholder="/path/to/folder"
                  value={folderPath}
                  onChange={(e) => setFolderPath(e.target.value)}
                  style={{
                    padding: '10px 12px', border: '1px solid var(--border-muted)', borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-panel)', color: 'var(--text-primary)', fontSize: 13,
                  }}
                />
                <Button variant="primary" disabled={!folderPath.trim()} style={{ width: '100%' }}>
                  Authorize Folder
                </Button>
              </form>
            </Card>
          </div>
        )}

        {tab === 'graph' && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 260px', gap: 16 }}>
            <Card title="Knowledge Graph" subtitle="Entity nodes and directed relations." padded>
              {isLoading('graph') ? (
                <div style={{ padding: 20, display: 'flex', gap: 8 }}>
                  <Skeleton style={{ height: 14, width: '25%' }} />
                  <Skeleton style={{ height: 14, width: '20%' }} />
                </div>
              ) : (
                <div style={{ display: 'flex', gap: 16 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 8 }}>Nodes ({nodes.length})</div>
                    <div style={{ maxHeight: 300, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {nodes.map((n) => (
                        <div key={n.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 10px', background: 'var(--bg-panel)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)', fontSize: 12 }}>
                          <span>{n.name}</span>
                          <Badge variant="muted" size="sm">{n.entityType}</Badge>
                        </div>
                      ))}
                      {nodes.length === 0 && <div style={{ padding: 12, color: 'var(--text-muted)', fontSize: 12 }}>No nodes yet.</div>}
                    </div>
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 8 }}>Relations ({edges.length})</div>
                    <div style={{ maxHeight: 300, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {edges.map((e) => (
                        <div key={e.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 10px', background: 'var(--bg-panel)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)', fontSize: 12 }}>
                          <span>{e.sourceNodeId.slice(0, 8)} → {e.targetNodeId.slice(0, 8)}</span>
                          <Badge variant="info" size="sm">{e.relation}</Badge>
                        </div>
                      ))}
                      {edges.length === 0 && <div style={{ padding: 12, color: 'var(--text-muted)', fontSize: 12 }}>No relations yet.</div>}
                    </div>
                  </div>
                </div>
              )}
            </Card>

            <Card title="Add Node / Relation" subtitle="Build your knowledge graph manually." padded>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>Add Node</div>
                  <select
                    value={graphEntityType}
                    onChange={(e) => setGraphEntityType(e.target.value)}
                    style={{ padding: '8px 12px', border: '1px solid var(--border-muted)', borderRadius: 'var(--radius-md)', background: 'var(--bg-panel)', color: 'var(--text-primary)', fontSize: 12 }}
                  >
                    {['concept', 'person', 'organization', 'location', 'event', 'thing'].map((t) => (
                      <option key={t} value={t}>{toTitleCase(t)}</option>
                    ))}
                  </select>
                  <input
                    type="text"
                    placeholder="Node name"
                    value={graphName}
                    onChange={(e) => setGraphName(e.target.value)}
                    style={{ padding: '8px 12px', border: '1px solid var(--border-muted)', borderRadius: 'var(--radius-md)', background: 'var(--bg-panel)', color: 'var(--text-primary)', fontSize: 12 }}
                  />
                  <Button variant="primary" onClick={handleAddNode} isLoading={isLoading('add-node')}>Add Node</Button>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>Add Relation</div>
                  <input
                    type="text"
                    placeholder="Source node name"
                    value={graphSourceNode}
                    onChange={(e) => setGraphSourceNode(e.target.value)}
                    style={{ padding: '8px 12px', border: '1px solid var(--border-muted)', borderRadius: 'var(--radius-md)', background: 'var(--bg-panel)', color: 'var(--text-primary)', fontSize: 12 }}
                  />
                  <input
                    type="text"
                    placeholder="Target node name"
                    value={graphTargetNode}
                    onChange={(e) => setGraphTargetNode(e.target.value)}
                    style={{ padding: '8px 12px', border: '1px solid var(--border-muted)', borderRadius: 'var(--radius-md)', background: 'var(--bg-panel)', color: 'var(--text-primary)', fontSize: 12 }}
                  />
                  <input
                    type="text"
                    placeholder="Relation (e.g. related_to)"
                    value={graphRelation}
                    onChange={(e) => setGraphRelation(e.target.value)}
                    style={{ padding: '8px 12px', border: '1px solid var(--border-muted)', borderRadius: 'var(--radius-md)', background: 'var(--bg-panel)', color: 'var(--text-primary)', fontSize: 12 }}
                  />
                  <Button variant="primary" onClick={handleAddEdge} isLoading={isLoading('add-edge')}>Add Relation</Button>
                </div>
              </div>
            </Card>
          </div>
        )}

        {tab === 'backup' && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 260px', gap: 16 }}>
            <Card title="Backup & Restore" subtitle="Export your memory store as JSON or import a previous snapshot." padded>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <Button variant="primary" onClick={handleExport} isLoading={isLoading('export')} style={{ width: '100%' }}>
                  Export JSON Snapshot
                </Button>
                <div style={{ paddingTop: 8, fontSize: 12, color: 'var(--text-muted)' }}>
                  Exports all memories, knowledge nodes/edges, and folder index state.
                </div>
              </div>
            </Card>

            <Card title="Restore from JSON" subtitle="Import a previously exported snapshot." padded>
              <form onSubmit={handleImport} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <textarea
                  placeholder="Paste JSON snapshot here…"
                  value={importJson}
                  onChange={(e) => setImportJson(e.target.value)}
                  rows={6}
                  style={{
                    width: '100%', padding: '10px 12px', border: '1px solid var(--border-muted)', borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-panel)', color: 'var(--text-primary)', fontSize: 12, fontFamily: 'var(--font-mono)', resize: 'vertical',
                  }}
                />
                <Button variant="primary" type="submit" isLoading={isLoading('import')} disabled={!importJson.trim()}>
                  Restore Snapshot
                </Button>
              </form>
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}
