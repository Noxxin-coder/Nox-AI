import React, { useCallback, useEffect, useState } from 'react';
import type { DesktopSettings, Theme } from './lib/tauriBridge';
import { getSettings, saveSettings } from './lib/tauriBridge';
import Rail from './components/Rail';
import StatusBar from './components/StatusBar';
import CommandHome from './components/CommandHome';
import SettingsView from './components/SettingsView';
import MilestonePlaceholder from './components/MilestonePlaceholder';

export type HubId =
  | 'command'
  | 'workspaces'
  | 'research'
  | 'studio'
  | 'developer'
  | 'memory'
  | 'labs';

function App(): React.ReactElement {
  const [activeHub, setActiveHub] = useState<HubId>('command');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState<DesktopSettings>({
    theme: 'dark',
    operatingMode: 'local',
    launchOnStartup: false,
    minimizeToTray: true,
  });

  // Apply theme to <html data-theme="...">
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', settings.theme);
  }, [settings.theme]);

  // Load persisted settings on mount
  useEffect(() => {
    getSettings().then((r) => {
      if (r.ok) setSettings(r.data);
    });
  }, []);

  const handleThemeChange = useCallback((theme: Theme) => {
    const next = { ...settings, theme };
    setSettings(next);
    saveSettings(next);
  }, [settings]);

  const handleSettingsSave = useCallback((next: DesktopSettings) => {
    setSettings(next);
    saveSettings(next);
  }, []);

  function renderMain(): React.ReactElement {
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
        return <CommandHome settings={settings} />;
      case 'workspaces':
        return (
          <MilestonePlaceholder
            hub="Workspaces"
            milestone="M3"
            description="Multi-workspace project management, file context, and workspace-scoped memory will be available in Milestone M3."
          />
        );
      case 'research':
        return (
          <MilestonePlaceholder
            hub="Research"
            milestone="M5"
            description="Deep research workflows with live web search, RAG document grounding, and citation management are planned for Milestone M5."
          />
        );
      case 'studio':
        return (
          <MilestonePlaceholder
            hub="Studio"
            milestone="M6"
            description="AI-powered image, audio, video, and 3D generation with the NOXXIN Studio pipeline are planned for Milestone M6."
          />
        );
      case 'developer':
        return (
          <MilestonePlaceholder
            hub="Developer"
            milestone="M9"
            description="Monaco-based code editor, inline AI completions, and language server integration are planned for Milestone M9."
          />
        );
      case 'memory':
        return (
          <MilestonePlaceholder
            hub="Memory"
            milestone="M3"
            description="Persistent conversation memory, knowledge base management, and SQLite-backed RAG are planned for Milestone M3."
          />
        );
      case 'labs':
        return (
          <MilestonePlaceholder
            hub="Labs & Control"
            milestone="M7"
            description="A/B feature experiments, eval runner dashboards, operator RBAC, and release promotion controls are planned for Milestone M7."
          />
        );
    }
  }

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
      {/* App layout: Rail | Main */}
      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        {/* Left Navigation Rail */}
        <Rail
          activeHub={activeHub}
          onNavigate={(hub) => { setActiveHub(hub); setSettingsOpen(false); }}
          onSettings={() => setSettingsOpen(true)}
          settingsActive={settingsOpen}
          theme={settings.theme}
          onThemeToggle={() => handleThemeChange(settings.theme === 'dark' ? 'light' : 'dark')}
        />

        {/* Main Stage */}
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
            {renderMain()}
          </div>
        </main>
      </div>

      {/* Bottom Diagnostics / Status Bar */}
      <StatusBar settings={settings} />
    </div>
  );
}

export default App;
