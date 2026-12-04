import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const uiRoot = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
  root: uiRoot,
  plugins: [react()],
  // Tauri prints its own output; keep Vite's visible.
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    // The logo lives in /assets at the repo root.
    fs: { allow: [repoRoot] },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  // the graph worker's FA2 iteration (a CommonJS file) is pre-bundled up front, so the dev page doesn't reload the
  // first time a large graph is laid out
  optimizeDeps: { include: ['graphology-layout-forceatlas2/iterate.js'] },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome120',
    // Source maps only for debug builds (`tauri build --debug`); the dev server has its own. They were 14 MB of the
    // 17 MB embedded in the app.
    sourcemap: process.env.TAURI_ENV_DEBUG === 'true',
    // Served from disk inside the app, not over a network, so large chunks are fine.
    chunkSizeWarningLimit: 4000,
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    // tests that render the whole Shell take a few seconds when every file runs in parallel
    testTimeout: 20000,
  },
});
