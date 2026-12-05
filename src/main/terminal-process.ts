import { EventEmitter } from 'node:events';
import { utilityProcess } from 'electron';

export function launchTerminal(entry: string, cwd: string, cols: number, rows: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const child = utilityProcess.fork(entry, [cwd, String(cols), String(rows)], { serviceName: 'InkNote terminal', stdio: 'ignore' });
  const events = new EventEmitter();
  let closing = false;
  let cleanup: ReturnType<typeof setTimeout> | undefined;
  function kill() {
    if (closing) return;
    closing = true;
    cleanup = setTimeout(() => child.kill(), 3000);
    child.postMessage({ type: 'stop' });
  }
  const process = {
    write(data: string) { child.postMessage({ type: 'write', data }); },
    resize(cols: number, rows: number) { child.postMessage({ type: 'resize', cols, rows }); },
    onData(listener: (data: string) => void) {
      events.on('output', listener);
      return { dispose: () => { events.off('output', listener); } };
    },
    onExit(listener: () => void) {
      events.once('exit', listener);
      return { dispose: () => { events.off('exit', listener); } };
    },
    kill,
  };
  return new Promise<typeof process>((resolve, reject) => {
    const timeout = setTimeout(() => { kill(); reject(new Error('TERMINAL_START_FAILED')); }, 10_000);
    signal.addEventListener('abort', kill, { once: true });
    child.on('message', (message: { type: 'ready' } | { type: 'output'; data: string }) => {
      if (message.type === 'ready') { clearTimeout(timeout); resolve(process); }
      else if (!closing) events.emit('output', message.data);
    });
    child.once('exit', () => {
      clearTimeout(timeout); clearTimeout(cleanup);
      signal.removeEventListener('abort', kill);
      reject(new Error('TERMINAL_START_FAILED'));
      events.emit('exit');
    });
  });
}
