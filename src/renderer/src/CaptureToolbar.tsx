import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { t } from '../../shared/i18n';
import type { ImageSize, Point } from '../../shared/image-geometry';
import { IconButton } from './Icon';

const margin = 8;

export function CaptureToolbar({ viewport, crop, children }: {
  viewport: ImageSize;
  crop: ({ left: number; top: number } & ImageSize) | null;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; start: Point; origin: Point } | null>(null);
  const moved = useRef(false);
  const [height, setHeight] = useState(140);
  const [position, setPosition] = useState<Point | null>(null);

  useLayoutEffect(() => {
    const node = panel.current!;
    const measure = () => setHeight(node.getBoundingClientRect().height || 140);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const width = Math.min(620, Math.max(0, viewport.width - 2 * margin));
  const right = Math.max(margin, viewport.width - width - margin);
  const bottom = Math.max(margin, viewport.height - height - margin);
  const cropBottom = crop ? crop.top + crop.height : 0;
  const below = Math.min(cropBottom + 10, bottom);
  const above = (crop?.top ?? 0) - height - 10;
  const automatic = {
    x: crop ? crop.left + crop.width - width : margin,
    y: below >= cropBottom + 4 ? below : above >= margin ? above : bottom,
  };
  const withinViewport = (x: number, y: number): Point => ({
    x: Math.max(margin, Math.min(x, right)),
    y: Math.max(margin, Math.min(y, bottom)),
  });
  const target = position ?? automatic;
  const { x: left, y: top } = withinViewport(target.x, target.y);

  return <div ref={panel} className="capture-floating-toolbar" role="toolbar" aria-label={t('截图标注工具')} style={{ left, top, width }}>
    <IconButton icon="move" className="capture-panel-move" type="button" label={t('移动截图面板')}
      title={t('拖动移动面板，点击切换上下位置')}
      aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home"
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        moved.current = false;
        drag.current = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, origin: { x: left, y: top } };
      }}
      onPointerMove={event => {
        const gesture = drag.current;
        if (gesture?.pointerId !== event.pointerId) return;
        const dx = event.clientX - gesture.start.x, dy = event.clientY - gesture.start.y;
        if (!moved.current && Math.hypot(dx, dy) < 4) return;
        moved.current = true;
        setPosition(withinViewport(gesture.origin.x + dx, gesture.origin.y + dy));
      }}
      onLostPointerCapture={event => { if (drag.current?.pointerId === event.pointerId) drag.current = null; }}
      onClick={event => {
        if (!moved.current || event.detail === 0) setPosition({ x: left, y: top > (margin + bottom) / 2 ? margin : bottom });
        moved.current = false;
      }}
      onKeyDown={event => {
        const step = event.shiftKey ? 48 : 16;
        const offset = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
        if (!offset && event.key !== 'Home') return;
        event.preventDefault();
        setPosition(offset ? withinViewport(left + offset[0], top + offset[1]) : null);
      }} />
    <div className="capture-toolbar-content">{children}</div>
  </div>;
}
