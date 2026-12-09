/**
 * chat_and_canvas.test.tsx — Phase M5 Desktop ChatWorkspaceView & ArtifactCanvas tests.
 */

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { ArtifactCanvas } from '../components/ArtifactCanvas';
import { ChatWorkspaceView } from '../components/ChatWorkspaceView';

const mockListConversations = vi.fn();
const mockCreateConversation = vi.fn();
const mockGetConversation = vi.fn();
const mockDeleteConversation = vi.fn();
const mockForkConversation = vi.fn();
const mockStreamConversationMessage = vi.fn();
const mockListSkills = vi.fn();
const mockListProviders = vi.fn();

vi.mock('../lib/chatApi', () => ({
  listConversations: (...a: unknown[]) => mockListConversations(...a),
  createConversation: (...a: unknown[]) => mockCreateConversation(...a),
  getConversation: (...a: unknown[]) => mockGetConversation(...a),
  deleteConversation: (...a: unknown[]) => mockDeleteConversation(...a),
  forkConversation: (...a: unknown[]) => mockForkConversation(...a),
  streamConversationMessage: (...a: unknown[]) => mockStreamConversationMessage(...a),
  listSkills: (...a: unknown[]) => mockListSkills(...a),
  listProviders: (...a: unknown[]) => mockListProviders(...a),
}));

const sampleConv = {
  id: 'conv-1',
  userId: 'desktop-user',
  workspaceId: null,
  title: 'Test Chat',
  privacyMode: 'hybrid' as const,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const htmlArtifact = {
  id: 'art-1',
  kind: 'html' as const,
  language: 'html',
  title: 'HTML (html) #1',
  content: '<h1>Live Widget</h1>',
};

beforeEach(() => {
  vi.clearAllMocks();
  mockListConversations.mockResolvedValue({ conversations: [sampleConv] });
  mockGetConversation.mockResolvedValue({
    conversation: sampleConv,
    messages: [
      {
        id: 'm-1',
        conversationId: 'conv-1',
        parentMessageId: null,
        role: 'user',
        content: 'Make an HTML card',
        attachments: [],
        artifacts: [],
        modelId: null,
        providerId: null,
        tokensIn: 5,
        tokensOut: 0,
        costUsd: 0,
        citations: [],
        createdAt: new Date().toISOString(),
      },
      {
        id: 'm-2',
        conversationId: 'conv-1',
        parentMessageId: 'm-1',
        role: 'assistant',
        content: 'Here:\n```html\n<h1>Live Widget</h1>\n```',
        attachments: [],
        artifacts: [htmlArtifact],
        modelId: 'llama3.1',
        providerId: 'nox-ai-core',
        tokensIn: 20,
        tokensOut: 15,
        costUsd: 0,
        citations: [],
        createdAt: new Date().toISOString(),
      },
    ],
  });
  mockListSkills.mockResolvedValue({ skills: [{ id: 'coding-software', name: 'Coding Software' }] });
  mockListProviders.mockResolvedValue({ providers: [{ id: 'nox-ai-core', configured: true }] });
  mockCreateConversation.mockResolvedValue({ conversation: { ...sampleConv, id: 'conv-2', title: 'New Chat' } });
  mockForkConversation.mockResolvedValue({
    conversation: { ...sampleConv, id: 'conv-branch', title: 'Test Chat (Branch)' },
    messages: [],
  });
});

describe('ArtifactCanvas', () => {
  it('renders HTML inside a strictly sandboxed iframe (sandbox="" without allow-scripts)', () => {
    const { container } = render(<ArtifactCanvas artifact={htmlArtifact} />);
    const iframe = container.querySelector('iframe');
    expect(iframe).toBeTruthy();
    expect(iframe?.getAttribute('sandbox')).toBe('');
    expect(iframe?.getAttribute('srcdoc')).toContain('<h1>Live Widget</h1>');
  });

  it('switches between Preview and Code views', () => {
    const { container } = render(<ArtifactCanvas artifact={htmlArtifact} />);
    fireEvent.click(screen.getByRole('button', { name: /code/i }));
    expect(container.querySelector('iframe')).toBeNull();
    expect(screen.getByText('<h1>Live Widget</h1>')).toBeInTheDocument();
  });
});

describe('ChatWorkspaceView', () => {
  it('loads threads, renders artifacts, and opens Live Artifact Canvas', async () => {
    const { container } = render(<ChatWorkspaceView />);
    await waitFor(() => {
      expect(screen.getByText('Make an HTML card')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /open html \(html\) #1/i }));
    await waitFor(() => {
      expect(container.querySelector('iframe[sandbox=""]')).toBeTruthy();
    });
  });

  it('streams a reply with context budget and branches a message', async () => {
    mockStreamConversationMessage.mockImplementation(async (input: { onEvent: (e: unknown) => void }) => {
      input.onEvent({
        type: 'context_budget',
        budget: {
          totalBudget: 8192,
          usedTokens: 120,
          remainingTokens: 7048,
          utilizationPct: 2,
          buckets: { systemTokens: 20, attachmentTokens: 0, memoryTokens: 10, historyTokens: 50, currentMessageTokens: 40, outputReserveTokens: 1024 },
          compaction: { compacted: false, droppedTurns: 0, droppedTokens: 0, summaryText: null },
        },
      });
      input.onEvent({
        type: 'done',
        message: {
          id: 'm-3',
          conversationId: 'conv-1',
          parentMessageId: 'm-2',
          role: 'assistant',
          content: 'Streamed response',
          attachments: [],
          artifacts: [],
          modelId: 'llama3.1',
          providerId: 'nox-ai-core',
          tokensIn: 120,
          tokensOut: 5,
          costUsd: 0,
          citations: [],
          createdAt: new Date().toISOString(),
        },
        content: 'Streamed response',
        providerId: 'nox-ai-core',
        model: 'llama3.1',
        fallbackUsed: false,
        tokensIn: 120,
        tokensOut: 5,
        costUsd: 0,
      });
    });

    const onNotify = vi.fn();
    render(<ChatWorkspaceView onNotify={onNotify} />);
    await waitFor(() => {
      expect(screen.getByText('Make an HTML card')).toBeInTheDocument();
    });

    const input = screen.getByLabelText(/chat message input/i);
    fireEvent.change(input, { target: { value: 'Hello stream' } });
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));

    await waitFor(() => {
      expect(screen.getByLabelText(/context budget meter/i)).toBeInTheDocument();
      expect(screen.getByText('Streamed response')).toBeInTheDocument();
    });

    const branchButtons = screen.getAllByRole('button', { name: /^branch$/i });
    fireEvent.click(branchButtons[0]);
    await waitFor(() => {
      expect(mockForkConversation).toHaveBeenCalled();
      expect(onNotify).toHaveBeenCalledWith(expect.objectContaining({ title: 'Conversation Branched' }));
    });
  });

  it('defaults the Chat Privacy selector to local for zero-API-key safety', async () => {
    render(<ChatWorkspaceView />);
    await waitFor(() => {
      expect(screen.getByText('Make an HTML card')).toBeInTheDocument();
    });
    const privacySelect = screen.getByLabelText(/privacy/i) as HTMLSelectElement;
    expect(privacySelect.value).toBe('local');
  });

  it('deduplicates stacked Sidecar unavailable error banners when both thread load and action fail', async () => {
    mockListConversations.mockRejectedValue(new Error('Sidecar unavailable: sidecar not running'));
    mockCreateConversation.mockRejectedValue(new Error('Sidecar unavailable: sidecar not running'));

    render(<ChatWorkspaceView />);
    await waitFor(() => {
      expect(screen.getAllByRole('alert')).toHaveLength(1);
    });

    fireEvent.click(screen.getByRole('button', { name: /\+\s*new/i }));
    await waitFor(() => {
      expect(mockCreateConversation).toHaveBeenCalled();
    });
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toContain('Sidecar unavailable');
  });

  it('contains zero innerHTML, dangerouslySetInnerHTML, or allow-scripts in M5 files', () => {
    const files = [
      path.resolve(__dirname, '../lib/chatApi.ts'),
      path.resolve(__dirname, '../components/ArtifactCanvas.tsx'),
      path.resolve(__dirname, '../components/ChatWorkspaceView.tsx'),
    ];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML\s*=|allow-scripts/);
    }
  });
});
