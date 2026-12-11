import { t } from '../../../shared/i18n';
import { errorMessage, UserFacingError } from '../user-feedback';
import { SelectValue } from '../SelectValue';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import Konva from 'konva';
import { createPortal } from 'react-dom';
import { Stage, Layer, Image as CanvasImage } from 'react-konva';
import type { AnnotationDocument } from '../../../shared/annotations';
import type { MaterialSnapshot } from '../../../shared/contracts';
import { pixelCrop, type Point, type RectPx } from '../../../shared/image-geometry';
import { annotationNodes, loadLocalImage } from './scene';
import { MaterialAnnotationToolbar,type AnnotationTool } from './MaterialAnnotationToolbar';

type Tool = AnnotationTool;
const toolNames: Record<Tool, string> = { select: '移动', pen: '画笔', rect: '画框', highlight: '高亮', crop: '裁剪范围', question: '提问', comment: '批注' };
const toolHints: Record<Tool, string> = {
  select: '拖动标注可移动，拖动边角可调整框的大小', pen: '按住鼠标划线或圈出重点',
  rect: '拖动鼠标画出方框', highlight: '拖动鼠标添加高亮',
  crop: '拖动框选笔记使用的图片范围，原图会保留', question: '拖动框选要提问的区域，再填写问题',
  comment: '拖动框选要说明的区域，再填写批注',
};
export interface CaptureCanvasLayout { scale: number; toolbar: HTMLElement | null }
export function AnnotationCanvas({ material, annotations, readOnly, onChange, undo, redo, canUndo, canRedo, captureLayout, onToolChange,onAddText,saveStatus,outputRange }: {
  material: MaterialSnapshot; annotations: AnnotationDocument; readOnly: boolean;
  onChange: (document: AnnotationDocument) => void; undo: () => void; redo: () => void; canUndo: boolean; canRedo: boolean;
  captureLayout?: CaptureCanvasLayout;
  onToolChange?(): void;
  onAddText?(kind:'question'|'comment'):void;
  saveStatus?:ReactNode;
  outputRange?: ReactNode;
}) {
  const [image, setImage] = useState<HTMLImageElement | null>(null); const [error, setError] = useState('');
  const [retry, setRetry] = useState(0); const [tool, setTool] = useState<Tool>(captureLayout ? 'pen' : 'select');
  const [moreOpen, setMoreOpen] = useState(false); const more = useRef<HTMLDivElement>(null); const moreId = useId();
  const [color, setColor] = useState('#e64936'); const [width, setWidth] = useState(4);
  const [userZoom, setZoom] = useState(Math.min(1, 420 / material.width)); const [selected, setSelected] = useState<string | null>(null);
  const zoom = captureLayout?.scale ?? userZoom;
  const [gesture, setGesture] = useState<{ start: Point; end: Point; points: number[] } | null>(null);
  const gestureRef = useRef(gesture); gestureRef.current = gesture;
  const stage = useRef<Konva.Stage>(null); const overlay = useRef<Konva.Layer>(null); const draftLayer = useRef<Konva.Layer>(null);
  const focus = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!moreOpen) return;
    const dismiss = (event: MouseEvent) => { if (!more.current?.contains(event.target as Node)) setMoreOpen(false); };
    document.addEventListener('mousedown', dismiss); return () => document.removeEventListener('mousedown', dismiss);
  }, [moreOpen]);
  useEffect(() => {
    let active = true; let loaded: HTMLImageElement | null = null;
    setImage(null); setError('');
    void window.inknote.runtime.getAssetUrl(material.originalAssetId).then(async response => {
      if (!response.ok) throw new UserFacingError(t('原图缺失或不可读，文字和标注仍保留'));
      loaded = await loadLocalImage(response.value.url);
      if (active) setImage(loaded); else loaded.src = '';
    }).catch(cause => { if (active) setError(errorMessage(cause, t('图片暂时无法读取，请重新打开后重试'))); });
    return () => { active = false; if (loaded) loaded.src = ''; };
  }, [material.originalAssetId, retry]);
  const rectFor = (start: Point, end: Point): RectPx => pixelCrop({ x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) }, material);
  function remove() {
    if (!selected || readOnly) return;
    onChange({ ...annotations, items: annotations.items.filter(item => item.id !== selected), crops: annotations.crops.filter(crop => crop.cropId !== selected) });
    setSelected(null);
  }
  useEffect(() => {
    const layer = overlay.current; if (!layer) return;
    layer.destroyChildren();
    const nodes = annotationNodes(annotations);
    for (const crop of annotations.crops) nodes.push(new Konva.Rect({ id: crop.cropId, ...crop.rect, stroke: '#2a7655', strokeWidth: 2 / zoom, dash: [7 / zoom, 4 / zoom] }));
    for (const node of nodes) {
      const eventNode: Konva.Node = node;
      const id = node.id(); node.draggable(tool === 'select' && !readOnly);
      eventNode.on('mousedown', event => { if (tool !== 'select') return; event.cancelBubble = true; focus.current?.focus(); setSelected(id); });
      eventNode.on('dragend', () => {
        if (readOnly) return;
        const crop = annotations.crops.find(crop => crop.cropId === id);
        const item = annotations.items.find(item => item.id === id);
        const oldRect = crop?.rect ?? (item && 'rect' in item ? item.rect : undefined);
        if (oldRect) {
          const grouped = item?.kind === 'question' || item?.kind === 'comment';
          const rect = { ...oldRect, x: Math.max(0, Math.min(material.width - oldRect.width, (grouped ? oldRect.x : 0) + node.x())),
            y: Math.max(0, Math.min(material.height - oldRect.height, (grouped ? oldRect.y : 0) + node.y())) };
          onChange(crop ? { ...annotations, crops: annotations.crops.map(crop => crop.cropId === id ? { ...crop, rect } : crop) } :
            { ...annotations, items: annotations.items.map(item => item.id === id && 'rect' in item ? { ...item, rect } : item) });
        } else if (item?.kind === 'pen') onChange({ ...annotations, items: annotations.items.map(item => item.id === id && item.kind === 'pen' ? {
          ...item, points: item.points.map((value, index) => value + (index % 2 === 0 ? node.x() : node.y())),
        } : item) });
      });
      layer.add(node);
    }
    const node = nodes.find(node => node.id() === selected);
    if (node && tool === 'select' && !readOnly && node instanceof Konva.Rect) {
      const transformer = new Konva.Transformer({ nodes: [node], rotateEnabled: false, flipEnabled: false,
        boundBoxFunc: (oldBox, next) => next.width < 1 || next.height < 1 ? oldBox : next });
      node.on('transformend', () => {
        const x = Math.max(0, Math.min(material.width - 1, node.x())); const y = Math.max(0, Math.min(material.height - 1, node.y()));
        const rect = { x, y, width: Math.max(1, Math.min(material.width - x, node.width() * node.scaleX())),
          height: Math.max(1, Math.min(material.height - y, node.height() * node.scaleY())) };
        const crop = annotations.crops.some(crop => crop.cropId === node.id());
        onChange(crop ? { ...annotations, crops: annotations.crops.map(crop => crop.cropId === node.id() ? { ...crop, rect } : crop) } :
          { ...annotations, items: annotations.items.map(item => item.id === node.id() && 'rect' in item ? { ...item, rect } : item) });
      }); layer.add(transformer);
    }
    layer.draw();
  }, [annotations, selected, tool, readOnly, image, zoom]);
  useEffect(() => {
    const layer = draftLayer.current; if (!layer) return; layer.destroyChildren();
    if (gesture) {
      if (tool === 'pen') layer.add(new Konva.Line({ points: gesture.points, stroke: color, strokeWidth: width, lineCap: 'round', lineJoin: 'round' }));
      else try { layer.add(new Konva.Rect({ ...rectFor(gesture.start, gesture.end), stroke: color, strokeWidth: width, dash: tool === 'crop' ? [6, 3] : undefined })); } catch { /* A click has no area yet. */ }
    } layer.draw();
  }, [gesture, color, width, tool]);
  function pointer(): Point | null {
    const point = stage.current?.getPointerPosition(); if (!point) return null;
    return { x: Math.max(0, Math.min(material.width, point.x / zoom)), y: Math.max(0, Math.min(material.height, point.y / zoom)) };
  }
  function start() {
    focus.current?.focus(); if (readOnly || tool === 'select') return;
    const point = pointer(); if (point) setGesture({ start: point, end: point, points: [point.x, point.y] });
  }
  function move() {
    const point = pointer(); const current = gestureRef.current;
    if (!point || !current) return;
    setGesture({ ...current, end: point, points: tool === 'pen' && current.points.length < 40_000 ? [...current.points, point.x, point.y] : current.points });
  }
  function end() {
    const current = gestureRef.current; setGesture(null); gestureRef.current = null; if (!current || readOnly) return;
    const id = crypto.randomUUID();
    if (tool === 'pen') {
      const points = current.points.length < 4 ? [...current.points, ...current.points] : current.points;
      onChange({ ...annotations, items: [...annotations.items, { id, kind: 'pen', points, color, widthPx: width }] }); return;
    }
    let rect: RectPx; try { rect = rectFor(current.start, current.end); } catch { return; }
    if (tool === 'crop') onChange({ ...annotations, crops: [...annotations.crops, { cropId: id, rect }] });
    else if (tool === 'rect' || tool === 'highlight') onChange({ ...annotations, items: [...annotations.items,
      { id, kind: tool, rect, color, widthPx: width, opacity: tool === 'highlight' ? 0.35 : 1 }] });
    else if (tool === 'question' || tool === 'comment') onChange({ ...annotations, items: [...annotations.items, { id, kind: tool, rect, text: '' }] });
  }
  const drawing = tool === 'pen' || tool === 'rect' || tool === 'highlight';
  const captureTools = <><div className="annotation-tools">{(['select', 'pen', 'rect', 'highlight', 'question'] as Tool[]).map(value => <button
      key={value} title={t(toolHints[value])} disabled={readOnly} aria-pressed={tool === value} onClick={() => { setTool(value); setMoreOpen(false); onToolChange?.(); }}>{t(toolNames[value])}</button>)}
      <div className="annotation-more" ref={more} onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setMoreOpen(false); more.current?.querySelector('button')?.focus(); }
      }}>
        <button disabled={readOnly} aria-expanded={moreOpen} aria-controls={moreId} title={t('批注与裁剪工具')}
          aria-pressed={tool === 'crop' || tool === 'comment'} onClick={() => setMoreOpen(!moreOpen)}>{tool === 'crop' || tool === 'comment' ? t(toolNames[tool]) : t('更多')}</button>
        {moreOpen && <div className="annotation-more-options" id={moreId} role="group" aria-label={t('更多标注工具')}>{(['comment', 'crop'] as Tool[]).map(value =>
          <button key={value} disabled={readOnly} title={t(toolHints[value])} onClick={() => { setTool(value); setMoreOpen(false); onToolChange?.(); }}>{t(toolNames[value])}</button>)}</div>}
      </div>
      {drawing && <input aria-label={t('标注颜色')} title={tool === 'highlight' ? t('高亮颜色') : t('线条颜色')} type="color" value={color} disabled={readOnly} onChange={event => setColor(event.target.value)} />}
      {(tool === 'pen' || tool === 'rect') && <label className="annotation-style-control">{t('粗细')}<select aria-label={t('线宽')} title={t('线条粗细')} value={width} disabled={readOnly} onChange={event => setWidth(Number(event.target.value))}><SelectValue/>{[2, 4, 8, 12].map((size, index) => <option key={size} value={size}>{[t('细'), t('中'), t('粗'), t('加粗')][index]}</option>)}</select></label>}
      <button disabled={readOnly || !canUndo} title={t('撤销上一步标注')} onClick={undo}>{t('撤销')}</button>{canRedo && <button disabled={readOnly} title={t('恢复刚撤销的标注')} onClick={redo}>{t('重做')}</button>}
      {selected && tool === 'select' && <button disabled={readOnly} onClick={remove}>{t('删除标注')}</button>}
      </div><p className="annotation-instructions">{t(toolHints[tool])}</p></>;
  return <section className="annotation-editor">
    {captureLayout ? captureLayout.toolbar && createPortal(captureTools, captureLayout.toolbar) : <MaterialAnnotationToolbar tool={tool} disabled={readOnly} onTool={value=>{setTool(value);onToolChange?.();}} color={color} onColor={setColor} width={width} onWidth={setWidth} zoom={zoom} onZoom={setZoom} zoomOptions={[Math.min(1,420/material.width),.25,.5,1,1.5].filter((value,index,array)=>array.indexOf(value)===index)} undo={undo} redo={redo} canUndo={canUndo} canRedo={canRedo} canDelete={Boolean(selected)&&tool==='select'} onDelete={remove} onAddText={onAddText} saveStatus={saveStatus} outputRange={outputRange}/>}
    {error ? <div className="disabled-resource">{error}<button onClick={() => setRetry(retry + 1)}>{t('重新读取原图')}</button></div> : !image ? <p className="empty">{t('正在读取原图…')}</p> :
      <div className="annotation-viewport" ref={focus} tabIndex={0} onKeyDown={event => {
        if (event.target !== event.currentTarget || readOnly) return;
        if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); remove(); }
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); if (event.shiftKey) redo(); else undo(); }
      }}><Stage ref={stage} width={material.width * zoom} height={material.height * zoom} scaleX={zoom} scaleY={zoom}
        onMouseDown={start} onMouseMove={move} onMouseUp={end} onMouseLeave={end}>
        <Layer listening={false}><CanvasImage image={image} width={material.width} height={material.height} /></Layer>
        <Layer ref={overlay} clipWidth={material.width} clipHeight={material.height} listening={!readOnly} />
        <Layer ref={draftLayer} listening={false} />
      </Stage></div>}
    {!captureLayout && <p className="muted">{material.width} × {material.height}{t(' 像素')}</p>}
  </section>;
}
