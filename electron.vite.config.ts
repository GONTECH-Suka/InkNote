import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import { existsSync, lstatSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';

// Explicitly unlink generated files: recursive rmSync in the current Windows
// build environment has reported success while leaving old files in place.
function cleanOutput(target: 'main' | 'preload' | 'renderer') {
  const output = resolve('out', target);
  return { name: `inknote-clean-${target}`, apply: 'build' as const, buildStart() {
    for (const path of [resolve('out'), output]) if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw Error('Build output must not be a symlink');
    // Both absolute paths are fixed descendants of this project's generated out/.
    const remove = (path: string) => {
      const entry = lstatSync(path);
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        for (const name of readdirSync(path)) remove(resolve(path, name));
        rmdirSync(path);
      } else unlinkSync(path);
    };
    if (existsSync(output)) remove(output);
  } };
}

export default defineConfig({
  main: { plugins: [cleanOutput('main')], build: { outDir: resolve('out/main'), emptyOutDir: true, rollupOptions: { output: { interop: 'auto' }, input: {
    index: resolve('src/main/index.ts'), service: resolve('src/service/entry.ts'), 'terminal-worker': resolve('src/main/terminal-worker.ts'),
  } } } },
  preload: { plugins: [cleanOutput('preload')], build: { outDir: resolve('out/preload'), emptyOutDir: true, externalizeDeps: false, rollupOptions: { input: resolve('src/preload/index.ts') } } },
  renderer: { root: 'src/renderer', plugins: [react(), cleanOutput('renderer')], build: { outDir: resolve('out/renderer'), emptyOutDir: true, minify: 'esbuild', rollupOptions: {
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
