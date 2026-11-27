import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'path';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Vite clears the terminal but Tauri's dev server watches on this port
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // Avoid watching Rust/Tauri build artifacts
      ignored: ['**/src-tauri/**'],
    },
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, './src'),
    },
  },
  envPrefix: ['VITE_', 'TAURI_'],
  build: {
    // Tauri uses Chromium – ship ES2022 for best performance
    target: ['es2022', 'chrome105'],
    // Don't minify for debuggability in desktop releases; Tauri does its own packaging
    minify: !process.env.TAURI_DEBUG ? 'esbuild' : false,
    sourcemap: !!process.env.TAURI_DEBUG,
    outDir: 'dist',
  },
});
