const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const { mkdir, mkdtemp, rm } = require('node:fs/promises');
const Module = require('node:module');
const { tmpdir } = require('node:os');
const { basename, dirname, join, resolve } = require('node:path');
const { test } = require('node:test');
const asar = require('@electron/asar');

if (process.argv[2] === '--terminal-worker') {
  // Keep the archive filename so the production worker takes its packaged
  // resolution path to the real node-pty and ConPTY binaries.
  const [archive, cwd] = process.argv.slice(3);
  const entry = join('out', 'main', 'terminal-worker.js');
  const filename = join(archive, entry);
  const parent = new EventEmitter();
  parent.postMessage = message => process.send(message);
  process.parentPort = parent;
  process.on('message', data => parent.emit('message', { data }));
  process.argv = [process.execPath, filename, cwd, '160', '24'];
  const worker = new Module(filename, module);
  worker.filename = filename;
  worker._compile(asar.extractFile(archive, entry).toString('utf8'), filename);
} else {
  const archive = process.env.INKNOTE_PACKAGED_ASAR;
  test('the packaged terminal starts native PowerShell in a Chinese path and can exit or stop', {
    skip: process.platform !== 'win32' || !archive,
  }, async () => {
    const parent = resolve(tmpdir()), root = await mkdtemp(join(parent, 'inknote-packed-terminal-'));
    const cwd = join(root, '笔记 终端');
    try {
      await mkdir(cwd);
      for (const gracefulExit of [true, false]) {
        const child = fork(__filename, ['--terminal-worker', archive, cwd], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
        let output = '', diagnostics = '', sent = false, stopping = false;
        child.stderr.on('data', bytes => { diagnostics += bytes; });
        const verified = () => output.includes('INKNOTE_PTY_OK') && output.includes(cwd) && output.includes('中文');
        child.on('message', message => {
          if (message.type !== 'output') return;
          output += message.data;
          if (!sent && output.includes('PS ')) {
            sent = true;
            child.send({ type: 'resize', cols: 175, rows: 22 });
            const command = "[Console]::WriteLine(('INKNOTE_'+'PTY_OK')); [Console]::WriteLine((Get-Location).Path); [Console]::WriteLine(([string][char]0x4E2D+[char]0x6587));";
            child.send({ type: 'write', data: command + (gracefulExit ? ' exit' : '') + '\r' });
          }
          if (!gracefulExit && !stopping && verified()) { stopping = true; child.send({ type: 'stop' }); }
        });
        const timeout = setTimeout(() => child.kill(), 15_000);
        try {
          const [code] = await once(child, 'exit');
          const context = diagnostics || output.slice(-1500);
          assert.equal(code, 0, context);
          assert.ok(verified(), context);
        } finally { clearTimeout(timeout); }
      }
    } finally {
      if (dirname(root) === parent && basename(root).startsWith('inknote-packed-terminal-')) {
        await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
      }
    }
  });
}
