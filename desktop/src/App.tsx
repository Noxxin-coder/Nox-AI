import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopSettings, Theme, OperatingMode } from './lib/tauriBridge';
import { getSettings, getSidecarStatus, restartSidecar, saveSettings } from './lib/tauriBridge';
import { getFinOpsSummary, getHardwareProfile, getSovereignOnboarding, type SovereignOnboardingState } from './lib/modelsApi';
import Rail from './components/Rail';
import StatusBar from './components/StatusBar';
import CommandHome, { type CommandView } from './components/CommandHome';
import SettingsView from './components/SettingsView';
import { MemoryView } from './components/MemoryView';
import { ResearchView } from './components/ResearchView';
import { WorkspacesPrimeView } from './components/WorkspacesPrimeView';
import { DeveloperView } from './components/DeveloperView';
import { StudioView } from './components/StudioView';
import { LabsControlView } from './components/LabsControlView';
import { TopBar } from './components/TopBar';
import { ContextSidebar } from './components/ContextSidebar';
import { SplitWorkspace, InspectorPane } from './components/SplitWorkspace';
import { CommandPalette } from './components/CommandPalette';
import { SovereignOnboardingModal } from './components/SovereignOnboardingModal';
import { useGlobalShortcuts } from './hooks/useGlobalShortcuts';
import { createWorkspaceStore, type WorkspaceStore, type WorkspaceCommand } from './state/workspaceStore';
import { ToastStack } from './components/ui/ToastStack';

export type HubIdType =
  | 'command'
  | 'workspaces'
  | 'research'
  | 'studio'
  | 'developer'
  | 'memory'
  | 'labs';

function App(): React.ReactElement {
  const storeRef = useRef<WorkspaceStore | null>(null);
  const [settings, setSettings] = useState<DesktopSettings>({
    theme: 'dark',
    operatingMode: 'local',
    launchOnStartup: false,
    minimizeToTray: true,
    releaseChannel: 'stable',
  });
  const [activeHub, setActiveHub] = useState<HubIdType>('command');
  const [commandView, setCommandView] = useState<CommandView>('overview');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [contextSidebarOpen, setContextSidebarOpen] = useState(false);
  const [splitPaneOpen, setSplitPaneOpen] = useState(false);
  const [splitPaneWidth, setSplitPaneWidth] = useState(380);
  const [refreshKey, setRefreshKey] = useState(0);
  const [hardwareSummary, setHardwareSummary] = useState<string | undefined>(undefined);
  const [todaySpendUsd, setTodaySpendUsd] = useState<number | undefined>(undefined);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [onboardingState, setOnboardingState] = useState<SovereignOnboardingState | null>(null);
  const onboardingCheckedRef = useRef(false);
  const lastSidecarStateRef = useRef<string | null>(null);

  // Apply theme immediately on mount to prevent flash
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', settings.theme);
  }, [settings.theme]);

  // Load persisted settings on mount
  useEffect(() => {
    getSettings().then((r) => {
      if (r.ok) {
        setSettings(r.data);
        document.documentElement.setAttribute('data-theme', r.data.theme);
      }
    });
  }, []);

  // Initialize workspace store after settings load
  useEffect(() => {
    if (!storeRef.current) {
      storeRef.current = createWorkspaceStore(settings);
    }
  }, [settings]);

  // Periodically hydrate StatusBar hardware + FinOps pills when sidecar is healthy
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function hydrateTelemetry() {
      let nextDelayMs = 15000;
      if (!document.hidden) {
        try {
          const status = await getSidecarStatus();
          if (!cancelled && status.ok) {
            const curState = status.data.state;
            const prevState = lastSidecarStateRef.current;
            lastSidecarStateRef.current = curState;
            if (curState === 'starting') {
              nextDelayMs = 600;
            }
            if (prevState !== null && prevState !== 'healthy' && curState === 'healthy') {
              setRefreshKey((k) => k + 1);
            }
          }
          if (!cancelled && status.ok && status.data.state === 'healthy') {
            const [hwRes, finopsRes] = await Promise.allSettled([
              getHardwareProfile('desktop-user'),
              getFinOpsSummary('desktop-user'),
            ]);
            if (cancelled) return;
            if (hwRes.status === 'fulfilled') {
              const p = hwRes.value.profile;
              if (p.gpus.length > 0) {
                const g = p.gpus[0];
                const vramGb = (g.totalVramMb / 1024).toFixed(0);
                setHardwareSummary(`${g.name.replace(/^NVIDIA\s+(GeForce\s+)?/i, '')} · ${vramGb} GB`);
              } else {
                setHardwareSummary(`${p.cpuCores}C · ${Math.round(p.totalRamMb / 1024)} GB RAM`);
              }
            }
            if (finopsRes.status === 'fulfilled') {
              setTodaySpendUsd(finopsRes.value.todayUsd);
            }
            if (!onboardingCheckedRef.current) {
              onboardingCheckedRef.current = true;
              try {
                const ob = await getSovereignOnboarding('desktop-user');
                if (!cancelled && ob) {
                  setOnboardingState(ob);
                  const skipped = typeof window !== 'undefined' && window.localStorage?.getItem('noxxin.onboarding.skipped') === '1';
                  if (ob?.needsSetup && !skipped) {
                    setOnboardingOpen(true);
                  }
                }
              } catch {
                // Non-fatal in unit tests / early boot
              }
            }
          }
        } catch {
          // Non-fatal in offline/test environments
        }
      }
      if (!cancelled) timer = setTimeout(hydrateTelemetry, nextDelayMs);
    }
    void hydrateTelemetry();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [refreshKey]);

  const handleThemeChange = useCallback((theme: Theme) => {
    const next = { ...settings, theme };
    setSettings(next);
    saveSettings(next);
    document.documentElement.setAttribute('data-theme', theme);
  }, [settings]);

  const handleSettingsSave = useCallback((next: DesktopSettings) => {
    setSettings(next);
    saveSettings(next);
  }, []);

  const handleRefresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  const handleRestartSidecar = useCallback(async () => {
    await restartSidecar();
    setRefreshKey((k) => k + 1);
  }, []);

  const handleResizeSplitPane = useCallback((width: number) => {
    setSplitPaneWidth(Math.min(560, Math.max(260, width)));
  }, []);

  const handleOpenChat = useCallback(() => {
    setActiveHub('command');
    setCommandView('chat');
    setSettingsOpen(false);
  }, []);

  const handleOpenModels = useCallback(() => {
    setActiveHub('command');
    setCommandView('models');
    setSettingsOpen(false);
  }, []);

  const handleOpenSetupWizard = useCallback(() => {
    try {
      window.localStorage?.removeItem('noxxin.onboarding.skipped');
    } catch { /* ignore */ }
    setOnboardingOpen(true);
  }, []);

  const handleSkipOnboarding = useCallback(() => {
    try {
      window.localStorage?.setItem('noxxin.onboarding.skipped', '1');
    } catch { /* ignore */ }
    setOnboardingOpen(false);
  }, []);

  const handleCompletedOnboarding = useCallback(() => {
    setOnboardingOpen(false);
    setRefreshKey((k) => k + 1);
  }, []);

  const handleOperatingModeChange = useCallback((mode: OperatingMode) => {
    const next = { ...settings, operatingMode: mode };
    setSettings(next);
    saveSettings(next);
  }, [settings]);

  const handleOpenCommandPalette = useCallback(() => {
    setCommandPaletteOpen(true);
  }, []);

  const handleCloseCommandPalette = useCallback(() => {
    setCommandPaletteOpen(false);
  }, []);

  const commands: WorkspaceCommand[] = [
    {
      id: 'hub:command',
      label: 'Command Center',
      description: 'Switch to the Command hub — live sidecar diagnostics',
      category: 'Navigation',
      shortcut: 'Ctrl+1',
      keywords: ['command', 'hub', 'diagnostics', 'sidecar'],
      execute: () => { setActiveHub('command'); setSettingsOpen(false); setCommandPaletteOpen(false); },
    },
    {
      id: 'hub:workspaces',
      label: 'Workspaces',
      description: 'Switch to Workspaces & NOXXIN PRIME DAG Orchestrator',
      category: 'Navigation',
      shortcut: 'Ctrl+2',
      keywords: ['workspaces', 'prime', 'dag', 'orchestrator'],
      execute: () => { setActiveHub('workspaces'); setSettingsOpen(false); setCommandPaletteOpen(false); },
    },
    {
      id: 'hub:research',
      label: 'Research',
      description: 'Switch to Deep Research & MCP Tool Workbench',
      category: 'Navigation',
      shortcut: 'Ctrl+3',
      keywords: ['research', 'mcp', 'citations', 'web'],
      execute: () => { setActiveHub('research'); setSettingsOpen(false); setCommandPaletteOpen(false); },
    },
    {
      id: 'hub:studio',
      label: 'Studio',
      description: 'Switch to Multi-Modal Studio Hub (Image, Audio, Video, 3D, Docs)',
      category: 'Navigation',
      shortcut: 'Ctrl+4',
      keywords: ['studio', 'image', 'audio', 'video', '3d', 'document'],
      execute: () => { setActiveHub('studio'); setSettingsOpen(false); setCommandPaletteOpen(false); },
    },
    {
      id: 'hub:developer',
      label: 'Developer',
      description: 'Switch to Developer & Data IDE + NOXXIN CONTROL Ledger',
      category: 'Navigation',
      shortcut: 'Ctrl+5',
      keywords: ['developer', 'ide', 'data', 'control', 'ledger', 'diff'],
      execute: () => { setActiveHub('developer'); setSettingsOpen(false); setCommandPaletteOpen(false); },
    },
    {
      id: 'hub:memory',
      label: 'Memory',
      description: 'Switch to Semantic Memory, Graph & Folder Knowledge Hub',
      category: 'Navigation',
      shortcut: 'Ctrl+6',
      keywords: ['memory', 'knowledge', 'graph', 'fts', 'folder'],
      execute: () => { setActiveHub('memory'); setSettingsOpen(false); setCommandPaletteOpen(false); },
    },
    {
      id: 'hub:labs',
      label: 'Labs & Control',
      description: 'Switch to NOXXIN Labs, Skill Evals, Audit Log & Plugin SDK',
      category: 'Navigation',
      shortcut: 'Ctrl+7',
      keywords: ['labs', 'eval', 'plugin', 'sdk', 'audit', 'promote'],
      execute: () => { setActiveHub('labs'); setSettingsOpen(false); setCommandPaletteOpen(false); },
    },
    {
      id: 'settings:open',
      label: 'Settings',
      description: 'Open application settings',
      category: 'Navigation',
      shortcut: 'Ctrl+,',
      keywords: ['settings', 'preferences'],
      execute: () => { setSettingsOpen(true); setCommandPaletteOpen(false); },
    },
    {
      id: 'toggle:theme',
      label: 'Toggle Theme',
      description: 'Switch between dark and light mode',
      category: 'Appearance',
      shortcut: undefined,
      keywords: ['theme', 'dark', 'light', 'appearance'],
      execute: () => { handleThemeChange(settings.theme === 'dark' ? 'light' : 'dark'); setCommandPaletteOpen(false); },
    },
    {
      id: 'mode:local',
      label: 'Operating Mode: Local',
      description: 'Use local-only AI providers',
      category: 'Operating Mode',
      shortcut: undefined,
      keywords: ['mode', 'local', 'offline'],
      execute: () => { const next = { ...settings, operatingMode: 'local' as OperatingMode }; setSettings(next); saveSettings(next); setCommandPaletteOpen(false); },
    },
    {
      id: 'mode:hybrid',
      label: 'Operating Mode: Hybrid',
      description: 'Use local + remote AI providers',
      category: 'Operating Mode',
      shortcut: undefined,
      keywords: ['mode', 'hybrid', 'remote'],
      execute: () => { const next = { ...settings, operatingMode: 'hybrid' as OperatingMode }; setSettings(next); saveSettings(next); setCommandPaletteOpen(false); },
    },
    {
      id: 'mode:cloud',
      label: 'Operating Mode: Cloud',
      description: 'Use cloud AI providers only',
      category: 'Operating Mode',
      shortcut: undefined,
      keywords: ['mode', 'cloud', 'remote'],
      execute: () => { const next = { ...settings, operatingMode: 'cloud' as OperatingMode }; setSettings(next); saveSettings(next); setCommandPaletteOpen(false); },
    },
    {
      id: 'action:refresh',
      label: 'Refresh Diagnostics',
      description: 'Refresh sidecar status and hardware snapshot',
      category: 'Actions',
      shortcut: undefined,
      keywords: ['refresh', 'reload', 'diagnostics'],
      execute: () => { handleRefresh(); setCommandPaletteOpen(false); },
    },
    {
      id: 'action:restart-sidecar',
      label: 'Restart Sidecar',
      description: 'Restart the local AI sidecar process',
      category: 'Actions',
      shortcut: undefined,
      keywords: ['restart', 'sidecar', 'reload'],
      execute: () => { void handleRestartSidecar(); setCommandPaletteOpen(false); },
    },
    {
      id: 'action:open-chat',
      label: 'Open Chat & Canvas',
      description: 'Open branching streaming chat with Context Budget and Live Artifact Canvas',
      category: 'Actions',
      shortcut: undefined,
      keywords: ['chat', 'canvas', 'stream', 'branch', 'fork', 'artifact'],
      execute: () => { handleOpenChat(); setCommandPaletteOpen(false); },
    },
    {
      id: 'action:open-models',
      label: 'Open Models & Hardware',
      description: 'Show hardware profile, model compatibility, and local runtimes',
      category: 'Actions',
      shortcut: undefined,
      keywords: ['models', 'hardware', 'gpu', 'vram', 'ollama', 'llama'],
      execute: () => { handleOpenModels(); setCommandPaletteOpen(false); },
    },
    {
      id: 'action:open-finops',
      label: 'Open FinOps & Budgets',
      description: 'Show today/month spend, token totals, and USD budget caps',
      category: 'Actions',
      shortcut: undefined,
      keywords: ['finops', 'budget', 'cost', 'spend', 'usd'],
      execute: () => { handleOpenModels(); setCommandPaletteOpen(false); },
    },
    {
      id: 'action:sovereign-setup',
      label: '1-Click Sovereign Setup Wizard',
      description: 'Download & start NOXXIN-Core locally or import a custom .gguf model',
      category: 'Actions',
      shortcut: undefined,
      keywords: ['sovereign', 'setup', 'gguf', 'wizard', 'local', 'model'],
      execute: () => { handleOpenSetupWizard(); setCommandPaletteOpen(false); },
    },
  ];

  useGlobalShortcuts([
    { key: 'ctrl+k', handler: handleOpenCommandPalette, description: 'Open Command Palette' },
    { key: 'ctrl+1', handler: () => { setActiveHub('command'); setSettingsOpen(false); }, description: 'Switch to Command hub' },
    { key: 'ctrl+2', handler: () => { setActiveHub('workspaces'); setSettingsOpen(false); }, description: 'Switch to Workspaces hub' },
    { key: 'ctrl+3', handler: () => { setActiveHub('research'); setSettingsOpen(false); }, description: 'Switch to Research hub' },
    { key: 'ctrl+4', handler: () => { setActiveHub('studio'); setSettingsOpen(false); }, description: 'Switch to Studio hub' },
    { key: 'ctrl+5', handler: () => { setActiveHub('developer'); setSettingsOpen(false); }, description: 'Switch to Developer hub' },
    { key: 'ctrl+6', handler: () => { setActiveHub('memory'); setSettingsOpen(false); }, description: 'Switch to Memory hub' },
    { key: 'ctrl+7', handler: () => { setActiveHub('labs'); setSettingsOpen(false); }, description: 'Switch to Labs hub' },
    { key: 'ctrl+,', handler: () => { setSettingsOpen(true); }, description: 'Open Settings' },
    { key: 'ctrl+b', handler: () => { setContextSidebarOpen((o) => !o); }, description: 'Toggle Context Sidebar' },
    { key: 'ctrl+\\', handler: () => { setSplitPaneOpen((o) => !o); }, description: 'Toggle Inspector Pane' },
    { key: 'escape', handler: handleCloseCommandPalette, description: 'Close Command Palette' },
  ]);

  const hubComponent = (() => {
    if (settingsOpen) {
      return (
        <SettingsView
          settings={settings}
          onSave={handleSettingsSave}
          onClose={() => setSettingsOpen(false)}
        />
      );
    }
    switch (activeHub) {
      case 'command':
        return <CommandHome settings={settings} view={commandView} onViewChange={setCommandView} onOpenSetupWizard={handleOpenSetupWizard} refreshKey={refreshKey} />;
      case 'workspaces':
        return <WorkspacesPrimeView operatingMode={settings.operatingMode} />;
      case 'research':
        return <ResearchView operatingMode={settings.operatingMode} />;
      case 'studio':
        return <StudioView />;
      case 'developer':
        return <DeveloperView />;
      case 'memory':
        return <MemoryView />;
      case 'labs':
        return <LabsControlView />;
    }
  })();

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100vh',
        background: 'var(--bg-base)',
        color: 'var(--text-primary)',
        fontFamily: 'var(--font-sans)',
        overflow: 'hidden',
        minWidth: 960,
        minHeight: 640,
      }}
    >
      <TopBar
        settings={settings}
        activeHub={activeHub}
        onThemeToggle={() => handleThemeChange(settings.theme === 'dark' ? 'light' : 'dark')}
        onSettings={() => setSettingsOpen(true)}
        onToggleSplitPane={() => setSplitPaneOpen((o) => !o)}
        onRefresh={handleRefresh}
        onRestartSidecar={() => { void handleRestartSidecar(); }}
        onOpenCommandPalette={handleOpenCommandPalette}
      />

      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        <Rail
          activeHub={activeHub}
          onNavigate={(hub) => { setActiveHub(hub as HubIdType); setSettingsOpen(false); }}
          onSettings={() => setSettingsOpen(true)}
          settingsActive={settingsOpen}
          theme={settings.theme}
          onThemeToggle={() => handleThemeChange(settings.theme === 'dark' ? 'light' : 'dark')}
        />

        <ContextSidebar
          settings={settings}
          activeHub={activeHub}
          isOpen={contextSidebarOpen}
          onClose={() => setContextSidebarOpen(false)}
          onOpenChat={handleOpenChat}
          onOpenModels={handleOpenModels}
          onOpenFinops={handleOpenModels}
          onOperatingModeChange={handleOperatingModeChange}
        />

        <SplitWorkspace
          isOpen={splitPaneOpen}
          width={splitPaneWidth}
          onResize={handleResizeSplitPane}
        >
          <InspectorPane onRestartSidecar={() => { void handleRestartSidecar(); }} />
        </SplitWorkspace>

        <main
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            background: 'var(--bg-base)',
          }}
        >
          <div style={{ flex: 1, overflow: 'auto', padding: '24px' }}>
            {hubComponent}
          </div>
        </main>
      </div>

      <StatusBar
        settings={settings}
        activeHub={activeHub}
        operatingMode={settings.operatingMode}
        hardwareSummary={hardwareSummary}
        todaySpendUsd={todaySpendUsd}
        onToggleTheme={() => handleThemeChange(settings.theme === 'dark' ? 'light' : 'dark')}
        onToggleSplitPane={() => setSplitPaneOpen((o) => !o)}
        onRestartSidecar={() => { void handleRestartSidecar(); }}
        onHardwareClick={handleOpenModels}
        onCostClick={handleOpenModels}
      />

      <CommandPalette
        isOpen={commandPaletteOpen}
        onClose={handleCloseCommandPalette}
        commands={commands}
      />

      <SovereignOnboardingModal
        isOpen={onboardingOpen}
        initialState={onboardingState}
        onCompleted={handleCompletedOnboarding}
        onSkip={handleSkipOnboarding}
      />

      <ToastStack position="top-right" maxToasts={5} />
    </div>
  );
}

export default App;
