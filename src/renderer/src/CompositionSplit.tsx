import { t } from '../../shared/i18n';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

const LEFT_MIN = 320, RIGHT_MIN = 310, HANDLE = 8, DEFAULT_RATIO = .55;
export function CompositionSplit({ composing, aside, children }: { composing: boolean; aside: ReactNode; children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null), dragging = useRef<number | null>(null);
  const [width, setWidth] = useState(0), [ratio, setRatio] = useState(DEFAULT_RATIO), [resizing, setResizing] = useState(false);
  const active = Boolean(aside), stacked = width > 0 && width < LEFT_MIN + RIGHT_MIN + HANDLE;
  const available = Math.max(1, width - HANDLE);
  const minimum = width ? LEFT_MIN / available : .15, maximum = width ? 1 - RIGHT_MIN / available : .85;
  const clamp = (value: number) => Math.max(minimum, Math.min(maximum, value));
  const effective = stacked ? DEFAULT_RATIO : clamp(ratio);
  useEffect(() => {
    const node = host.current; if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => { if (entries[0]) setWidth(entries[0].contentRect.width); });
    observer.observe(node); return () => observer.disconnect();
  }, []);
  useEffect(() => { if (stacked || !active) { dragging.current = null; setResizing(false); } }, [stacked, active]);
  const style = active && !stacked ? { '--composition-left': `${effective}fr`, '--composition-right': `${1 - effective}fr` } as CSSProperties : undefined;
  return <div ref={host} style={style} className={composing ? `composition-layout${active ? ' with-candidate' : ''}${stacked && active ? ' is-stacked' : ''}${resizing ? ' is-resizing' : ''}` : 'reading-layout'}>
    {children}
    {active && !stacked && <div className="composition-divider" role="separator" aria-label={t('调整笔记与 AI 侧栏宽度')} aria-orientation="vertical"
      aria-valuemin={Math.round(minimum * 100)} aria-valuemax={Math.round(maximum * 100)} aria-valuenow={Math.round(effective * 100)}
      aria-valuetext={t('笔记 {{1}}%，AI 侧栏 {{2}}%', { 1: Math.round(effective * 100), 2: Math.round((1 - effective) * 100) })} tabIndex={0}
      title={t('拖动调整两栏宽度，双击恢复默认比例')} onDoubleClick={() => setRatio(DEFAULT_RATIO)}
      onPointerDown={event => { if (event.button !== 0) return; event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId); dragging.current = event.pointerId; setResizing(true); }}
      onPointerMove={event => {
        if (dragging.current !== event.pointerId || !host.current) return;
        const bounds = host.current.getBoundingClientRect(), usable = bounds.width - HANDLE;
        setRatio(Math.max(LEFT_MIN / usable, Math.min(1 - RIGHT_MIN / usable, (event.clientX - bounds.left - HANDLE / 2) / usable)));
      }}
      onPointerUp={event => { if (dragging.current !== event.pointerId) return; dragging.current = null; setResizing(false); if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
      onPointerCancel={() => { dragging.current = null; setResizing(false); }} onLostPointerCapture={() => { dragging.current = null; setResizing(false); }}
      onKeyDown={event => {
        if (!['ArrowLeft','ArrowRight','Home','End','Enter'].includes(event.key)) return; event.preventDefault();
        const step = event.shiftKey ? .1 : .02;
        setRatio(event.key === 'Home' ? minimum : event.key === 'End' ? maximum : event.key === 'Enter' ? DEFAULT_RATIO : clamp(effective + (event.key === 'ArrowLeft' ? -step : step)));
      }} />}
    {aside}
  </div>;
}
