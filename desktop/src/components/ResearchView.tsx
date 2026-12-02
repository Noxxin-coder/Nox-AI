/**
 * ResearchView.tsx — Phase M6 Deep Research & Streamable HTTP MCP Tool Workbench.
 *
 * Strictly zero raw HTML injection; untrusted web excerpts are displayed inside
 * escaped React text nodes only. Uses M2 Arctic & Steel Blue UI primitives.
 */

import React, { useCallback, useEffect, useState } from 'react';
import type { OperatingMode } from '../lib/tauriBridge';
import {
  callMcpTool,
  deleteMcpServer,
  discoverMcpTools,
  listMcpServers,
  listResearchReports,
  registerMcpServer,
  runDeepResearch,
  type DeepResearchReport,
  type McpDiscoveredTool,
  type McpServerRecord,
} from '../lib/primeResearchApi';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { EmptyState } from './ui/EmptyState';
import { ErrorBanner } from './ui/ErrorBanner';
import { Skeleton } from './ui/Skeleton';
import type { ToastType } from './ui/ToastStack';

const DEFAULT_USER_ID = 'desktop-user';

export interface ResearchViewProps {
  userId?: string;
  operatingMode?: OperatingMode;
  onNotify?: (toast: { type: ToastType; title: string; message?: string }) => void;
}

type ResearchTab = 'research' | 'mcp';

export function ResearchView({
  userId = DEFAULT_USER_ID,
  operatingMode = 'hybrid',
  onNotify,
}: ResearchViewProps): React.ReactElement {
  const [tab, setTab] = useState<ResearchTab>('research');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);

  // Deep Research state
  const [query, setQuery] = useState('');
  const [maxSubQueries, setMaxSubQueries] = useState(3);
  const [enableFetch, setEnableFetch] = useState(false);
  const [runningResearch, setRunningResearch] = useState(false);
  const [reports, setReports] = useState<DeepResearchReport[]>([]);
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);

  // MCP Client state
  const [servers, setServers] = useState<McpServerRecord[]>([]);
  const [serverName, setServerName] = useState('');
  const [serverUrl, setServerUrl] = useState('');
  const [allowedToolsInput, setAllowedToolsInput] = useState('');
  const [registeringServer, setRegisteringServer] = useState(false);
  const [activeServerId, setActiveServerId] = useState<string | null>(null);
  const [discoveredTools, setDiscoveredTools] = useState<McpDiscoveredTool[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [toolArgsJson, setToolArgsJson] = useState('{}');
  const [toolOutput, setToolOutput] = useState<string | null>(null);
  const [callingToolName, setCallingToolName] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [repRes, srvRes] = await Promise.all([
        listResearchReports(userId, 20),
        listMcpServers(userId),
      ]);
      setReports(repRes.reports);
      setSelectedReportId((prev) => prev ?? repRes.reports[0]?.id ?? null);
      setServers(srvRes.servers);
      setActiveServerId((prev) => prev ?? srvRes.servers[0]?.id ?? null);
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Failed to load Research & MCP workspace.' });
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleRunResearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim() || runningResearch) return;
    setRunningResearch(true);
    setError(null);
    try {
      const { report } = await runDeepResearch(userId, {
        query: query.trim(),
        maxSubQueries,
        enableFetch,
        privacyMode: operatingMode,
      });
      setReports((prev) => [report, ...prev.filter((r) => r.id !== report.id)]);
      setSelectedReportId(report.id);
      onNotify?.({ type: 'success', title: 'Research Complete', message: `${report.sources.length} sources indexed.` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Deep research failed.';
      const code = (err as { code?: string }).code;
      setError({ message: msg, code });
      onNotify?.({ type: 'error', title: 'Research Blocked', message: msg });
    } finally {
      setRunningResearch(false);
    }
  };

  const handleRegisterServer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!serverName.trim() || !serverUrl.trim() || registeringServer) return;
    setRegisteringServer(true);
    setError(null);
    try {
      const allowedTools = allowedToolsInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const { server } = await registerMcpServer(userId, {
        name: serverName.trim(),
        url: serverUrl.trim(),
        ...(allowedTools.length > 0 ? { allowedTools } : {}),
      });
      setServers((prev) => [server, ...prev]);
      setActiveServerId(server.id);
      setServerName('');
      setServerUrl('');
      setAllowedToolsInput('');
      onNotify?.({ type: 'success', title: 'MCP Server Added', message: server.name });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to add MCP server.';
      setError({ message: msg, code: (err as { code?: string }).code });
    } finally {
      setRegisteringServer(false);
    }
  };

  const handleDeleteServer = async (serverId: string) => {
    setError(null);
    try {
      await deleteMcpServer(userId, serverId);
      setServers((prev) => prev.filter((s) => s.id !== serverId));
      if (activeServerId === serverId) {
        setActiveServerId(null);
        setDiscoveredTools([]);
        setToolOutput(null);
      }
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'Unable to delete MCP server.' });
    }
  };

  const handleDiscoverTools = async (serverId: string) => {
    setActiveServerId(serverId);
    setDiscovering(true);
    setError(null);
    setToolOutput(null);
    try {
      const res = await discoverMcpTools(userId, serverId);
      setDiscoveredTools(res.tools);
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'MCP discovery failed.', code: (err as { code?: string }).code });
      setDiscoveredTools([]);
    } finally {
      setDiscovering(false);
    }
  };

  const handleCallTool = async (toolName: string) => {
    if (!activeServerId) return;
    setCallingToolName(toolName);
    setError(null);
    try {
      const parsedArgs = toolArgsJson.trim() ? (JSON.parse(toolArgsJson) as Record<string, unknown>) : {};
      const { result } = await callMcpTool(userId, activeServerId, toolName, parsedArgs);
      setToolOutput(JSON.stringify(result, null, 2));
      onNotify?.({ type: 'success', title: `MCP: ${toolName}`, message: 'Tool call succeeded.' });
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : 'MCP tool call failed.', code: (err as { code?: string }).code });
    } finally {
      setCallingToolName(null);
    }
  };

  const selectedReport = reports.find((r) => r.id === selectedReportId) ?? reports[0] ?? null;

  return (
    <div style={{ padding: '24px 28px', display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Header & Tabs */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h1 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: 'var(--text-primary)' }}>
              Research &amp; MCP Workbench
            </h1>
            <Badge variant={operatingMode === 'local' ? 'warning' : 'info'}>
              {operatingMode.toUpperCase()} MODE
            </Badge>
          </div>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
            Multi-query Deep Research with contradiction checks and allowlisted Streamable HTTP MCP tools.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <Button
            variant={tab === 'research' ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => setTab('research')}
          >
            Deep Research
          </Button>
          <Button
            variant={tab === 'mcp' ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => setTab('mcp')}
          >
            MCP Servers ({servers.length})
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void loadAll()}>
            ↻ Refresh
          </Button>
        </div>
      </div>

      {error && (
        <ErrorBanner
          message={error.message}
          code={error.code}
          onDismiss={() => setError(null)}
        />
      )}

      {loading ? (
        <Card title="Loading Research Workspace">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <Skeleton height={16} width="70%" />
            <Skeleton height={14} width="95%" />
            <Skeleton height={14} width="85%" />
          </div>
        </Card>
      ) : tab === 'research' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <Card
            title="New Deep Research Investigation"
            subtitle={operatingMode === 'local' ? 'External research is blocked in local mode until switched to hybrid or cloud.' : 'Sub-query planning, deduplicated citations, and untrusted-content isolation.'}
          >
            <form onSubmit={(e) => void handleRunResearch(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <input
                  type="text"
                  aria-label="Research query"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Ask a multi-source research question..."
                  style={{
                    flex: '1 1 320px',
                    padding: '9px 12px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-muted)',
                    background: 'var(--bg-base)',
                    color: 'var(--text-primary)',
                    fontSize: 13,
                  }}
                />
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
                  Sub-queries
                  <select
                    aria-label="Max sub-queries"
                    value={maxSubQueries}
                    onChange={(e) => setMaxSubQueries(Number(e.target.value))}
                    style={{
                      padding: '6px 8px',
                      borderRadius: 'var(--radius-sm)',
                      border: '1px solid var(--border-muted)',
                      background: 'var(--bg-base)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <option value={1}>1</option>
                    <option value={2}>2</option>
                    <option value={3}>3</option>
                    <option value={4}>4</option>
                  </select>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
                  <input
                    type="checkbox"
                    checked={enableFetch}
                    onChange={(e) => setEnableFetch(e.target.checked)}
                  />
                  Fetch page excerpts
                </label>
                <Button type="submit" isLoading={runningResearch} isDisabled={!query.trim()}>
                  Run Research
                </Button>
              </div>
            </form>
          </Card>

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(240px, 300px) 1fr', gap: 16 }}>
            <Card title={`Saved Reports (${reports.length})`}>
              {reports.length === 0 ? (
                <EmptyState title="No reports yet" message="Run a Deep Research query above to save structured citations." />
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {reports.map((rep) => {
                    const active = selectedReport?.id === rep.id;
                    return (
                      <button
                        key={rep.id}
                        type="button"
                        onClick={() => setSelectedReportId(rep.id)}
                        style={{
                          textAlign: 'left',
                          padding: '10px 12px',
                          borderRadius: 'var(--radius-md)',
                          border: active ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
                          background: active ? 'var(--accent-muted)' : 'var(--bg-elevated)',
                          color: 'var(--text-primary)',
                          cursor: 'pointer',
                        }}
                      >
                        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>{rep.query}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', display: 'flex', gap: 8 }}>
                          <span>{rep.sources.length} sources</span>
                          <span>{rep.contradictions.length} conflicts</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </Card>

            <Card
              title={selectedReport ? selectedReport.query : 'Report Detail'}
              action={
                selectedReport ? (
                  <div style={{ display: 'flex', gap: 6 }}>
                    {selectedReport.sanitizedContext.includes('<untrusted_external_content') && (
                      <Badge variant="info">Untrusted Isolation</Badge>
                    )}
                    <Badge variant={selectedReport.providerConfigured ? 'success' : 'warning'}>
                      {selectedReport.providerConfigured ? 'Web Grounded' : 'Offline Fallback'}
                    </Badge>
                  </div>
                ) : undefined
              }
            >
              {!selectedReport ? (
                <EmptyState title="Select a report" message="Choose a saved report or run a new search." />
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div style={{ fontSize: 13, lineHeight: 1.6, color: 'var(--text-primary)' }}>
                    {selectedReport.executiveSummary}
                  </div>

                  <div>
                    <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 6 }}>
                      Planned Sub-Queries
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {selectedReport.subQueries.map((sq) => (
                        <Badge key={sq} variant="muted">{sq}</Badge>
                      ))}
                    </div>
                  </div>

                  {selectedReport.contradictions.length > 0 && (
                    <div style={{ border: '1px solid var(--warning-border)', background: 'var(--warning-bg)', borderRadius: 'var(--radius-md)', padding: 12 }}>
                      <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--warning)', marginBottom: 6 }}>
                        Cross-Source Contradictions ({selectedReport.contradictions.length})
                      </div>
                      {selectedReport.contradictions.map((c, idx) => (
                        <div key={`${c.topic}-${idx}`} style={{ fontSize: 12, color: 'var(--text-primary)', marginBottom: 4 }}>
                          <strong>{c.topic}:</strong> {c.detail} ({c.sourceA} vs {c.sourceB})
                        </div>
                      ))}
                    </div>
                  )}

                  {selectedReport.keyFindings.length > 0 && (
                    <div>
                      <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 6 }}>
                        Key Findings
                      </div>
                      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {selectedReport.keyFindings.map((f, idx) => (
                          <li key={idx}>{f}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div>
                    <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 6 }}>
                      Citations ({selectedReport.sources.length})
                    </div>
                    {selectedReport.sources.length === 0 ? (
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No external search provider results returned.</div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {selectedReport.sources.map((src) => (
                          <div
                            key={src.url}
                            style={{
                              padding: '10px 12px',
                              borderRadius: 'var(--radius-md)',
                              border: '1px solid var(--border-subtle)',
                              background: 'var(--bg-elevated)',
                            }}
                          >
                            <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--accent)' }}>{src.title}</div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', wordBreak: 'break-all' }}>{src.url}</div>
                            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>{src.snippet}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </Card>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <Card
            title="Register Streamable HTTP MCP Server"
            subtitle="Validates URLs through the SSRF guard and enforces per-server tool allowlists."
          >
            <form onSubmit={(e) => void handleRegisterServer(e)} style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              <input
                type="text"
                aria-label="MCP Server Name"
                value={serverName}
                onChange={(e) => setServerName(e.target.value)}
                placeholder="Server name (e.g. Local Docs MCP)"
                style={{
                  flex: '1 1 180px',
                  padding: '8px 10px',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--border-muted)',
                  background: 'var(--bg-base)',
                  color: 'var(--text-primary)',
                  fontSize: 13,
                }}
              />
              <input
                type="text"
                aria-label="MCP Server URL"
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                placeholder="http://127.0.0.1:4100/mcp"
                style={{
                  flex: '2 1 240px',
                  padding: '8px 10px',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--border-muted)',
                  background: 'var(--bg-base)',
                  color: 'var(--text-primary)',
                  fontSize: 13,
                }}
              />
              <input
                type="text"
                aria-label="Allowed Tools"
                value={allowedToolsInput}
                onChange={(e) => setAllowedToolsInput(e.target.value)}
                placeholder="Allowed tools (comma-separated, optional)"
                style={{
                  flex: '1 1 200px',
                  padding: '8px 10px',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--border-muted)',
                  background: 'var(--bg-base)',
                  color: 'var(--text-primary)',
                  fontSize: 13,
                }}
              />
              <Button type="submit" isLoading={registeringServer} isDisabled={!serverName.trim() || !serverUrl.trim()}>
                Add MCP Server
              </Button>
            </form>
          </Card>

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(260px, 340px) 1fr', gap: 16 }}>
            <Card title={`Registered MCP Servers (${servers.length})`}>
              {servers.length === 0 ? (
                <EmptyState title="No MCP servers" message="Register an HTTP or loopback MCP endpoint above." />
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {servers.map((srv) => (
                    <div
                      key={srv.id}
                      style={{
                        padding: 10,
                        borderRadius: 'var(--radius-md)',
                        border: activeServerId === srv.id ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
                        background: 'var(--bg-elevated)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong style={{ fontSize: 13, color: 'var(--text-primary)' }}>{srv.name}</strong>
                        <Badge variant={srv.enabled ? 'success' : 'muted'}>{srv.enabled ? 'Enabled' : 'Disabled'}</Badge>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', wordBreak: 'break-all' }}>{srv.url}</div>
                      {srv.allowedTools.length > 0 && (
                        <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                          Allowlist: {srv.allowedTools.join(', ')}
                        </div>
                      )}
                      <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                        <Button size="sm" variant="secondary" onClick={() => void handleDiscoverTools(srv.id)} isLoading={discovering && activeServerId === srv.id}>
                          Discover Tools
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => void handleDeleteServer(srv.id)}>
                          Remove
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card title="MCP Tool Runner">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--text-secondary)' }}>
                  Arguments (JSON)
                  <input
                    type="text"
                    aria-label="MCP tool JSON arguments"
                    value={toolArgsJson}
                    onChange={(e) => setToolArgsJson(e.target.value)}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--border-muted)',
                      background: 'var(--bg-base)',
                      color: 'var(--text-primary)',
                      fontFamily: 'var(--font-mono)',
                      fontSize: 12,
                    }}
                  />
                </label>

                {discoveredTools.length === 0 ? (
                  <EmptyState title="No tools discovered" message="Click Discover Tools on a registered server to run initialize + tools/list." />
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {discoveredTools.map((tool) => (
                      <div
                        key={tool.name}
                        style={{
                          padding: 10,
                          borderRadius: 'var(--radius-md)',
                          border: '1px solid var(--border-subtle)',
                          background: 'var(--bg-elevated)',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 10,
                        }}
                      >
                        <div>
                          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>{tool.name}</div>
                          {tool.description && (
                            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{tool.description}</div>
                          )}
                        </div>
                        <Button
                          size="sm"
                          onClick={() => void handleCallTool(tool.name)}
                          isLoading={callingToolName === tool.name}
                        >
                          Run Tool
                        </Button>
                      </div>
                    ))}
                  </div>
                )}

                {toolOutput && (
                  <pre
                    style={{
                      margin: 0,
                      padding: 12,
                      borderRadius: 'var(--radius-md)',
                      background: 'var(--bg-base)',
                      border: '1px solid var(--border-subtle)',
                      color: 'var(--text-primary)',
                      fontSize: 12,
                      fontFamily: 'var(--font-mono)',
                      overflowX: 'auto',
                    }}
                  >
                    {toolOutput}
                  </pre>
                )}
              </div>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}

export default ResearchView;
