const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmdirSync, unlinkSync } = require('node:fs');
const { join, relative, resolve, sep } = require('node:path');
const asar = require('@electron/asar');

(async () => {
  const cache = resolve('.cache'); mkdirSync(cache, { recursive: true });
  const extracted = mkdtempSync(join(cache, 'packaged-service-'));
  try {
    const archive = resolve(process.argv[2] || 'release/win-unpacked/resources/app.asar');
    asar.extractAll(archive, extracted);
    const tests = ['tests/built-service.test.cjs'];
    if (process.platform === 'win32') tests.push('tests/packaged-terminal.test.cjs');
    const { stdout, stderr } = await promisify(execFile)(process.execPath, ['--test', ...tests], {
      windowsHide: true, env: { ...process.env, INKNOTE_SERVICE_BUNDLE: join(extracted, 'out/main/service.js'), INKNOTE_PACKAGED_ASAR: archive },
    });
    process.stdout.write(stdout); process.stderr.write(stderr);
  } finally {
    const inside = relative(cache, extracted);
    if (!inside.startsWith(`..${sep}`) && inside !== '..' && inside.startsWith('packaged-service-')) {
      const remove = path => {
        if (!existsSync(path)) return;
        const entry = lstatSync(path);
        if (entry.isDirectory() && !entry.isSymbolicLink()) { for (const name of readdirSync(path)) remove(join(path, name)); rmdirSync(path); }
        else unlinkSync(path);
      };
      remove(extracted);
    }
  }
})().catch(error => { console.error(error.stdout || error.message, error.stderr || ''); process.exitCode = 1; });
