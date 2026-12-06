import type { TerminalEvent } from '../shared/terminal';

interface TerminalProcess {
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: () => void): { dispose(): void };
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

interface Session {
  abort: AbortController;
  process?: TerminalProcess;
  pendingSize?: { cols: number; rows: number };
  dispose?: () => void;
}

export function createTerminalSession() {
  const sessions = new Map<string, Session>();

  function stop(id: string) {
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    session.abort.abort();
    session.dispose?.();
    session.process?.kill();
  }

  return {
    async start(id: string, launch: (signal: AbortSignal) => Promise<TerminalProcess>, emit: (event: TerminalEvent) => void) {
      if (sessions.has(id)) throw new Error('TERMINAL_ACTIVE');
      const session: Session = { abort: new AbortController() };
      sessions.set(id, session);
      const isCurrent = () => sessions.get(id) === session;
      try {
        const process = await launch(session.abort.signal);
        if (!isCurrent()) { process.kill(); return; }
        session.process = process;
        let output = '', timer: ReturnType<typeof setTimeout> | undefined;
        const flush = () => {
          clearTimeout(timer);
          timer = undefined;
          if (!output || !isCurrent()) return;
          const data = output;
          output = '';
          emit({ id, type: 'output', data });
        };
        const data = process.onData(chunk => {
          output += chunk;
          if (output.length >= 65_536) flush();
          else timer ??= setTimeout(flush, 16);
        });
        const exit = process.onExit(() => {
          if (!isCurrent()) return;
          flush();
          sessions.delete(id);
          session.dispose?.();
          emit({ id, type: 'exit' });
        });
        session.dispose = () => { clearTimeout(timer); data.dispose(); exit.dispose(); };
        if (session.pendingSize) {
          process.resize(session.pendingSize.cols, session.pendingSize.rows);
          session.pendingSize = undefined;
        }
      } catch (error) {
        if (isCurrent()) stop(id);
        throw error;
      }
    },
    write(id: string, data: string) {
      const session = sessions.get(id);
      if (!session) return;
      if (!session.process) throw new Error('TERMINAL_STARTING');
      session.process.write(data);
    },
    resize(id: string, cols: number, rows: number) {
      const session = sessions.get(id);
      if (!session) return;
      if (session.process) session.process.resize(cols, rows);
      else session.pendingSize = { cols, rows };
    },
    stop,
    stopAll() {
      for (const id of sessions.keys()) {
        try { stop(id); } catch { /* Continue closing the remaining terminals. */ }
      }
    },
  };
}
