import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  main: { build: { rollupOptions: { output: { interop: 'auto' }, input: {
    index: resolve('src/main/index.ts'), service: resolve('src/service/entry.ts'),
  } } } },
  preload: { build: { externalizeDeps: false, rollupOptions: { input: resolve('src/preload/index.ts') } } },
  renderer: { root: 'src/renderer', plugins: [react()], build: { rollupOptions: {
    input: resolve('src/renderer/index.html'),
    onwarn(warning, warn) {
      // These explanatory Zod comments quote PURE syntax without annotating a call.
      const id = warning.id?.replace(/\\/g, '/');
      const knownComment = id?.endsWith('/node_modules/zod/v4/core/regexes.js') && warning.message.includes('esbuild will not drop a `@__PURE__` call whose own argument') ||
        id?.endsWith('/node_modules/zod/v4/core/util.js') && warning.message.includes('Wrapped in a `@__PURE__` IIFE: esbuild never tree-shakes');
      if (warning.code === 'INVALID_ANNOTATION' && knownComment) return;
      warn(warning);
    },
  } } },
});
