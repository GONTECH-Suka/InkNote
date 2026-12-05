import { createRequire } from 'node:module';
import { basename, join, resolve } from 'node:path';

const parent = process.parentPort;
if (!parent) throw new Error('UTILITY_PROCESS_REQUIRED');
const [cwd, cols, rows] = process.argv.slice(2);
const requireModule = createRequire(import.meta.url);
// node-pty starts its own Worker from the package directory on Windows.
const archive = resolve(__dirname, '..', '..');
const moduleLocation = basename(archive) === 'app.asar'
  ? resolve(archive, '..', 'app.asar.unpacked', 'node_modules', 'node-pty')
  : 'node-pty';
const { spawn } = requireModule(moduleLocation) as typeof import('node-pty');
const windows = process.platform === 'win32';
const program = windows ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '/bin/sh';
const pty = spawn(program, windows ? ['-NoLogo'] : [], {
  cwd, cols: Number(cols), rows: Number(rows), name: 'xterm-256color',
  // The native ConPTY cleanup path avoids Electron's disabled RunAsNode mode.
  ...(windows ? { useConptyDll: true } : {}),
});

let stopped = false;
pty.onData(data => parent.postMessage({ type: 'output', data }));
pty.onExit(() => {
  stopped = true;
  // Allow the final output IPC to drain and release any remaining native handles.
  setTimeout(() => process.exit(0), 50);
});
parent.on('message', ({ data }) => {
  if (stopped) return;
  if (data.type === 'stop') {
    stopped = true;
    pty.kill();
  } else if (data.type === 'resize') {
    try { pty.resize(data.cols, data.rows); } catch { /* The shell may be exiting. */ }
  } else if (data.type === 'write') {
    pty.write(data.data);
  }
});
parent.postMessage({ type: 'ready' });
