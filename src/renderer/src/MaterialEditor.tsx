import { t } from '../../shared/i18n';
import { SelectValue } from './SelectValue';
import { errorMessage, userMessage, UserFacingError } from './user-feedback';
import { forwardRef, useEffect, useId, useImperativeHandle, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { textAnnotations, type AnnotationDocument } from '../../shared/annotations';
import type { AssetView, MaterialSnapshot } from '../../shared/contracts';
import { SafeImage } from './SafeImage';
import { AnnotationCanvas, type CaptureCanvasLayout } from './images/AnnotationCanvas';
import { createAnnotationHistory } from './images/history';
import { prepareMaterialImage } from './images/prepare';
import type { OutputSpec } from '../../shared/images';
import { Icon, IconButton } from './Icon';
import { ErrorPopup } from './ErrorPopup';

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
  const [textHint, setTextHint] = useState('');
  const textInput = useRef<HTMLTextAreaElement>(null);
  const textId = useId(), hintId = useId();
  const [history] = useState(() => createAnnotationHistory(material.annotations));
  const [range, setRange] = useState<OutputSpec['range']>(initialRange);
  const [preview, setPreview] = useState<AssetView | null>(null); const [outputBusy, setOutputBusy] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [activeTextId, setActiveTextId] = useState<string | null>(null);
  const revision = useRef(0); const acknowledged = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => { if (activeTextId && detailsOpen) textInput.current?.focus(); }, [activeTextId, detailsOpen]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  async function flush() {
    if (timer.current) clearTimeout(timer.current);
    const task = queue.current.catch(() => {}).then(async () => {
      if (revision.current === acknowledged.current) return;
      const seq = revision.current;
      const snapshot = structuredClone(document.current);
      snapshot.items = snapshot.items.filter(item => !('text' in item) || Boolean(item.text.trim()));
      setStatus('正在保存标注…');
      if (JSON.stringify(snapshot) !== JSON.stringify(latest.current.annotations)) {
        const response = await window.inknote.materials.updateAnnotations({ materialId: material.id,
          expectedEditSeq: latest.current.editSeq, annotations: snapshot, source: latest.current.source });
        if (!response.ok) throw new UserFacingError(userMessage(response.error.code, t('标注保存失败，当前修改已保留，可重试')));
        latest.current = response.value; onSaved(response.value);
      }
      acknowledged.current = seq;
      setStatus(revision.current !== seq ? '标注待保存' : document.current.items.some(item => 'text' in item && !item.text.trim()) ? '请填写问题或批注' : '标注已保存'); setError('');
    });
    queue.current = task;
    try { await task; } catch (cause) { setStatus('标注未保存'); throw new UserFacingError(errorMessage(cause, t('标注保存失败，当前修改已保留，可重试'))); }
  }
  async function prepareImage() { await flush(); return prepareMaterialImage(latest.current, range); }
  useImperativeHandle(ref, () => ({ flush, prepareImage }));
  function chooseRange(next: OutputSpec['range']) { setRange(next); setPreview(null); onRangeChange?.(next); }
  function replace(next: AnnotationDocument) {
    if (typeof range !== 'string' && !next.crops.some(crop => crop.cropId === range.cropId)) chooseRange('full');
    document.current = next; revision.current++; setAnnotations(next); setStatus('标注待保存');
    setPreview(null);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush().catch(cause => setError(errorMessage(cause))); }, 500);
  }
  function change(next: AnnotationDocument) {
    setTextHint('');
    const addedText = next.items.find(item => 'text' in item && !document.current.items.some(old => old.id === item.id));
    if (addedText) { setDetailsOpen(true); setActiveTextId(addedText.id); }
    if (next.crops.length > document.current.crops.length) chooseRange({ cropId: next.crops.at(-1)!.cropId });
    history.commit(next); replace(next);
  }
  function undo() { const next = history.undo(); if (next) replace(next); }
  function redo() { const next = history.redo(); if (next) replace(next); }
  function addText(kind: 'question' | 'comment') {
    const empty = document.current.items.find(item => 'text' in item && !item.text.trim());
    if (empty) { setActiveTextId(empty.id); setDetailsOpen(true); setTextHint(t('请先填写空白的问题或批注')); textInput.current?.focus(); return; }
    change({ ...document.current, items: [...document.current.items, { id: crypto.randomUUID(), kind, text: '' }] });
  }
  const locked = readOnly || outputBusy;
  const rangeControl = (label: string) => <label className="annotation-range-control">{label}<select aria-label={label} title={t('只决定写入笔记时使用的图片范围，不会改变原图')} disabled={locked} value={typeof range === 'string' ? range : range.cropId}
      onChange={event => chooseRange(event.target.value === 'full' ? 'full' : { cropId: event.target.value })}>
      <SelectValue/><option value="full">{t('整张图片（含标注）')}</option>{annotations.crops.map((crop, index) => <option key={crop.cropId} value={crop.cropId}>{t('裁剪区域 ')}{index + 1} · {Math.ceil(crop.rect.width)}×{Math.ceil(crop.rect.height)}</option>)}
      {typeof range !== 'string' && !annotations.crops.some(crop => crop.cropId === range.cropId) && <option value={range.cropId}>{t('该裁剪框已删除，请重新选择')}</option>}
    </select></label>;
  const output = <>
    <div className="annotation-output">{rangeControl(t('笔记中的图片'))}<button disabled={locked} aria-expanded={Boolean(preview)} onClick={() => { if (preview) { setPreview(null); return; } setOutputBusy(true); setError(''); void prepareImage().then(setPreview).catch(cause => setError(errorMessage(cause, t('图片暂时无法处理，请稍后重试')))).finally(() => setOutputBusy(false)); }}>{preview ? t('收起预览') : t('预览效果')}</button></div>
    {preview && <SafeImage source={`../assets/${preview.assetId}.png`} alt={t('已生成的笔记图片')} />}
  </>;
  const textEntries = textAnnotations(annotations);
  const textItems = textEntries.map(entry => entry.item);
  const activeText = textItems.find(item => item.id === activeTextId) ?? textItems.at(-1);
  const details = <div className="annotation-text-composer">
    {textItems.length > 0 && <div className="annotation-text-header"><label>{t('问题与批注')}<select aria-label={t('切换问题或批注')} disabled={locked} value={activeText?.id ?? ''} onChange={event => { setActiveTextId(event.target.value); setTextHint(''); }}>
      <SelectValue/>{textEntries.map(({ item, label, scope }) => <option key={item.id} value={item.id}>{label} · {item.kind === 'question' ? t('问题') : t('批注')} · {t(scope)}</option>)}
    </select></label><span>{t('共 ')}{textItems.length}{t(' 条')}</span></div>}
    {activeText && [activeText].map(item => <div className="material-text" key={item.id}>
      <div className="material-text-heading"><label htmlFor={textId}>{item.kind === 'question' ? t('问题') : t('批注')}<span>{item.rect ? t('所选区域') : t('整张图片')}</span></label>
        <IconButton icon="trash" className="text-delete" label={t('删除这条{{1}}', { 1: item.kind === 'question' ? t('问题') : t('批注') })} disabled={locked} onClick={() => { setTextHint(''); change({ ...document.current, items: document.current.items.filter(old => old.id !== item.id) }); }} /></div>
      {textHint && !item.text.trim() && <p className="material-text-validation" role="alert" id={hintId}><Icon name="help" /><span>{textHint}</span></p>}
      <textarea ref={textInput} id={textId} aria-invalid={Boolean(textHint && !item.text.trim())} aria-describedby={textHint && !item.text.trim() ? hintId : undefined} aria-label={`${item.kind === 'question' ? t('问题') : t('批注')}（${item.rect ? t('所选区域') : t('整张图片')}）`} placeholder={item.kind === 'question' ? t('写下你想弄明白的问题…') : t('补充背景或自己的想法…')} value={item.text} maxLength={10000} disabled={locked} onChange={event => change({ ...document.current,
        items: document.current.items.map(old => old.id === item.id && 'text' in old ? { ...old, text: event.target.value } : old) })} />
    </div>)}
    {captureLayout&&<div className="actions"><button disabled={locked} onClick={() => addText('question')}>{t('添加整图问题')}</button>
      <button disabled={locked} onClick={() => addText('comment')}>{t('添加整图批注')}</button></div>}
  </div>;
  const feedback = <ErrorPopup message={error} onDismiss={() => setError('')} action={readOnly ? undefined : { label: t('重试保存标注'),
    onClick: () => void flush().catch(cause => setError(errorMessage(cause, t('图片暂时无法处理，请稍后重试')))) }} />;
  const compactStatus = status === '标注已保存' ? t('已保存') : status === '正在保存标注…' ? t('保存中') : status === '标注待保存' ? t('待保存') : status === '标注未保存' ? t('未保存') : t('待填写');
  const saveStatus = <span className={`annotation-save-status${status === '标注未保存' ? ' is-error' : status !== '标注已保存' ? ' is-pending' : ''}`} role="status" aria-label={t('标注保存状态')} aria-atomic="true" title={t(status)}><span aria-hidden="true" />{compactStatus}</span>;
  const canvas = <AnnotationCanvas material={material} annotations={annotations} readOnly={locked} onChange={change} undo={undo} redo={redo} canUndo={history.canUndo()} canRedo={history.canRedo()} captureLayout={captureLayout} onAddText={addText} saveStatus={captureLayout ? undefined : saveStatus} outputRange={!captureLayout && annotations.crops.length ? rangeControl(t('写入范围')) : undefined} onToolChange={captureLayout ? () => setDetailsOpen(false) : undefined} />;
  return <section className={`material-editor${captureLayout ? ' capture-material-editor' : ''}`}>
    {captureLayout ? canvas : <div className="material-editor-content"><div className="material-visual">{canvas}</div>{textItems.length>0&&details}</div>}
    {captureLayout ? captureLayout.toolbar && createPortal(<>
      <div className="capture-detail-toggle"><span role="status">{t(status)}</span><button aria-expanded={detailsOpen} disabled={locked} onClick={() => setDetailsOpen(!detailsOpen)}>{t('文字说明')}{annotations.items.some(item => 'text' in item) ? `（${annotations.items.filter(item => 'text' in item).length}）` : ''}</button></div>
      {(annotations.crops.length > 0 || range !== 'full') && output}
      {detailsOpen && <div className="capture-details">{details}</div>}{feedback}
    </>, captureLayout.toolbar) : feedback}
  </section>;
});
