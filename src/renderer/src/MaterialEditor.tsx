import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AnnotationDocument } from '../../shared/annotations';
import type { AssetView, MaterialSnapshot } from '../../shared/contracts';
import { SafeImage } from './SafeImage';
import { AnnotationCanvas, type CaptureCanvasLayout } from './images/AnnotationCanvas';
import { createAnnotationHistory } from './images/history';
import { prepareMaterialImage } from './images/prepare';
import type { OutputSpec } from '../../shared/images';

export interface MaterialEditorHandle { flush(): Promise<void>; prepareImage(): Promise<AssetView> }
export const MaterialEditor = forwardRef<MaterialEditorHandle, {
  material: MaterialSnapshot; readOnly: boolean; onSaved: (material: MaterialSnapshot) => void;
  initialRange?: OutputSpec['range']; onRangeChange?: (range: OutputSpec['range']) => void;
  captureLayout?: CaptureCanvasLayout;
}>(function MaterialEditor({ material, readOnly, onSaved, initialRange = 'full', onRangeChange, captureLayout }, ref) {
  const latest = useRef(material);
  const document = useRef<AnnotationDocument>(structuredClone(material.annotations));
  const [annotations, setAnnotations] = useState(document.current);
  const [status, setStatus] = useState('标注已保存');
  const [error, setError] = useState('');
  const [history] = useState(() => createAnnotationHistory(material.annotations));
  const [range, setRange] = useState<OutputSpec['range']>(initialRange);
  const [preview, setPreview] = useState<AssetView | null>(null); const [outputBusy, setOutputBusy] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const revision = useRef(0); const acknowledged = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  async function flush() {
    if (timer.current) clearTimeout(timer.current);
    const task = queue.current.catch(() => {}).then(async () => {
      if (revision.current === acknowledged.current) return;
      const seq = revision.current;
      const snapshot = structuredClone(document.current);
      setStatus('正在保存标注…');
      const response = await window.inknote.materials.updateAnnotations({ materialId: material.id,
        expectedEditSeq: latest.current.editSeq, annotations: snapshot, source: latest.current.source });
      if (!response.ok) throw new Error(`标注未能保存（${response.error.code}），修改仍保留在当前画面。`);
      latest.current = response.value; acknowledged.current = seq;
      setStatus(revision.current === seq ? '标注已保存' : '标注待保存'); setError(''); onSaved(response.value);
    });
    queue.current = task;
    try { await task; } catch (cause) { setStatus('标注未保存'); throw cause; }
  }
  async function prepareImage() { await flush(); return prepareMaterialImage(latest.current, range); }
  useImperativeHandle(ref, () => ({ flush, prepareImage }));
  function chooseRange(next: OutputSpec['range']) { setRange(next); setPreview(null); onRangeChange?.(next); }
  function replace(next: AnnotationDocument) {
    document.current = next; revision.current++; setAnnotations(next); setStatus('标注待保存');
    setPreview(null);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush().catch(cause => setError(cause.message)); }, 500);
  }
  function change(next: AnnotationDocument) {
    if (next.items.filter(item => 'text' in item).length > document.current.items.filter(item => 'text' in item).length) setDetailsOpen(true);
    if (next.crops.length > document.current.crops.length) chooseRange({ cropId: next.crops.at(-1)!.cropId });
    history.commit(next); replace(next);
  }
  function undo() { const next = history.undo(); if (next) replace(next); }
  function redo() { const next = history.redo(); if (next) replace(next); }
  const locked = readOnly || outputBusy;
  const output = <>
    <div className="annotation-output"><label>笔记中的图片<select aria-label="笔记中的图片" title="只决定写入笔记时使用的图片范围，不会改变原图" disabled={locked} value={typeof range === 'string' ? range : range.cropId}
      onChange={event => chooseRange(event.target.value === 'full' ? 'full' : { cropId: event.target.value })}>
      <option value="full">整张图片（含标注）</option>{annotations.crops.map((crop, index) => <option key={crop.cropId} value={crop.cropId}>裁剪区域 {index + 1} · {Math.ceil(crop.rect.width)}×{Math.ceil(crop.rect.height)}</option>)}
      {typeof range !== 'string' && !annotations.crops.some(crop => crop.cropId === range.cropId) && <option value={range.cropId}>该裁剪框已删除，请重新选择</option>}
    </select></label><button disabled={locked} onClick={() => { setOutputBusy(true); setError(''); void prepareImage().then(setPreview).catch(cause => setError(cause.message)).finally(() => setOutputBusy(false)); }}>预览效果</button></div>
    {preview && <SafeImage source={`../assets/${preview.assetId}.png`} alt="已生成的笔记图片" />}
  </>;
  const details = <>
    {!captureLayout && material.source.appName && <p className="muted">来源：{material.source.appName} {material.source.windowTitle}</p>}
    {annotations.items.filter(item => 'text' in item).map(item => 'text' in item && <label className="material-text" key={item.id}>
      {item.kind === 'question' ? '问题' : '批注'}{item.rect ? '（所选区域）' : '（整张图片）'}
      <textarea aria-label={`${item.kind === 'question' ? '问题' : '批注'}（${item.rect ? '所选区域' : '整张图片'}）`} placeholder={item.kind === 'question' ? '写下你想弄明白的问题…' : '补充背景或自己的想法…'} value={item.text} maxLength={10000} disabled={locked} onChange={event => change({ ...document.current,
        items: document.current.items.map(old => old.id === item.id && 'text' in old ? { ...old, text: event.target.value } : old) })} />
      <button className="quiet" disabled={locked} onClick={() => change({ ...document.current, items: document.current.items.filter(old => old.id !== item.id) })}>删除这条{item.kind === 'question' ? '问题' : '批注'}</button>
    </label>)}
    <div className="actions"><button disabled={locked} onClick={() => change({ ...document.current,
      items: [...document.current.items, { id: crypto.randomUUID(), kind: 'question', text: '' }] })}>添加整图问题</button>
      <button disabled={locked} onClick={() => change({ ...document.current,
      items: [...document.current.items, { id: crypto.randomUUID(), kind: 'comment', text: '' }] })}>添加整图批注</button></div>
  </>;
  const feedback = error && <p className="form-error" role="alert">{error}<button disabled={readOnly} onClick={() => void flush().catch(cause => setError(cause.message))}>重试保存标注</button></p>;
  return <section className={`material-editor${captureLayout ? ' capture-material-editor' : ''}`}>
    {!captureLayout && <div className="pane-label">图片与标注 · {status}</div>}
    <AnnotationCanvas material={material} annotations={annotations} readOnly={locked} onChange={change} undo={undo} redo={redo} canUndo={history.canUndo()} canRedo={history.canRedo()} captureLayout={captureLayout} />
    {captureLayout ? captureLayout.toolbar && createPortal(<>
      <div className="capture-detail-toggle"><span role="status">{status}</span><button aria-expanded={detailsOpen} disabled={locked} onClick={() => setDetailsOpen(!detailsOpen)}>文字说明{annotations.items.some(item => 'text' in item) ? `（${annotations.items.filter(item => 'text' in item).length}）` : ''}</button></div>
      {(annotations.crops.length > 0 || range !== 'full') && output}
      {detailsOpen && <div className="capture-details">{details}</div>}{feedback}
    </>, captureLayout.toolbar) : <>{output}{details}{feedback}</>}
  </section>;
});
