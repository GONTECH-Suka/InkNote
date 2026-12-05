import { t } from '../../shared/i18n';
import { errorMessage, resultValue, userMessage } from './user-feedback';
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import type { CaptureView } from '../../shared/capture';
import type { MaterialSnapshot, Result } from '../../shared/contracts';
import { imagePoint, pixelCrop, type Point, type RectPx } from '../../shared/image-geometry';
import { MaterialEditor, type MaterialEditorHandle } from './MaterialEditor';
import { ConfirmDialog } from './ConfirmDialog';
import { ErrorPopup } from './ErrorPopup';
import { useLanguage } from './useLanguage';
import { Icon } from './Icon';
import { materialNameMaxLength, normalizeMaterialName } from '../../shared/materials';

function read<T>(result: Result<T>): T { return resultValue(result, t('截图未能完成，请重新截图')); }

export function CaptureApp() {
  useLanguage();
  const capture = window.inknoteCapture;
  const [view, setView] = useState<CaptureView | null>(null); const [frameUrl, setFrameUrl] = useState<string | null>(null);
  const [material, setMaterial] = useState<MaterialSnapshot | null>(null); const [selection, setSelection] = useState<RectPx | null>(null);
  const [loaded, setLoaded] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [renaming, setRenaming] = useState(false), [name, setName] = useState(''), [nameError, setNameError] = useState('');
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => { if (renaming) nameInput.current?.select(); }, [renaming]);
  const [viewport, setViewport] = useState({ width: window.innerWidth, height: window.innerHeight });
  const [tools, setTools] = useState<HTMLDivElement | null>(null);
  const [toolHeight, setToolHeight] = useState(140);
  const image = useRef<HTMLImageElement>(null); const startPoint = useRef<Point | null>(null);
  const editor = useRef<MaterialEditorHandle>(null); const lockedSelection = useRef(false);
  const publishing = useRef(false), cancelling = useRef(false);
  useEffect(() => {
    let active = true;
    if (!capture) { setError(t('截图暂时无法使用，请重新启动应用后再试')); return; }
    void capture.getSession().then(async result => {
      const session = read(result); if (!active) return;
      setView(session.view); setFrameUrl(session.frameUrl);
      if (session.view.material) {
        const snapshot = read(await window.inknote.materials.get({ materialId: session.view.material.materialId }));
        if (active) setMaterial(snapshot);
      }
    }).catch(cause => { if (active) setError(errorMessage(cause, t('截图未能完成，请重新截图'))); });
    const resize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', resize);
    return () => { active = false; window.removeEventListener('resize', resize); };
  }, []);
  async function cancel() {
    if (cancelling.current || busy && !publishing.current || !view || !capture) return;
    cancelling.current = true;
    setBusy(true); setError('');
    try {
      read(await capture.cancel({ captureSessionId: view.captureSessionId }));
    }
    catch (cause) { cancelling.current = false; setError(errorMessage(cause, t('截图未能取消，请重试'))); setBusy(false); }
  }
  const cancelRef = useRef(cancel); cancelRef.current = cancel;
  useEffect(() => window.inknote.runtime.onCloseRequested(() => { void cancelRef.current(); }), []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (event.defaultPrevented || document.querySelector('[role="menu"], [role="listbox"], dialog[open]')) return;
      if (typeof CSS !== 'undefined' && CSS.supports?.('selector(select:open)') && document.querySelector('select:open')) return;
      if (view && !renaming && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); void cancelRef.current(); }
    };
    window.addEventListener('keydown', key, true); return () => window.removeEventListener('keydown', key, true);
  }, [view, renaming]);
  useEffect(() => {
    if (!tools) return;
    const panel = tools.parentElement!;
    const measure = () => setToolHeight(panel.getBoundingClientRect().height || 140);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure); observer.observe(panel);
    return () => observer.disconnect();
  }, [tools]);
  function point(event: ReactMouseEvent): Point | null {
    if (!image.current || !view) return null;
    const bounds = image.current.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return null;
    return imagePoint({ x: event.clientX, y: event.clientY }, { x: bounds.left, y: bounds.top, width: bounds.width, height: bounds.height }, view);
  }
  function select(event: ReactMouseEvent, finished = false) {
    if (!view || !startPoint.current || busy || lockedSelection.current) return;
    const end = point(event); if (!end) return;
    const start = startPoint.current;
    let selected: RectPx | null = null;
    try { selected = pixelCrop({ x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) }, view); setSelection(selected); }
    catch { setSelection(null); }
    if (finished) { startPoint.current = null; if (selected) void confirm(selected); }
  }
  async function confirm(selected = selection) {
    if (!selected || !view || !capture || busy) return;
    setBusy(true); setError(''); lockedSelection.current = true;
    publishing.current = true;
    try {
      const captured = read(await capture.confirm({ captureSessionId: view.captureSessionId, selection: selected }));
      if (cancelling.current) return;
      setView({ ...view, state: 'editing', material: captured });
      setMaterial(read(await window.inknote.materials.get({ materialId: captured.materialId })));
    } catch (cause) { if (!cancelling.current) setError(errorMessage(cause, t('截图未能完成，请重新截图'))); }
    finally { publishing.current = false; if (!cancelling.current) setBusy(false); }
  }
  async function finish(action: 'basket' | 'draft') {
    if (!view || !capture || !material || busy) return;
    setBusy(true); setError('');
    try {
      await editor.current?.flush();
      const output = action === 'draft' ? await editor.current!.prepareImage() : null;
      const snapshot = read(await window.inknote.materials.get({ materialId: material.id }));
      read(await capture.finish({ captureSessionId: view.captureSessionId, action, expectedEditSeq: snapshot.editSeq,
        ...(output ? { outputAssetId: output.assetId } : {}) }));
    } catch (cause) { setError(errorMessage(cause, t('截图未能完成，请重新截图'))); setBusy(false); }
  }
  async function saveName() {
    if (busy || !material) return;
    const next = normalizeMaterialName(name);
    if (!next) { setNameError(userMessage('INVALID_MATERIAL_NAME')); nameInput.current?.focus(); return; }
    setBusy(true); setNameError('');
    try {
      await editor.current?.flush();
      setMaterial(read(await window.inknote.materials.rename({ materialId: material.id, expectedName: material.name, name: next })));
      setRenaming(false);
    } catch (cause) { setNameError(errorMessage(cause)); } finally { setBusy(false); }
  }
  const fit = view ? Math.min(viewport.width / view.width, viewport.height / view.height) : 1;
  const width = (view?.width ?? 0) * fit; const height = (view?.height ?? 0) * fit;
  const editing = view?.state === 'editing';
  const crop = selection ? { left: (viewport.width - width) / 2 + selection.x * fit,
    top: (viewport.height - height) / 2 + selection.y * fit, width: selection.width * fit, height: selection.height * fit } : null;
  const toolWidth = Math.min(620, Math.max(0, viewport.width - 16));
  const toolLeft = crop ? Math.max(8, Math.min(crop.left + crop.width - toolWidth, viewport.width - toolWidth - 8)) : 8;
  const cropBottom = crop ? crop.top + crop.height : 0;
  const below = Math.min(cropBottom + 10, viewport.height - toolHeight - 8);
  const toolTop = below >= cropBottom + 4 ? below : crop && crop.top - toolHeight - 10 >= 8 ? crop.top - toolHeight - 10 :
    Math.max(8, viewport.height - toolHeight - 8);
  return <main className="capture-selection-root" data-phase={editing ? 'editing' : 'selecting'}>
    {renaming && <ConfirmDialog title={t('命名截图')} confirmLabel={t('保存名称')} tone="primary" focusInput busy={busy} error={nameError} onCancel={() => setRenaming(false)} onConfirm={() => void saveName()}>
      <label className="capture-name-field">{t('名称')}<input ref={nameInput} aria-label={t('截图名称')} aria-invalid={Boolean(nameError)} value={name} maxLength={materialNameMaxLength} disabled={busy} onChange={event => { setName(event.target.value); setNameError(''); }} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); void saveName(); } }}/></label>
    </ConfirmDialog>}
    <div className="capture-selection" aria-label={t('截图选区')} onMouseDown={event => {
      if (editing || !loaded || busy || lockedSelection.current || event.button !== 0) return;
      startPoint.current = point(event); setSelection(null);
    }} onMouseMove={event => select(event)} onMouseUp={event => select(event, true)} onMouseLeave={event => select(event, true)}>
      {frameUrl && <img ref={image} draggable={false} alt={t('冻结屏幕')} src={frameUrl} onLoad={() => setLoaded(true)} onError={() => setError(t('截图画面无法读取，请取消后重新截图'))}
        style={{ width, height, left: (viewport.width - width) / 2, top: (viewport.height - height) / 2 }} />}
      {crop && <div className="capture-selection-box" style={crop} />}
    </div>
    {editing && crop && <div className="capture-inline-editor" role="region" aria-label={t('截图原位标注')} style={crop}>
      {material ? <MaterialEditor key={material.id} ref={editor} material={material} readOnly={busy} onSaved={setMaterial}
        captureLayout={{ scale: fit, toolbar: tools }} /> :
        <button onClick={() => { void window.inknote.materials.get({ materialId: view.material!.materialId }).then(response => setMaterial(read(response))).catch(cause => setError(errorMessage(cause, t('截图未能完成，请重新截图')))); }}>{t('重新读取素材')}</button>}
    </div>}
    {editing ? <div className="capture-floating-toolbar" role="toolbar" aria-label={t('截图标注工具')} style={{ left: toolLeft, top: toolTop, width: toolWidth }}>
      <div ref={setTools} />
      <div className="capture-finish"><button className="capture-name" aria-label={t('重命名截图')} title={material ? t('命名截图：{{1}}', { 1: material.name }) : t('命名截图')} disabled={busy || !material} onClick={() => { setName(material!.name); setNameError(''); setRenaming(true); }}><Icon name="image"/><span>{material?.name}</span><Icon name="edit"/></button><span className="capture-size">{selection?.width} × {selection?.height}</span>
        <button className="capture-close" aria-label={t('关闭截图')} title={t('取消本次截图（Esc），不保留图片和标注')} disabled={busy} onClick={() => void cancel()}>×</button>
        <button disabled={busy || !material} title={t('将截图放入编辑器，按当前保存方式保存笔记')} onClick={() => void finish('draft')}>{t('写笔记')}</button>
        <button className="primary" title={t('保存截图和标注，稍后在素材篮中整理')} disabled={busy || !material} onClick={() => void finish('basket')}>{t('存入素材篮')}</button></div>
    </div> : <div className="capture-selection-toolbar"><span>{selection ? t('{{1}} × {{2}} 像素', { 1: selection.width, 2: selection.height }) : t('拖动框选 · 松开后直接标注 · Esc 取消')}</span>
      <button disabled={busy && !publishing.current || cancelling.current} onClick={() => void cancel()}>{t('取消截图')}</button>
      {busy && <span role="status">{t('正在准备标注…')}</span>}
      {error && <button className="primary" disabled={busy || !selection || !loaded} onClick={() => void confirm()}>{t('重试原选区')}</button>}
    </div>}
    {!renaming && <ErrorPopup message={error} />}
  </main>;
}
