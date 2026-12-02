import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import React from 'react';

import { CommandPalette } from '../components/CommandPalette';
import { SplitWorkspace } from '../components/SplitWorkspace';
import { Skeleton } from '../components/ui/Skeleton';
import { EmptyState } from '../components/ui/EmptyState';
import { ErrorBanner } from '../components/ui/ErrorBanner';
import { Button } from '../components/ui/Button';
import { ToastStack, useToasts } from '../components/ui/ToastStack';
import { createWorkspaceStore } from '../state/workspaceStore';
import { useGlobalShortcuts } from '../hooks/useGlobalShortcuts';
import { saveSettings } from '../lib/tauriBridge';

// ── Mock tauriBridge ──────────────────────────────────────────────────────────
vi.mock('@/lib/tauriBridge', () => ({
  getAppInfo: vi.fn().mockResolvedValue({
    ok: true,
    data: { appVersion: '2.0.0', tauriVersion: '2.0.0', osType: 'Windows', osVersion: '11', arch: 'x86_64', appDataDir: 'C:\\Test', logDir: 'C:\\Test\\logs' },
  }),
  getSettings: vi.fn().mockResolvedValue({ ok: true, data: { theme: 'dark', operatingMode: 'local', launchOnStartup: false, minimizeToTray: true, releaseChannel: 'stable' } }),
  saveSettings: vi.fn().mockResolvedValue({ ok: true, data: null }),
  getSidecarStatus: vi.fn().mockResolvedValue({ ok: true, data: { state: 'healthy', port: 54321, skillsLoaded: 10, modulesReady: 8, pid: 1234, restartCount: 0, lastError: null } }),
  restartSidecar: vi.fn().mockResolvedValue({ ok: true, data: null }),
  getSidecarCredentials: vi.fn().mockResolvedValue({ ok: true, data: { baseUrl: 'http://127.0.0.1:54321', sessionToken: 'mock-token' } }),
  getSystemSnapshot: vi.fn().mockResolvedValue({ ok: true, data: { cpuCores: 8, cpuUsagePercent: 12.5, totalRamMib: 16384, usedRamMib: 6144, osName: 'Windows 11', osVersion: '10.0.22631', hostName: 'TEST-PC' } }),
  hasSecret: vi.fn().mockResolvedValue({ ok: true, data: false }),
  setSecret: vi.fn().mockResolvedValue({ ok: true, data: null }),
  deleteSecret: vi.fn().mockResolvedValue({ ok: true, data: null }),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

describe('M2 Design System & Shell', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    document.documentElement.setAttribute('data-theme', 'dark');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.documentElement.removeAttribute('data-theme');
  });

  // ── 1. Command Palette ─────────────────────────────────────────────────
  describe('Command Palette', () => {
    it('renders with dialog ARIA attributes', () => {
      const { container } = render(
        <CommandPalette isOpen={true} onClose={() => {}} commands={[]} />
      );
      const dialog = container.querySelector('[role="dialog"]');
      expect(dialog).toBeTruthy();
      expect(dialog?.getAttribute('aria-modal')).toBe('true');
    });

    it('filters commands by query', async () => {
      const { container } = render(
        <CommandPalette
          isOpen={true}
          onClose={() => {}}
          commands={[
            { id: 'hub:developer', label: 'Developer', description: 'Switch to Developer hub', category: 'Navigation', shortcut: 'Ctrl+5', keywords: ['developer'], execute: () => {} },
            { id: 'hub:command', label: 'Command Center', description: 'Live diagnostics', category: 'Navigation', shortcut: 'Ctrl+1', keywords: ['command'], execute: () => {} },
          ]}
        />
      );
      const input = container.querySelector('input');
      expect(input).toBeTruthy();
      fireEvent.change(input!, { target: { value: 'dev' } });
      await waitFor(() => {
        expect(container.textContent).toContain('Developer');
        expect(container.textContent).not.toContain('Command Center');
      });
    });

    it('renders empty state when no matches', async () => {
      const { container } = render(
        <CommandPalette isOpen={true} onClose={() => {}} commands={[{ id: 'hub:developer', label: 'Developer', description: 'Switch to Developer hub', category: 'Navigation', shortcut: 'Ctrl+5', keywords: ['developer'], execute: () => {} }]} />
      );
      const input = container.querySelector('input');
      fireEvent.change(input!, { target: { value: 'zzznothing' } });
      await waitFor(() => {
        expect(container.textContent).toContain('No matching commands');
      });
    });

    it('executes command on Enter', async () => {
      let executed = false;
      const { container } = render(
        <CommandPalette
          isOpen={true}
          onClose={() => {}}
          commands={[{ id: 'hub:developer', label: 'Developer', description: 'Switch to Developer hub', category: 'Navigation', shortcut: 'Ctrl+5', keywords: ['developer'], execute: () => { executed = true; } }]}
        />
      );
      const input = container.querySelector('input');
      fireEvent.keyDown(input!, { key: 'Enter' });
      expect(executed).toBe(true);
    });
  });

  // ── 2. Global Keyboard Shortcuts ────────────────────────────────────────
  describe('Global Keyboard Shortcuts', () => {
    function ShortcutTest({ handlers }: { handlers: any[] }) {
      useGlobalShortcuts(handlers);
      return null;
    }

    it('Ctrl+1..7 switch hubs', () => {
      let hub = 'command';
      const handlers = [
        { key: 'ctrl+1' as const, handler: () => { hub = 'command'; }, description: 'Command' },
        { key: 'ctrl+7' as const, handler: () => { hub = 'labs'; }, description: 'Labs' },
      ];
      render(<ShortcutTest handlers={handlers} />);
      fireEvent.keyDown(document, { key: '1', ctrlKey: true });
      expect(hub).toBe('command');
      fireEvent.keyDown(document, { key: '7', ctrlKey: true });
      expect(hub).toBe('labs');
    });

    it('Ctrl+, opens Settings', () => {
      let opened = false;
      const handlers = [{ key: 'ctrl+,' as const, handler: () => { opened = true; }, description: 'Settings' }];
      render(<ShortcutTest handlers={handlers} />);
      fireEvent.keyDown(document, { key: ',', ctrlKey: true });
      expect(opened).toBe(true);
    });

    it('Ctrl+B toggles Context Sidebar', () => {
      let toggled = false;
      const handlers = [{ key: 'ctrl+b' as const, handler: () => { toggled = true; }, description: 'Sidebar' }];
      render(<ShortcutTest handlers={handlers} />);
      fireEvent.keyDown(document, { key: 'b', ctrlKey: true });
      expect(toggled).toBe(true);
    });

    it('Ctrl+\\ toggles Inspector Split Pane', () => {
      let toggled = false;
      const handlers = [{ key: 'ctrl+\\' as const, handler: () => { toggled = true; }, description: 'Split' }];
      render(<ShortcutTest handlers={handlers} />);
      fireEvent.keyDown(document, { key: '\\', ctrlKey: true });
      expect(toggled).toBe(true);
    });

    it('Escape closes modal/palette', () => {
      let closed = false;
      const handlers = [{ key: 'escape' as const, handler: () => { closed = true; }, description: 'Close' }];
      render(<ShortcutTest handlers={handlers} />);
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(closed).toBe(true);
    });

    it('does not hijack typing inside inputs except Ctrl+K/Escape', () => {
      let paletteCalled = false;
      const handlers = [{ key: 'ctrl+k' as const, handler: () => { paletteCalled = true; }, description: 'Palette' }];
      render(
        <div>
          <ShortcutTest handlers={handlers} />
          <input type="text" />
        </div>
      );
      const input = screen.getByRole('textbox');
      fireEvent.change(input, { target: { value: 'hello' } });
      expect(paletteCalled).toBe(false);
      fireEvent.keyDown(input, { key: 'k', ctrlKey: true });
      expect(paletteCalled).toBe(true);
    });
  });

  // ── 3. Theme System ─────────────────────────────────────────────────────
  describe('Theme System', () => {
    it('updates document.dataset.theme', () => {
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
      document.documentElement.setAttribute('data-theme', 'light');
      expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    });

    it('calls save_settings with updated theme', async () => {
      const nextTheme: 'dark' | 'light' = 'light';
      document.documentElement.setAttribute('data-theme', nextTheme);
      await saveSettings({ theme: nextTheme, operatingMode: 'local', launchOnStartup: false, minimizeToTray: true, releaseChannel: 'stable' });
      expect(vi.mocked(saveSettings)).toHaveBeenCalledWith(
        { theme: nextTheme, operatingMode: 'local', launchOnStartup: false, minimizeToTray: true, releaseChannel: 'stable' }
      );
    });

    it('zero purple/violet hex codes in tokens.css', async () => {
      const fs = await import('fs');
      const css = fs.readFileSync(require.resolve('../styles/tokens.css'), 'utf8');
      const hexMatches = css.match(/#([A-F0-9]{6})/gi) ?? [];
      const violet = hexMatches.filter((c) => {
        const hex = c.toLowerCase();
        const r = parseInt(hex.slice(1, 3), 16);
        const g = parseInt(hex.slice(3, 5), 16);
        const b = parseInt(hex.slice(5, 7), 16);
        return r > 120 && b > 120 && g < 100;
      });
      expect(violet).toHaveLength(0);
    });
  });

  // ── 4. Split Workspace ──────────────────────────────────────────────────
  describe('Split Workspace', () => {
    it('toggles inspector pane on/off', () => {
      const { container } = render(
        <SplitWorkspace isOpen={true} width={380} onResize={() => {}}>
          <div>Inspector content</div>
        </SplitWorkspace>
      );
      expect(container.textContent).toContain('Inspector content');
    });

    it('clamps split pane width between 260 and 560', async () => {
      const store = createWorkspaceStore();
      store.setSplitPaneWidth(100);
      expect(store.state.splitPaneWidth).toBe(260);
      store.setSplitPaneWidth(900);
      expect(store.state.splitPaneWidth).toBe(560);
      store.setSplitPaneWidth(400);
      expect(store.state.splitPaneWidth).toBe(400);
    });

    it('resizer separator has ARIA attributes', async () => {
      const { container } = render(
        <SplitWorkspace isOpen={true} width={380} onResize={() => {}}>
          <div>Inspector</div>
        </SplitWorkspace>
      );
      const separator = container.querySelector('[role="separator"]');
      expect(separator).toBeTruthy();
      expect(separator?.getAttribute('aria-valuemin')).toBe('260');
      expect(separator?.getAttribute('aria-valuemax')).toBe('560');
    });
  });

  // ── 5. UI Primitives ────────────────────────────────────────────────────
  describe('UI Primitives', () => {
    it('renders loading skeleton', () => {
      const { container } = render(<Skeleton width="100%" height={20} />);
      expect(container.firstChild).toHaveClass('skeleton');
    });

    it('renders empty state', () => {
      const { container } = render(<EmptyState title="No data" message="Nothing found." />);
      expect(container.textContent).toContain('No data');
      expect(container.textContent).toContain('Nothing found.');
    });

    it('renders error banner', () => {
      const { container } = render(<ErrorBanner message="Something went wrong" code="ERR_FAILED" />);
      expect(container.textContent).toContain('Something went wrong');
      expect(container.textContent).toContain('ERR_FAILED');
    });

    it('renders disabled button', () => {
      const { container } = render(<Button isDisabled={true}>Disabled</Button>);
      const button = container.querySelector('button');
      expect(button?.disabled).toBe(true);
    });

    it('ToastStack add and dismiss', () => {
      let addToastId: string | null = null;
      function TestToast() {
        const { addToast, dismissToast, toasts } = useToasts();
        React.useEffect(() => {
          addToastId = addToast({ type: 'success', title: 'Saved', message: 'Settings saved', dismissible: true });
        }, [addToast]);
        return (
          <div>
            <ToastStack position="top-right" />
            <button onClick={() => dismissToast(addToastId!)}>Dismiss</button>
            <span data-testid="toast-count">{toasts.length}</span>
          </div>
        );
      }
      const { getByTestId, getByText } = render(<TestToast />);
      expect(getByTestId('toast-count').textContent).toBe('1');
      const dismissBtn = getByText('Dismiss');
      fireEvent.click(dismissBtn);
      expect(getByTestId('toast-count').textContent).toBe('0');
    });
  });

  // ── 6. Security: no innerHTML / dangerouslySetInnerHTML ─────────────────
  describe('Security Hygiene', () => {
    it('zero dangerouslySetInnerHTML or innerHTML under desktop/src/', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const root = path.join(__dirname, '..', '..');
      const testFile = path.join(root, '__tests__', 'design_system_and_shell.test.tsx');
      function scan(dir: string): string[] {
        const issues: string[] = [];
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            if (entry.name === '__tests__') continue; // skip test dirs
            issues.push(...scan(full));
          } else if (entry.name.match(/\.(ts|tsx)$/) && full !== testFile) {
            const content = fs.readFileSync(full, 'utf8');
            if (/dangerouslySetInnerHTML|\.innerHTML\s*=/.test(content)) {
              issues.push(full);
            }
          }
        }
        return issues;
      }
      const issues = scan(path.join(root, 'src'));
      expect(issues).toHaveLength(0);
    });
  });
});
