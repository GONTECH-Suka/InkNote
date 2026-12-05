// Production renderer + real built service; only OS/preload are adapted for Chrome.
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { resolve } = require('node:path');
const run = promisify(execFile);
const scenarios = [
  ['notes', {}], ['notes', { INKNOTE_IMAGE_PREVIEW: '1' }], ['notes', { INKNOTE_LANGUAGE: '1' }],
  ['notes', { INKNOTE_MATERIAL_CATALOG: '1' }], ['notes', { INKNOTE_SIDEBAR_LAYOUT: '1' }],
  ['notes', { INKNOTE_MATERIAL_COLLECTIONS: '1' }],
  ['notes', { INKNOTE_CROSS_FEATURE: '1' }], ['notes', { INKNOTE_NOTE_CATALOG: '1' }], ['capture', {}], ['capture', { INKNOTE_CAPTURE_QUESTIONS: '1' }], ['generation', {}], ['generation', { INKNOTE_RESIZE_PROBE: '1' }],
  ['capture', { INKNOTE_CAPTURE_LANGUAGE: '1' }], ['generation', { INKNOTE_TEXT_ASSISTANT: '1' }],
  ['generation', { INKNOTE_MATERIAL_ORGANIZATION: '1' }],
  ['workspace', {}],
  ['workspace', { INKNOTE_EXTERNAL_CHANGES: '1' }],
  ['notes', { INKNOTE_TERMINAL: '1' }],
];
(async () => {
  for (const [name, flags] of scenarios) {
    const env = { ...process.env };
    for (const key of ['INKNOTE_IMAGE_PREVIEW', 'INKNOTE_MATERIAL_CATALOG', 'INKNOTE_MATERIAL_COLLECTIONS', 'INKNOTE_SIDEBAR_LAYOUT', 'INKNOTE_SIDEBAR_BASELINE', 'INKNOTE_CROSS_FEATURE', 'INKNOTE_NOTE_CATALOG', 'INKNOTE_CAPTURE_QUESTIONS', 'INKNOTE_CAPTURE_LANGUAGE', 'INKNOTE_RESIZE_PROBE', 'INKNOTE_TEXT_ASSISTANT', 'INKNOTE_MATERIAL_ORGANIZATION', 'INKNOTE_LANGUAGE', 'INKNOTE_TERMINAL']) delete env[key];
    const { stdout, stderr } = await run(process.execPath, [resolve(`scripts/browser-${name}-smoke.cjs`)], {
      env: { ...env, ...flags }, windowsHide: true, timeout: 60000,
    });
    process.stdout.write(stdout); process.stderr.write(stderr);
  }
})().catch(error => { console.error(error.stdout || '', error.stderr || '', error.message); process.exitCode = 1; });
