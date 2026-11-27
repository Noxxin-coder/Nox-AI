/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_APP_VERSION: string;
  readonly TAURI_DEBUG: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
