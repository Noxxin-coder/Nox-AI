import type { DesktopSettings, Theme, OperatingMode } from '../lib/tauriBridge';

export type HubId =
  | 'command'
  | 'workspaces'
  | 'research'
  | 'studio'
  | 'developer'
  | 'memory'
  | 'labs'
  | 'settings';

export interface WorkspaceCommand {
  id: string;
  label: string;
  description: string;
  category: string;
  shortcut?: string;
  keywords: string[];
  execute: () => void | Promise<void>;
}

export interface WorkspaceState {
  activeHub: HubId;
  settingsOpen: boolean;
  settings: DesktopSettings;
  contextSidebarOpen: boolean;
  splitPaneOpen: boolean;
  splitPaneWidth: number;
  commandPaletteOpen: boolean;
  theme: Theme;
  operatingMode: OperatingMode;
}

const MIN_SPLIT_WIDTH = 260;
const MAX_SPLIT_WIDTH = 560;
const DEFAULT_SPLIT_WIDTH = 380;

const clampSplitWidth = (w: number): number =>
  Math.min(MAX_SPLIT_WIDTH, Math.max(MIN_SPLIT_WIDTH, w));

export interface WorkspaceStore {
  state: WorkspaceState;
  setActiveHub: (hub: HubId) => void;
  setSettingsOpen: (open: boolean) => void;
  updateSettings: (partial: Partial<DesktopSettings>) => void;
  setTheme: (theme: Theme) => void;
  setOperatingMode: (mode: OperatingMode) => void;
  toggleContextSidebar: () => void;
  setContextSidebarOpen: (open: boolean) => void;
  toggleSplitPane: () => void;
  setSplitPaneOpen: (open: boolean) => void;
  resizeSplitPane: (delta: number) => void;
  setSplitPaneWidth: (width: number) => void;
  toggleCommandPalette: () => void;
  setCommandPaletteOpen: (open: boolean) => void;
  registerCommand: (cmd: WorkspaceCommand) => void;
  unregisterCommand: (id: string) => void;
  executeCommand: (id: string) => void | Promise<void>;
  getCommands: () => WorkspaceCommand[];
  filterCommands: (query: string) => WorkspaceCommand[];
}

function createInitialState(): WorkspaceState {
  return {
    activeHub: 'command',
    settingsOpen: false,
    settings: {
      theme: 'dark',
      operatingMode: 'local',
      launchOnStartup: false,
      minimizeToTray: true,
      releaseChannel: 'stable',
    },
    contextSidebarOpen: false,
    splitPaneOpen: false,
    splitPaneWidth: DEFAULT_SPLIT_WIDTH,
    commandPaletteOpen: false,
    theme: 'dark',
    operatingMode: 'local',
  };
}

export function createWorkspaceStore(initialSettings?: DesktopSettings): WorkspaceStore {
  const state: WorkspaceState = {
    ...createInitialState(),
    ...(initialSettings ? { settings: initialSettings, theme: initialSettings.theme, operatingMode: initialSettings.operatingMode } : {}),
  };

  const commands = new Map<string, WorkspaceCommand>();

  const fuzzyScore = (query: string, text: string): number => {
    const q = query.toLowerCase();
    const t = text.toLowerCase();
    if (!q) return 0;
    if (t === q) return 100;
    if (t.startsWith(q)) return 90;
    let score = 0;
    let j = 0;
    for (let i = 0; i < q.length; i++) {
      const idx = t.indexOf(q[i], j);
      if (idx === -1) return -1;
      score += idx === j ? 10 : 1;
      j = idx + 1;
    }
    return score;
  };

  return {
    get state() { return state; },

    setActiveHub: (hub: HubId) => { state.activeHub = hub; state.settingsOpen = false; },

    setSettingsOpen: (open: boolean) => { state.settingsOpen = open; },

    updateSettings: (partial: Partial<DesktopSettings>) => {
      Object.assign(state.settings, partial);
      state.theme = state.settings.theme;
      state.operatingMode = state.settings.operatingMode;
    },

    setTheme: (theme: Theme) => {
      state.theme = theme;
      state.settings.theme = theme;
      document.documentElement.setAttribute('data-theme', theme);
    },

    setOperatingMode: (mode: OperatingMode) => {
      state.operatingMode = mode;
      state.settings.operatingMode = mode;
    },

    toggleContextSidebar: () => { state.contextSidebarOpen = !state.contextSidebarOpen; },
    setContextSidebarOpen: (open: boolean) => { state.contextSidebarOpen = open; },

    toggleSplitPane: () => { state.splitPaneOpen = !state.splitPaneOpen; },
    setSplitPaneOpen: (open: boolean) => { state.splitPaneOpen = open; },

    resizeSplitPane: (delta: number) => {
      state.splitPaneWidth = clampSplitWidth(state.splitPaneWidth + delta);
    },

    setSplitPaneWidth: (width: number) => {
      state.splitPaneWidth = clampSplitWidth(width);
    },

    toggleCommandPalette: () => { state.commandPaletteOpen = !state.commandPaletteOpen; },
    setCommandPaletteOpen: (open: boolean) => { state.commandPaletteOpen = open; },

    registerCommand: (cmd: WorkspaceCommand) => { commands.set(cmd.id, cmd); },
    unregisterCommand: (id: string) => { commands.delete(id); },

    executeCommand: (id: string) => {
      const cmd = commands.get(id);
      if (cmd) return cmd.execute();
      return undefined;
    },

    getCommands: () => Array.from(commands.values()),

    filterCommands: (query: string) => {
      const trimmed = query.trim();
      if (!trimmed) return Array.from(commands.values());
      return Array.from(commands.values())
        .map((cmd) => {
          const labelScore = fuzzyScore(trimmed, cmd.label);
          const descScore = fuzzyScore(trimmed, cmd.description);
          const keywordScore = cmd.keywords.reduce((max, kw) => Math.max(max, fuzzyScore(trimmed, kw)), -1);
          const best = Math.max(labelScore, descScore, keywordScore);
          return { cmd, score: best };
        })
        .filter((entry) => entry.score >= 0)
        .sort((a, b) => b.score - a.score || a.cmd.label.localeCompare(b.cmd.label))
        .map((entry) => entry.cmd);
    },
  };
}
