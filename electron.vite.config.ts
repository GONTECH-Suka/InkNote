import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  main: { build: { rollupOptions: { output: { interop: 'auto' }, input: {
    index: resolve('src/main/index.ts'), service: resolve('src/service/entry.ts'),
  } } } },
  preload: { build: { externalizeDeps: false, rollupOptions: { input: resolve('src/preload/index.ts') } } },
  renderer: { root: 'src/renderer', plugins: [react()], build: { rollupOptions: { input: resolve('src/renderer/index.html') } } },
});
