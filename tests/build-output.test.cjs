const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { mkdir, readFile, rm, stat, writeFile } = require('node:fs/promises');
const { dirname, join, resolve } = require('node:path');
const run = promisify(execFile);

test('production builds remove obsolete artifacts from every output directory', { timeout: 30000 }, async () => {
  const root = resolve('out');
  const markers = ['main/chunks', 'preload', 'renderer/assets'].map(folder => join(root, folder, 'inknote-obsolete-build-regression.js'));
  try {
    for (const marker of markers) { await mkdir(dirname(marker), { recursive: true }); await writeFile(marker, 'obsolete build'); }
    const pkg = JSON.parse(await readFile('node_modules/electron-vite/package.json', 'utf8'));
    await run(process.execPath, [resolve('node_modules/electron-vite', pkg.bin['electron-vite']), 'build'], { windowsHide: true });
    for (const marker of markers) await assert.rejects(stat(marker), { code: 'ENOENT' });
    for (const file of ['main/index.js', 'main/service.js', 'main/terminal-worker.js', 'preload/index.js', 'renderer/index.html']) assert.ok((await stat(join(root, file))).size > 0);
  } finally { for (const marker of markers) await rm(marker, { force: true }); }
});
