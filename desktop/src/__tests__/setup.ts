import '@testing-library/jest-dom';
import { beforeAll, afterAll, vi } from 'vitest';

// ── Web Storage fallback for Node 25/26+ happy-dom environments ───────────────
// Recent Node builds expose an undefined `localStorage` getter unless
// `--localstorage-file` is passed, which can shadow happy-dom's storage.
if (
  typeof window !== 'undefined' &&
  (!window.localStorage || typeof window.localStorage.getItem !== 'function' || typeof window.localStorage.clear !== 'function')
) {
  const store = new Map<string, string>();
  const memoryStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(String(key), String(value));
    },
  };
  Object.defineProperty(window, 'localStorage', { configurable: true, writable: true, value: memoryStorage });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: memoryStorage });
}

// ── Mock the entire Tauri IPC layer ────────────────────────────────────────────
// Tests must NOT invoke real native Tauri commands; use typed mocks instead.

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

// ── Mock tauriBridge with safe defaults ────────────────────────────────────────
vi.mock('@/lib/tauriBridge', () => ({
  getAppInfo: vi.fn().mockResolvedValue({
    ok: true,
    data: {
      appVersion: '2.0.0',
      tauriVersion: '2.0.0',
      osType: 'Windows',
      osVersion: '11',
      arch: 'x86_64',
      appDataDir: 'C:\\Users\\Test\\AppData\\Roaming\\noxxin-ai',
      logDir: 'C:\\Users\\Test\\AppData\\Roaming\\noxxin-ai\\logs',
    },
  }),
  getSettings: vi.fn().mockResolvedValue({
    ok: true,
    data: {
      theme: 'dark',
      operatingMode: 'local',
      launchOnStartup: false,
      minimizeToTray: true,
    },
  }),
  saveSettings: vi.fn().mockResolvedValue({ ok: true, data: null }),
  getSidecarStatus: vi.fn().mockResolvedValue({
    ok: true,
    data: {
      state: 'healthy',
      port: 54321,
      skillsLoaded: 10,
      modulesReady: 8,
      pid: 1234,
      restartCount: 0,
      lastError: null,
    },
  }),
  restartSidecar: vi.fn().mockResolvedValue({ ok: true, data: null }),
  getSidecarCredentials: vi.fn().mockResolvedValue({
    ok: true,
    data: { baseUrl: 'http://127.0.0.1:54321', sessionToken: 'mock-token-abc123' },
  }),
  getSystemSnapshot: vi.fn().mockResolvedValue({
    ok: true,
    data: {
      cpuCores: 8,
      cpuUsagePercent: 12.5,
      totalRamMib: 16384,
      usedRamMib: 6144,
      osName: 'Windows 11',
      osVersion: '10.0.22631',
      hostName: 'TEST-PC',
    },
  }),
  hasSecret: vi.fn().mockResolvedValue({ ok: true, data: false }),
  setSecret: vi.fn().mockResolvedValue({ ok: true, data: null }),
  deleteSecret: vi.fn().mockResolvedValue({ ok: true, data: null }),
}));

// ── Silence expected console warnings in tests ────────────────────────────────
const originalWarn = console.warn;
beforeAll(() => {
  console.warn = (...args: unknown[]) => {
    if (typeof args[0] === 'string' && args[0].includes('act(')) return;
    originalWarn(...args);
  };
});
afterAll(() => { console.warn = originalWarn; });
