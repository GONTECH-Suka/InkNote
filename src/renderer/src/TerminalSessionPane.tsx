import { useEffect, useRef, useState } from 'react';
import type { Terminal } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import { t } from '../../shared/i18n';
import { terminalInputLimit, type TerminalBridge } from '../../shared/terminal';
import { errorMessage, resultValue } from './user-feedback';

type Status = 'idle' | 'starting' | 'running' | 'ended';

export function TerminalSessionPane({ api, tabId, noteId, visible, focusOnShow, onRunningChange }: {
  api: TerminalBridge; tabId: string; noteId?: string; visible: boolean; focusOnShow: boolean;
  onRunningChange(tabId: string, running: boolean): void;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const session = useRef<string | null>(null);
  const [engine, setEngine] = useState<{ terminal: Terminal; fit: FitAddon } | null>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState('');
  const active = status === 'running' || status === 'starting';

  useEffect(() => { onRunningChange(tabId, active); }, [active, tabId, onRunningChange]);

  useEffect(() => {
    let disposed = false;
    let disposeEngine: (() => void) | undefined;
    void Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]).then(([{ Terminal }, { FitAddon }]) => {
      if (disposed || !surface.current) return;
      const terminal = new Terminal({ disableStdin: true, cursorBlink: true, scrollback: 2000, fontSize: 14,
        fontFamily: 'Cascadia Mono, Consolas, Microsoft YaHei, monospace',
        theme: { background: '#202823', foreground: '#e5ece4', cursor: '#e5ece4', selectionBackground: '#4d675a' } });
      const fit = new FitAddon();
      terminal.loadAddon(fit);
      terminal.open(surface.current);
      const input = terminal.onData(data => {
        const id = session.current;
        if (!id || terminal.options.disableStdin) return;
        // Forward long pastes in order, without splitting UTF-16 surrogate pairs.
        for (let offset = 0; offset < data.length;) {
          let end = Math.min(offset + terminalInputLimit, data.length);
          const next = data.charCodeAt(end);
          if (next >= 0xDC00 && next <= 0xDFFF) end--;
          void api.write({ id, data: data.slice(offset, end) }).then(resultValue).catch(cause => { if (session.current === id) setError(errorMessage(cause)); });
          offset = end;
        }
      });
      const resize = terminal.onResize(({ cols, rows }) => {
        const id = session.current;
        if (id) void api.resize({ id, cols, rows }).catch(() => {});
      });
      const unsubscribe = api.onEvent(event => {
        if (event.id !== session.current) return;
        if (event.type === 'output') terminal.write(event.data);
        else { terminal.options.disableStdin = true; session.current = null; setStatus('ended'); }
      });
      disposeEngine = () => { unsubscribe(); input.dispose(); resize.dispose(); terminal.dispose(); };
      setEngine({ terminal, fit });
    }).catch(cause => { if (!disposed) { setError(errorMessage(cause, t('终端无法加载，请重启 InkNote'))); setStatus('ended'); } });
    return () => {
      disposed = true;
      const id = session.current; session.current = null;
      if (id) void api.stop(id).catch(() => {});
      disposeEngine?.();
    };
  }, [api]);

  function fitVisible() {
    if (!surface.current?.clientWidth || !surface.current.clientHeight || !engine) return;
    const dimensions = engine.fit.proposeDimensions();
    if (dimensions) engine.terminal.resize(Math.min(500, dimensions.cols), Math.min(200, dimensions.rows));
  }
  useEffect(() => {
    if (!visible || !engine || !surface.current) return;
    fitVisible();
    engine.terminal.refresh(0, engine.terminal.rows - 1);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(fitVisible);
    observer.observe(surface.current);
    return () => observer.disconnect();
  }, [visible, engine]);
  useEffect(() => {
    if (visible && status === 'running' && focusOnShow) engine?.terminal.focus();
  }, [visible, engine, status, focusOnShow]);

  async function start() {
    if (!engine || session.current || !visible) return;
    fitVisible();
    const { terminal } = engine;
    terminal.reset();
    const id = crypto.randomUUID(); session.current = id;
    setStatus('starting'); setError('');
    try {
      resultValue(await api.start({ id, noteId, cols: terminal.cols, rows: terminal.rows }));
      if (session.current === id) {
        terminal.options.disableStdin = false;
        setStatus('running');
      }
    } catch (cause) {
      if (session.current !== id) return;
      session.current = null;
      setStatus('ended'); setError(errorMessage(cause, t('终端启动失败，请重试')));
    }
  }
  useEffect(() => { if (visible && status === 'idle') void start(); }, [visible, status, engine]);

  return <div id={tabId} role="tabpanel" aria-labelledby={`tab-${tabId}`} className="terminal-pane" hidden={!visible}>
    {error && <p className="terminal-message" role="alert">{error}</p>}
    {status === 'starting' && <p className="terminal-message" role="status">{t('正在启动终端…')}</p>}
    {status === 'ended' && <div className="terminal-message">
      {!error && <span role="status">{t('终端已结束')}</span>}
      {engine && <button type="button" onClick={() => void start()}>{t('重新启动终端')}</button>}
    </div>}
    <div className="terminal-surface" ref={surface} />
  </div>;
}
