import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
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
