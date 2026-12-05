import { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '../../shared/i18n';
import type { TerminalBridge } from '../../shared/terminal';
import { Icon, IconButton } from './Icon';
import { TerminalSessionPane } from './TerminalSessionPane';
import '@xterm/xterm/css/xterm.css';
import './terminal.css';

const defaultHeight = 240;
const minHeight = 120;
const shortcut = 'Ctrl+`';
type Tab = { id: string; number: number; noteId?: string };

export function TerminalDock({ api, available, noteId, onActiveChange }: {
  api: TerminalBridge; available: boolean; noteId?: string; onActiveChange(active: boolean): void;
}) {
  const pane = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const nextNumber = useRef(1);
  const drag = useRef<{ pointer: number; y: number; height: number } | null>(null);
  const [open, setOpen] = useState(false);
  const [height, setHeight] = useState(defaultHeight);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [selected, setSelected] = useState<string>();
  const [focusTerminal, setFocusTerminal] = useState(true);
  const [running, setRunning] = useState<ReadonlySet<string>>(() => new Set());
  const visible = open && available;
  const active = running.size > 0;

  const setTabRunning = useCallback((id: string, live: boolean) => {
    setRunning(current => {
      if (current.has(id) === live) return current;
      const next = new Set(current);
      if (live) next.add(id); else next.delete(id);
      return next;
    });
  }, []);

  function addTab() {
    const tab = { id: crypto.randomUUID(), number: nextNumber.current++, noteId };
    setTabs(tabs => [...tabs, tab]);
    setFocusTerminal(true);
    setSelected(tab.id);
  }

  function collapse() {
    setOpen(false);
    const focus = previousFocus.current;
    if (focus?.isConnected && focus.getClientRects().length) focus.focus({ preventScroll: true });
    else trigger.current?.focus({ preventScroll: true });
    previousFocus.current = null;
  }

  function toggle() {
    if (open) { collapse(); return; }
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!tabs.length) addTab();
    setFocusTerminal(true);
    setOpen(true);
  }

  function closeTab(id: string) {
    const position = tabs.findIndex(tab => tab.id === id);
    if (position < 0) return;
    const remaining = tabs.filter(tab => tab.id !== id);
    setTabs(remaining);
    setTabRunning(id, false);
    if (id === selected) {
      setFocusTerminal(true);
      setSelected(remaining[Math.min(position, remaining.length - 1)]?.id);
    }
    if (!remaining.length) collapse();
  }

  useEffect(() => { onActiveChange(active); }, [active, onActiveChange]);
  useEffect(() => {
    if (visible && selected) document.getElementById(`tab-${selected}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [visible, selected]);
  useEffect(() => {
    if (!available) return;
    const key = (event: KeyboardEvent) => {
      if (event.code !== 'Backquote' || !event.ctrlKey || event.shiftKey || event.altKey || event.metaKey ||
        event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
      event.preventDefault(); event.stopPropagation();
      if (!event.repeat) toggle();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [available, open, tabs.length, noteId]);

  const maxHeight = () => Math.max(minHeight, Math.round(window.innerHeight * .55));
  const adjust = (value: number) => setHeight(Math.max(minHeight, Math.min(maxHeight(), value)));
  return <section className="terminal-dock" hidden={!available} aria-label={t('终端')}>
    {visible && <div className="terminal-divider" role="separator" aria-orientation="horizontal" aria-label={t('调整终端高度')} tabIndex={0}
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointer: event.pointerId, y: event.clientY, height: pane.current?.getBoundingClientRect().height ?? height };
      }}
      onPointerMove={event => { if (drag.current?.pointer === event.pointerId) adjust(drag.current.height + drag.current.y - event.clientY); }}
      onLostPointerCapture={() => { drag.current = null; }}
      onKeyDown={event => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown' && event.key !== 'Home') return;
        event.preventDefault();
        adjust(event.key === 'Home' ? defaultHeight : (pane.current?.getBoundingClientRect().height ?? height) + (event.key === 'ArrowUp' ? 24 : -24));
      }} />}
    <header className="terminal-bar">
      <button className="terminal-toggle" type="button" ref={trigger} aria-expanded={visible}
        aria-description={active && !visible ? t('终端运行中') : undefined} title={`${t('展开或收起终端')} (${shortcut})`} onClick={toggle}>
        <Icon name="terminal" />{t('终端')}{active && !visible && <span className="terminal-running-dot" aria-hidden="true" />}
      </button>
      {visible && <>
        <div className="terminal-tabs" role="tablist" aria-label={t('终端标签页')}>
          {tabs.map((tab, index) => <button key={tab.id} type="button" id={`tab-${tab.id}`} role="tab"
            aria-selected={selected === tab.id} aria-controls={tab.id} tabIndex={selected === tab.id ? 0 : -1}
            onClick={() => { setFocusTerminal(true); setSelected(tab.id); }} onKeyDown={event => {
              const { key } = event;
              if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home' && key !== 'End') return;
              event.preventDefault();
              const next = key === 'Home' ? 0 : key === 'End' ? tabs.length - 1 : (index + (key === 'ArrowLeft' ? tabs.length - 1 : 1)) % tabs.length;
              setFocusTerminal(false);
              setSelected(tabs[next].id);
              document.getElementById(`tab-${tabs[next].id}`)?.focus();
            }}>{t('终端 {{1}}', { 1: tab.number })}</button>)}
        </div>
        <div className="terminal-actions">
          <IconButton icon="plus" type="button" label={t('新建终端')} onClick={addTab} />
          <IconButton icon="stop" type="button" label={t('结束终端')} onClick={() => { if (selected) closeTab(selected); }} />
          <IconButton icon="chevronDown" type="button" label={t('收起终端')} onClick={toggle} />
        </div>
      </>}
    </header>
    {tabs.length > 0 && <div className="terminal-panes" ref={pane} hidden={!visible} style={{ height }}>
      {tabs.map(tab => <TerminalSessionPane key={tab.id} api={api} tabId={tab.id} noteId={tab.noteId}
        visible={visible && selected === tab.id} focusOnShow={focusTerminal} onRunningChange={setTabRunning} />)}
    </div>}
  </section>;
}
