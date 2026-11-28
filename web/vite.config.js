import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  // Local development: the site calls the engine's REST API (npm run api) on :8790.
  server: { proxy: { '/api': 'http://localhost:8790' } },
  preview: { proxy: { '/api': 'http://localhost:8790' } },
  build: {
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        desk: resolve(import.meta.dirname, 'desk/index.html'),
        how: resolve(import.meta.dirname, 'how/index.html'),
        proof: resolve(import.meta.dirname, 'proof/index.html'),
      },
    },
  },
});
