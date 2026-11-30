import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { MaterialSnapshot, Result } from '../../shared/contracts';
import { MaterialEditor, type MaterialEditorHandle } from './MaterialEditor';
import { prepareMaterialImage } from './images/prepare';
import type { OutputSpec } from '../../shared/images';
import { ConfirmDialog } from './ConfirmDialog';
import { Icon, IconButton } from './Icon';
import { SafeImage } from './SafeImage';
import { BasketNotice } from './BasketNotice';

export interface BasketHandle { flush(): Promise<void> }
const api = window.inknote;
function read<T>(result: Result<T>): T {
  if (!result.ok) throw Error(result.error.code === 'MATERIAL_IN_USE' ? '素材已被笔记引用，不能删除。请先移除所有笔记中的引用，再刷新。' :
    result.error.code === 'BASKET_STALE' ? '素材列表已变化，请刷新后重试。' : `操作未完成（${result.error.code}）`);
  return result.value;
}
export const MaterialBasket = forwardRef<BasketHandle, {
  onUse(seedId: string): Promise<void>; initialMaterialId?: string; retainedAssetIds?: string[];
}>(function MaterialBasket({ onUse, initialMaterialId, retainedAssetIds = [] }, ref) {
  const [usage, setUsage] = useState<'all' | 'used' | 'unused'>('all');
  const [rows, setRows] = useState<MaterialSnapshot[]>([]), [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<string[]>([]), [detail, setDetail] = useState<MaterialSnapshot | null>(null);
  const [ranges, setRanges] = useState<Record<string, OutputSpec['range']>>({});
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [deleting, setDeleting] = useState<string[] | null>(null);
  const [cursor, setCursor] = useState<{ basketOrder: number; id: string } | undefined>(), [nextCursor, setNextCursor] = useState<typeof cursor>();
  const editor = useRef<MaterialEditorHandle>(null), request = useRef(0);
  const guide = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (guide.current?.open && !guide.current.contains(event.target as Node)) guide.current.open = false; };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && guide.current?.open) { event.preventDefault(); event.stopPropagation(); guide.current.open = false; guide.current.querySelector('summary')?.focus(); } };
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, []);
  async function flush() { await editor.current?.flush(); }
  useImperativeHandle(ref, () => ({ flush }));
  async function load() {
    const current = ++request.current; const page = read(await api.basket.list({ usage, cursor, limit: 30 }));
    if (current !== request.current) return;
    setRows(page.items); setRevision(page.basketRevision); setNextCursor(page.nextCursor);
    setSelected(old => old.filter(id => page.items.some(item => item.id === id)));
  }
  useEffect(() => { void load().catch(cause => setError(cause.message)); }, [usage, cursor]);
  useEffect(() => {
    if (initialMaterialId) void api.materials.get({ materialId: initialMaterialId }).then(result => setDetail(read(result))).catch(cause => setError(cause.message));
  }, [initialMaterialId]);
  async function run(action: () => Promise<void>) {
    if (busy) return; setBusy(true); setError(''); setNotice('');
    try { await flush(); await action(); } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); }
  }
  const selectedUsed = rows.some(item => selected.includes(item.id) && item.used);
  return <section className="basket-overlay" aria-label="素材篮">
    <header className="toolbar basket-heading"><div className="basket-heading-title"><Icon name="basket" /><h1>素材篮</h1><details className="basket-guide" ref={guide} onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) event.currentTarget.open = false; }}><summary aria-label="素材使用说明" title="素材使用说明"><Icon name="help" /></summary><p>已使用表示有已保存的笔记引用；移除所有引用后即可删除。选中多张素材可按选择顺序写入同一篇笔记。</p></details></div></header>
    <div className="basket-controls"><select aria-label="素材使用情况" disabled={busy} value={usage} onChange={event => { setUsage(event.target.value as typeof usage); setCursor(undefined); setSelected([]); }}>
      <option value="all">全部素材</option><option value="unused">未使用</option><option value="used">已使用</option></select>
      <IconButton icon="refresh" label="刷新" disabled={busy} onClick={() => void run(load)} />
      <button className="basket-paste" disabled={busy} onClick={() => void run(async () => { read(await api.runtime.importClipboard()); setUsage('all'); setCursor(undefined); await load(); })}><Icon name="clipboard" />粘贴图片</button>
    </div>
    {error && !deleting && <BasketNotice key={`error:${error}`} message={error} error onDismiss={() => setError('')} />}
    {notice && <BasketNotice key={`notice:${notice}`} message={notice} onDismiss={() => setNotice('')} />}
    <div className="basket-content"><div className="material-list">
      <label className="select-page"><input type="checkbox" checked={rows.length > 0 && selected.length === rows.length} disabled={busy || !rows.length} onChange={event => setSelected(event.target.checked ? rows.map(item => item.id) : [])} />全选当前页（{rows.length} 项）</label>
      {!rows.length && <p className="empty">{usage === 'all' ? '还没有图片素材。截图或粘贴图片后会显示在这里。' : '没有符合使用情况的素材。'}</p>}
      {rows.map((material, index) => <div className={`material-card ${detail?.id === material.id ? 'selected' : ''}${selected.includes(material.id) ? ' is-checked' : ''}`} key={material.id}>
        <div className="material-thumbnail"><SafeImage source={`../assets/${material.originalAssetId}.png`} alt="" loading="lazy" /><button className="material-thumbnail-open" aria-label={`预览素材 ${index + 1}`} title={`预览素材 ${index + 1}`} disabled={busy} onClick={() => void run(async () => setDetail(read(await api.materials.get({ materialId: material.id }))))} /></div>
        <div className="material-card-title"><input aria-label={`选择素材 ${index + 1}`} type="checkbox" checked={selected.includes(material.id)} disabled={busy} onChange={event => setSelected(old => event.target.checked ? [...old, material.id] : old.filter(id => id !== material.id))} />
          <button className="quiet" aria-pressed={detail?.id === material.id} disabled={busy} onClick={() => void run(async () => setDetail(read(await api.materials.get({ materialId: material.id }))))}>图片素材 {index + 1}</button>
          <span className={`material-usage ${material.used ? 'used' : 'unused'}`}>{material.used ? '已使用' : '未使用'}</span></div>
        <p className="muted" title={new Date(material.createdAt).toLocaleString('zh-CN')}>{material.width} × {material.height}<span>{new Date(material.createdAt).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })}</span></p>
        <div className="material-card-actions">{selected.includes(material.id) && <span className="selection-order">写入顺序 {selected.indexOf(material.id) + 1}</span>}
          <IconButton icon="trash" label="删除素材" className="danger" disabled={busy || material.used} title={material.used ? '有笔记引用，移除全部引用后才能删除' : '删除该图片素材'} onClick={() => { setError(''); setDeleting([material.id]); }} /></div>
      </div>)}
      <div className="basket-pages">{cursor && <button disabled={busy} onClick={() => { setCursor(undefined); setSelected([]); }}>回到首页</button>}{nextCursor && <button disabled={busy} onClick={() => { setCursor(nextCursor); setSelected([]); }}>下一页</button>}</div>
    </div><div className="material-detail">{detail ? <MaterialEditor key={detail.id} ref={editor} material={detail} readOnly={busy} initialRange={ranges[detail.id] ?? 'full'} onRangeChange={range => setRanges(old => ({ ...old, [detail.id]: range }))} onSaved={updated => { setDetail(updated); setRows(old => old.map(item => item.id === updated.id ? updated : item)); }} /> : <div className="material-detail-empty"><Icon name="image" /><h2>选择一张图片</h2><p>查看、标注，或选中多张写入笔记。</p></div>}</div></div>
    <footer className="basket-footer"><span>{selected.length ? `已选择 ${selected.length} 项${selectedUsed ? ' · 已使用素材不能删除' : ''}` : '选择素材，整理成一篇笔记'}</span>{selected.length > 0 && <div className="actions">
      <IconButton icon="close" label="取消选择" disabled={busy} onClick={() => setSelected([])} />
      <IconButton icon="trash" label="删除所选" className="danger" disabled={busy || selectedUsed} title={selectedUsed ? '请取消选择已使用素材后再删除' : '删除选中的未使用素材'} onClick={() => { setError(''); setDeleting(selected); }} />
      <button className="primary" disabled={busy || !selected.length} onClick={() => void run(async () => {
        const materials = await Promise.all(selected.map(async materialId => read(await api.materials.get({ materialId })))); const assetIds: string[] = [];
        for (const material of materials) assetIds.push((await prepareMaterialImage(material, ranges[material.id] ?? 'full')).assetId);
        const seed = read(await api.materials.prepareDraft({ orderedMaterialIds: selected, expectedEditSeqs: materials.map(item => item.editSeq), selectedAssetIds: assetIds, trackUsageOnly: true })); await onUse(seed.seedId);
      })}>写入新笔记</button></div>}</footer>
    {deleting && <ConfirmDialog title={`删除 ${deleting.length} 项图片素材？`} confirmLabel="确认删除" busy={busy} error={error} onCancel={() => { setDeleting(null); setError(''); }} onConfirm={() => void run(async () => {
      const result = read(await api.materials.remove({ materialIds: deleting, expectedBasketRevision: revision, retainedAssetIds }));
      if (detail && deleting.includes(detail.id)) setDetail(null); setSelected([]); setDeleting(null);
      setNotice(result.pendingCount ? '素材已移除，部分图片文件暂未清理，重启后会重试。' : result.retainedCount ? '素材已删除，当前打开文件仍用到的图片资源已保留。' : '素材和未引用的图片文件已删除。'); await load();
    })}><p>仅删除未被笔记引用的素材。删除后无法从素材篮恢复。</p><p>当前未保存文件仍用到的图片资源会保留，避免丢失编辑内容。</p></ConfirmDialog>}
  </section>;
});
