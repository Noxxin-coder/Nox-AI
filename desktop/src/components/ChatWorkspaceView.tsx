/**
 * ChatWorkspaceView.tsx — Phase M5 Branching Streaming Chat, Context Budget & Canvas.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getSidecarStatus, type OperatingMode } from '../lib/tauriBridge';
import {
  createConversation,
  deleteConversation,
  forkConversation,
  getConversation,
  listConversations,
  listProviders,
  listSkills,
  streamConversationMessage,
  type ArtifactRecord,
  type AttachmentRecord,
  type ContextBudgetAllocation,
  type ConversationRecord,
  type MessageRecord,
} from '../lib/chatApi';
import { ArtifactCanvas } from './ArtifactCanvas';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { EmptyState } from './ui/EmptyState';
import { ErrorBanner } from './ui/ErrorBanner';
import { Skeleton } from './ui/Skeleton';
import type { ToastType } from './ui/ToastStack';

const DEFAULT_USER_ID = 'desktop-user';

export interface ChatWorkspaceViewProps {
  userId?: string;
  defaultOperatingMode?: OperatingMode;
  refreshKey?: number;
  onNotify?: (toast: { type: ToastType; title: string; message?: string }) => void;
}

export function ChatWorkspaceView({
  userId = DEFAULT_USER_ID,
  defaultOperatingMode = 'local',
  refreshKey = 0,
  onNotify,
}: ChatWorkspaceViewProps): React.ReactElement {
  const [conversations, setConversations] = useState<ConversationRecord[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [skills, setSkills] = useState<Array<{ id: string; name: string }>>([]);
  const [providers, setProviders] = useState<Array<{ id: string; configured: boolean }>>([]);

  const [mode, setMode] = useState('normal');
  const [skillId, setSkillId] = useState('auto');
  const [providerId, setProviderId] = useState('');
  const [privacyMode, setPrivacyMode] = useState<OperatingMode>(defaultOperatingMode);
  const [enableWebSearch, setEnableWebSearch] = useState(false);
  const [enableKnowledgeRag, setEnableKnowledgeRag] = useState(true);

  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<AttachmentRecord[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [streamBuffer, setStreamBuffer] = useState('');
  const [streamError, setStreamError] = useState<string | null>(null);
  const [activeSkillLabel, setActiveSkillLabel] = useState<string | null>(null);
  const [budget, setBudget] = useState<ContextBudgetAllocation | null>(null);
  const [activeArtifact, setActiveArtifact] = useState<ArtifactRecord | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const refreshList = useCallback(async () => {
    setLoadingList(true);
    setListError(null);
    try {
      const [convRes, skillRes, provRes] = await Promise.all([
        listConversations(userId),
        listSkills().catch(() => ({ skills: [] })),
        listProviders().catch(() => ({ providers: [] })),
      ]);
      setConversations(convRes.conversations);
      setSkills(skillRes.skills);
      setProviders(provRes.providers);
      if (convRes.conversations.length > 0 && !activeConvId) {
        const firstId = convRes.conversations[0].id;
        setActiveConvId(firstId);
        const detail = await getConversation(userId, firstId);
        setMessages(detail.messages);
      }
    } catch (err) {
      let msg = err instanceof Error ? err.message : 'Failed to load conversations.';
      if (msg.startsWith('Sidecar unavailable')) {
        const statusRes = await getSidecarStatus().catch(() => null);
        if (statusRes?.ok && statusRes.data.lastError) {
          msg = `Sidecar unavailable: ${statusRes.data.lastError}`;
        } else if (statusRes?.ok && statusRes.data.state === 'starting') {
          msg = 'Sidecar starting — initializing local runtime...';
        }
      }
      setListError(msg);
    } finally {
      setLoadingList(false);
    }
  }, [userId, activeConvId]);

  useEffect(() => {
    void refreshList();
  }, [refreshList, refreshKey]);

  const handleSelectConversation = useCallback(async (id: string) => {
    setActiveConvId(id);
    setStreamError(null);
    setActiveArtifact(null);
    try {
      const detail = await getConversation(userId, id);
      setMessages(detail.messages);
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : 'Failed to load thread.');
    }
  }, [userId]);

  const handleNewChat = useCallback(async () => {
    setStreamError(null);
    try {
      const res = await createConversation(userId, { title: 'New Chat', privacyMode });
      setConversations((prev) => [res.conversation, ...prev]);
      setActiveConvId(res.conversation.id);
      setMessages([]);
      setBudget(null);
      setActiveArtifact(null);
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : 'Could not create conversation.');
    }
  }, [userId, privacyMode]);

  const handleDeleteConversation = useCallback(async (id: string) => {
    try {
      await deleteConversation(userId, id);
      setConversations((prev) => prev.filter((c) => c.id !== id));
      if (activeConvId === id) {
        setActiveConvId(null);
        setMessages([]);
        setActiveArtifact(null);
      }
      onNotify?.({ type: 'info', title: 'Conversation Deleted' });
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : 'Delete failed.');
    }
  }, [userId, activeConvId, onNotify]);

  const handleFork = useCallback(async (messageId: string) => {
    if (!activeConvId) return;
    try {
      const forked = await forkConversation(userId, activeConvId, messageId);
      setConversations((prev) => [forked.conversation, ...prev]);
      setActiveConvId(forked.conversation.id);
      setMessages(forked.messages);
      onNotify?.({ type: 'success', title: 'Conversation Branched', message: forked.conversation.title });
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : 'Branch failed.');
    }
  }, [userId, activeConvId, onNotify]);

  const handleFileAttach = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const att: AttachmentRecord = {
      id: `att-${Date.now()}`,
      name: file.name,
      mimeType: file.type || 'text/plain',
      content: text.slice(0, 100_000),
    };
    setAttachments((prev) => [...prev, att]);
    e.target.value = '';
  }, []);

  const handleStop = useCallback(() => {
    abortRef.current?.abort();
    setStreaming(false);
  }, []);

  const handleSend = useCallback(async () => {
    const trimmed = draft.trim();
    if (!trimmed || streaming) return;

    setStreamError(null);
    let targetConvId = activeConvId;
    if (!targetConvId) {
      try {
        const created = await createConversation(userId, { title: trimmed.slice(0, 64), privacyMode });
        targetConvId = created.conversation.id;
        setConversations((prev) => [created.conversation, ...prev]);
        setActiveConvId(targetConvId);
      } catch (err) {
        setStreamError(err instanceof Error ? err.message : 'Failed to create conversation.');
        return;
      }
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setStreaming(true);
    setStreamBuffer('');
    const sentAttachments = [...attachments];
    setDraft('');
    setAttachments([]);

    try {
      await streamConversationMessage({
        userId,
        conversationId: targetConvId,
        message: trimmed,
        mode,
        skillId,
        providerId: providerId || undefined,
        privacyMode,
        enableWebSearch,
        enableKnowledgeRag,
        attachments: sentAttachments,
        signal: controller.signal,
        onEvent: (event) => {
          if (event.type === 'context_budget') {
            setBudget(event.budget);
          } else if (event.type === 'user_message') {
            setMessages((prev) => [...prev, event.message]);
          } else if (event.type === 'active_skill') {
            setActiveSkillLabel(event.skillId);
          } else if (event.type === 'content_delta') {
            setStreamBuffer((prev) => prev + event.delta);
          } else if (event.type === 'artifacts' && event.artifacts.length > 0) {
            setActiveArtifact(event.artifacts[0]);
          } else if (event.type === 'done') {
            setStreamBuffer('');
            setMessages((prev) => [...prev, event.message]);
            if (event.message.artifacts.length > 0) {
              setActiveArtifact(event.message.artifacts[0]);
            }
          } else if (event.type === 'error') {
            setStreamError(event.message);
          }
        },
      });
      // Refresh list metadata (title / updatedAt)
      const list = await listConversations(userId).catch(() => null);
      if (list) setConversations(list.conversations);
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) {
        setStreamError(err instanceof Error ? err.message : 'Streaming failed.');
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  }, [
    draft, streaming, activeConvId, userId, privacyMode, attachments,
    mode, skillId, providerId, enableWebSearch, enableKnowledgeRag,
  ]);

  const isSameSidecarError =
    Boolean(listError) &&
    Boolean(streamError) &&
    (listError === streamError ||
      (listError!.startsWith('Sidecar unavailable') && streamError!.startsWith('Sidecar unavailable')));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, height: '100%', minHeight: 500 }}>
      {listError && (
        <ErrorBanner
          message={listError}
          onDismiss={() => {
            setListError(null);
            if (isSameSidecarError) setStreamError(null);
          }}
        />
      )}
      {streamError && !isSameSidecarError && (
        <ErrorBanner message={streamError} onDismiss={() => setStreamError(null)} />
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: activeArtifact ? '220px 1fr 380px' : '220px 1fr',
          gap: 14,
          flex: 1,
          minHeight: 0,
        }}
      >
        {/* Left: Conversation Threads */}
        <Card
          title="Threads"
          action={<Button variant="primary" size="sm" onClick={() => void handleNewChat()}>+ New</Button>}
          style={{ minHeight: 0, overflow: 'hidden' }}
        >
          {loadingList ? (
            <Skeleton width="100%" height={80} />
          ) : conversations.length === 0 ? (
            <EmptyState title="No chats yet" message="Start a new thread below." />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, overflowY: 'auto' }}>
              {conversations.map((conv) => (
                <div
                  key={conv.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '6px 8px',
                    borderRadius: 'var(--radius-md)',
                    border: activeConvId === conv.id ? '1px solid var(--accent)' : '1px solid var(--border-subtle)',
                    background: activeConvId === conv.id ? 'var(--accent-muted)' : 'var(--bg-elevated)',
                  }}
                >
                  <button
                    onClick={() => void handleSelectConversation(conv.id)}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      textAlign: 'left',
                      background: 'transparent',
                      border: 'none',
                      color: activeConvId === conv.id ? 'var(--accent)' : 'var(--text-primary)',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {conv.title}
                  </button>
                  <button
                    aria-label={`Delete ${conv.title}`}
                    onClick={() => void handleDeleteConversation(conv.id)}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: 'var(--text-muted)',
                      cursor: 'pointer',
                      fontSize: 11,
                      padding: '2px 4px',
                    }}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}
        </Card>

        {/* Center: Messages, Context Budget & Composer */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0, minHeight: 0 }}>
          {/* Controls + Context Budget Bar */}
          <Card style={{ padding: '10px 14px' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <SelectField label="Mode" value={mode} onChange={setMode} options={['normal', 'developer', 'research', 'analyst', 'concise']} />
              <SelectField label="Skill" value={skillId} onChange={setSkillId} options={['auto', ...skills.map((s) => s.id)]} />
              <SelectField label="Provider" value={providerId} onChange={setProviderId} options={['', ...providers.map((p) => p.id)]} emptyLabel="auto" />
              <SelectField label="Privacy" value={privacyMode} onChange={(v) => setPrivacyMode(v as OperatingMode)} options={['local', 'hybrid', 'cloud']} />

              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                <input type="checkbox" checked={enableWebSearch} onChange={(e) => setEnableWebSearch(e.target.checked)} />
                Web
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                <input type="checkbox" checked={enableKnowledgeRag} onChange={(e) => setEnableKnowledgeRag(e.target.checked)} />
                Memory RAG
              </label>
              {activeSkillLabel && <Badge variant="info" size="sm">Skill: {activeSkillLabel}</Badge>}
            </div>

            {budget && (
              <div aria-label="Context budget meter" style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-muted)' }}>
                  <span>
                    Context Budget: {budget.usedTokens} / {budget.totalBudget} tok ({budget.utilizationPct}%)
                  </span>
                  <span>
                    Sys {budget.buckets.systemTokens} · Att {budget.buckets.attachmentTokens} · Mem {budget.buckets.memoryTokens} · Hist {budget.buckets.historyTokens}
                  </span>
                </div>
                <div style={{ height: 5, background: 'var(--bg-elevated)', borderRadius: 'var(--radius-pill)', overflow: 'hidden' }}>
                  <div
                    style={{
                      width: `${budget.utilizationPct}%`,
                      height: '100%',
                      background: budget.utilizationPct > 85 ? 'var(--warning)' : 'var(--accent)',
                    }}
                  />
                </div>
                {budget.compaction.compacted && budget.compaction.summaryText && (
                  <span style={{ fontSize: 10, color: 'var(--warning)' }}>{budget.compaction.summaryText}</span>
                )}
              </div>
            )}
          </Card>

          {/* Messages */}
          <Card style={{ flex: 1, minHeight: 220, overflowY: 'auto' }}>
            {messages.length === 0 && !streamBuffer ? (
              <EmptyState title="Start a conversation" message="Send a prompt, attach text/code files, or branch any message into a new thread." />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {messages.map((m) => (
                  <div
                    key={m.id}
                    style={{
                      padding: '10px 14px',
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--border-subtle)',
                      background: m.role === 'user' ? 'var(--bg-elevated)' : 'var(--bg-base)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Badge variant={m.role === 'user' ? 'info' : 'success'} size="sm">{m.role}</Badge>
                        {m.providerId && <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>{m.providerId}</span>}
                        {m.tokensOut > 0 && <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>{m.tokensOut} tok</span>}
                      </div>
                      <Button variant="ghost" size="sm" onClick={() => void handleFork(m.id)}>
                        Branch
                      </Button>
                    </div>

                    <div data-selectable="true" style={{ fontSize: 13, color: 'var(--text-primary)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                      {m.content}
                    </div>

                    {m.attachments.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {m.attachments.map((att) => (
                          <Badge key={att.id} variant="muted" size="sm">📎 {att.name}</Badge>
                        ))}
                      </div>
                    )}

                    {m.artifacts.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {m.artifacts.map((art) => (
                          <Button key={art.id} variant="secondary" size="sm" onClick={() => setActiveArtifact(art)}>
                            Open {art.title}
                          </Button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}

                {streamBuffer && (
                  <div style={{ padding: '10px 14px', borderRadius: 'var(--radius-md)', border: '1px solid var(--accent)', background: 'var(--bg-base)' }}>
                    <Badge variant="info" size="sm">Streaming…</Badge>
                    <div data-selectable="true" style={{ marginTop: 6, fontSize: 13, color: 'var(--text-primary)', whiteSpace: 'pre-wrap' }}>
                      {streamBuffer}
                    </div>
                  </div>
                )}
              </div>
            )}
          </Card>

          {/* Composer */}
          <Card style={{ padding: '10px 14px' }}>
            {attachments.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                {attachments.map((att) => (
                  <Badge key={att.id} variant="info" size="sm">
                    {att.name}
                    <button
                      aria-label={`Remove ${att.name}`}
                      onClick={() => setAttachments((prev) => prev.filter((a) => a.id !== att.id))}
                      style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', marginLeft: 4 }}
                    >
                      ✕
                    </button>
                  </Badge>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
              <textarea
                aria-label="Chat message input"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                rows={2}
                placeholder="Ask NOXXIN AI… (Enter to send, Shift+Enter for newline)"
                style={{
                  flex: 1,
                  resize: 'vertical',
                  padding: '8px 10px',
                  border: '1px solid var(--border-muted)',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-base)',
                  color: 'var(--text-primary)',
                  fontSize: 13,
                  fontFamily: 'inherit',
                }}
              />
              <label
                style={{
                  padding: '8px 10px',
                  border: '1px solid var(--border-muted)',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-elevated)',
                  color: 'var(--text-secondary)',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                Attach
                <input
                  type="file"
                  accept=".txt,.md,.ts,.tsx,.js,.json,.csv,.py,.rs,.html,.svg"
                  onChange={(e) => void handleFileAttach(e)}
                  style={{ display: 'none' }}
                />
              </label>
              {streaming ? (
                <Button variant="danger" size="md" onClick={handleStop}>Stop</Button>
              ) : (
                <Button variant="primary" size="md" onClick={() => void handleSend()} isDisabled={!draft.trim()}>Send</Button>
              )}
            </div>
          </Card>
        </div>

        {/* Right: Sandboxed Live Artifact Canvas */}
        {activeArtifact && (
          <ArtifactCanvas artifact={activeArtifact} onClose={() => setActiveArtifact(null)} />
        )}
      </div>
    </div>
  );
}

function SelectField({
  label,
  value,
  onChange,
  options,
  emptyLabel,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: string[];
  emptyLabel?: string;
}): React.ReactElement {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--text-muted)' }}>
      {label}
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{
          padding: '4px 6px',
          border: '1px solid var(--border-muted)',
          borderRadius: 'var(--radius-sm)',
          background: 'var(--bg-base)',
          color: 'var(--text-primary)',
          fontSize: 11,
        }}
      >
        {options.map((opt) => (
          <option key={opt || '__empty'} value={opt}>{opt || emptyLabel || 'default'}</option>
        ))}
      </select>
    </label>
  );
}

export default ChatWorkspaceView;
