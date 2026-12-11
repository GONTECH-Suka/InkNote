import { getLanguage, t } from '../../shared/i18n';
import { createPortal } from 'react-dom';
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { MaterialSnapshot, Result } from '../../shared/contracts';
import { MaterialEditor, type MaterialEditorHandle } from './MaterialEditor';
import { SvgMaterialEditor, type SvgMaterialEditorHandle } from './SvgMaterialEditor';
import { prepareMaterialImage } from './images/prepare';
import { svgMime, type OutputSpec } from '../../shared/images';
import { ConfirmDialog } from './ConfirmDialog';
import { Icon, IconButton } from './Icon';
import { SafeImage } from './SafeImage';
import { InlineNotice, type NoticeTone } from './InlineNotice';
import { ErrorPopup } from './ErrorPopup';
import { MaterialNotePicker, type CurrentMaterialNote, type MaterialNoteTarget } from './MaterialNotePicker';
import { ActionMenu } from './ActionMenu';
import { errorMessage, resultValue, userMessage, UserFacingError } from './user-feedback';
import { MaterialFilters } from './MaterialFilters';
import { emptyNoteDates, noteDateLabel } from './note-dates';
import { emptyMaterialView, materialFilters, materialCaptureContext, type MaterialBrowserView } from './material-browser';
import { MaterialCollectionControls, MaterialMembershipDialog } from './MaterialCollectionControls';
import type { MaterialCollection, MaterialSearchFilter } from '../../shared/materials';
import './material-catalog.css';
import { materialNameMaxLength, normalizeMaterialName } from '../../shared/materials';
import { BatchSelectionButton } from './BatchSelectionButton';

export interface BasketHandle {
  flush(discardSvg?: boolean): Promise<void>; hasUnsavedSvgChanges(): boolean; saveSvg(): Promise<void>; waitForSvgSave(): Promise<void>;
}
export interface PreparedMaterialNote { seedId: string; insertionMarkdown: string }
const api = window.inknote;
function read<T>(result: Result<T>): T { return resultValue(result, t('素材操作未能完成，请刷新后重试')); }
export const MaterialBasket = forwardRef<BasketHandle, {
  view?: MaterialBrowserView; onViewChange?(view: MaterialBrowserView): void;
  onUse(seed: PreparedMaterialNote, target?: MaterialNoteTarget): Promise<void>; initialMaterialId?: string; retainedAssetIds?: string[]; currentNote?: CurrentMaterialNote; onBusyChange?(busy: boolean): void; sidebarTarget?: HTMLDivElement | null;
  selectionTarget?: HTMLDivElement | null;
  offline?: boolean;
  beforeRemove?(): Promise<void>;
  onOrganize?(seed: PreparedMaterialNote): Promise<void>;
}>(function MaterialBasket({ onUse, onOrganize, beforeRemove, initialMaterialId, retainedAssetIds = [], currentNote, onBusyChange, sidebarTarget, selectionTarget, offline = false, view: controlledView, onViewChange }, ref) {
  const [localView, setLocalView] = useState(emptyMaterialView), view = controlledView ?? localView;
  const [groups, setGroups] = useState<MaterialCollection[]>([]), [memberships, setMemberships] = useState<MaterialSnapshot[] | null>(null);
  const [queryDraft, setQueryDraft] = useState(view.query), [addedId, setAddedId] = useState<string>();
  const [loading, setLoading] = useState(true);
  const latestView = useRef(view); latestView.current = view;
  const mounted = useRef(true), locked = useRef(false), lastAction = useRef<HTMLElement | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current++;
      if (locked.current) onBusyChange?.(false);
    };
  }, [onBusyChange]);
  function commitView(next: MaterialBrowserView) { latestView.current = next; setLocalView(next); onViewChange?.(next); setQueryDraft(next.query); }
  const [rows, setRows] = useState<MaterialSnapshot[]>([]), [revision, setRevision] = useState(0);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [selected, setSelected] = useState<string[]>([]), [detail, setDetail] = useState<MaterialSnapshot | null>(null);
  const [selecting, setSelecting] = useState(false);
  const selectionButton = useRef<HTMLButtonElement>(null);
  const [ranges, setRanges] = useState<Record<string, OutputSpec['range']>>({});
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [noticeTone, setNoticeTone] = useState<NoticeTone>('success');
  const [deleting, setDeleting] = useState<string[] | null>(null);
  const [renaming, setRenaming] = useState<MaterialSnapshot | null>(null), [name, setName] = useState(''), [nameInvalid, setNameInvalid] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => { if (renaming) nameInput.current?.select(); }, [renaming]);
  const [choosingNote, setChoosingNote] = useState<string[] | null>(null);
  const [cursor, setCursor] = useState<MaterialSearchFilter['cursor']>(), [nextCursor, setNextCursor] = useState<typeof cursor>();
  const editor = useRef<MaterialEditorHandle>(null), request = useRef(0);
  const svgEditor = useRef<SvgMaterialEditorHandle>(null);
  const disconnected = useRef(offline); disconnected.current = offline;
  const guide = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (guide.current?.open && !guide.current.contains(event.target as Node)) guide.current.open = false; };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && guide.current?.open) { event.preventDefault(); event.stopPropagation(); guide.current.open = false; guide.current.querySelector('summary')?.focus(); } };
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, []);
  async function flush(discardSvg = false) { await editor.current?.flush(); if (!discardSvg) await svgEditor.current?.flush(); }
  useImperativeHandle(ref, () => ({
    flush,
    hasUnsavedSvgChanges: () => svgEditor.current?.hasUnsavedChanges() ?? false,
    async saveSvg() { await svgEditor.current?.save(); },
    async waitForSvgSave() { await svgEditor.current?.waitForSave(); },
  }));
  async function load(next = latestView.current, pageCursor: MaterialSearchFilter['cursor'] | null = cursor) {
    if (disconnected.current) return;
    const current = ++request.current;
    setLoading(true);
    try {
      const available = read(await api.materialCollections.list({}));
      if (next.scope !== 'all' && next.scope !== 'uncollected' && !available.some(group => group.id === next.scope)) { next = { ...next, scope: 'all' }; pageCursor = undefined; }
      const page = read(await api.materials.search({ ...materialFilters(next), cursor: pageCursor ?? undefined, limit: 30 }));
      if (!mounted.current || disconnected.current || current !== request.current) return;
      setGroups(available); setRows(page.items); setRevision(page.basketRevision); setNextCursor(page.nextCursor); setCursor(pageCursor ?? undefined);
      const scopeChanged = next.scope !== latestView.current.scope;
      commitView(next);
      setSelected(old => scopeChanged ? [] : old.filter(id => page.items.some(item => item.id === id)));
      const keepDraft = svgEditor.current?.hasUnsavedChanges();
      setDetail(old => old && (page.items.find(item => item.id === old.id) ?? (keepDraft ? old : null)));
      setRefreshVersion(old => old + 1);
    } finally { if (mounted.current && current === request.current) setLoading(false); }
  }
  const refreshExternal = useRef(() => {});
  refreshExternal.current = () => { if (!locked.current) void load().catch(cause => { if (!disconnected.current) setError(errorMessage(cause)); }); };
  useEffect(() => { if (!offline) refreshExternal.current(); else { request.current++; setLoading(false); } }, [offline]);
  useEffect(() => api.runtime.onNotesChanged?.(() => refreshExternal.current()), [api]);
  async function focusAdded(materialId: string) {
    const material = read(await api.materials.get({ materialId }));
    await load(latestView.current, null); setSelected([]);
    if (!mounted.current) return;
    const matches = read(await api.materials.search({ ...materialFilters(latestView.current), materialId, limit: 1 }));
    if (matches.items.length) { setDetail(material); setAddedId(undefined); }
    else { setAddedId(materialId); setNoticeTone('info'); setNotice(t('素材已添加')); }
  }
  useEffect(() => {
    if (initialMaterialId) void run(() => focusAdded(initialMaterialId));
  }, [initialMaterialId]);
  async function run(action: () => Promise<void>, reportError: (message: string) => void = setError): Promise<boolean> {
    if (locked.current || disconnected.current) return false; locked.current = true; lastAction.current = document.activeElement as HTMLElement | null;
    setBusy(true); onBusyChange?.(true); setError(''); setNotice(''); setNoticeTone('success'); setAddedId(undefined);
    try { await flush(); await action(); return true; } catch (cause) { if (mounted.current && !disconnected.current) reportError(errorMessage(cause)); return false; }
    finally { locked.current = false; if (mounted.current) { setBusy(false); onBusyChange?.(false); } }
  }
  function changeView(next: MaterialBrowserView, pageCursor?: MaterialSearchFilter['cursor'], reportError?: (message: string) => void) {
    return run(async () => { await load(next, pageCursor ?? null); setSelected([]); }, reportError).then(ok => { if (!ok) setQueryDraft(latestView.current.query); return ok; });
  }
  const applyQuery = useRef(changeView); applyQuery.current = changeView;
  useEffect(() => {
    if (queryDraft === view.query) return;
    const timer = setTimeout(() => applyQuery.current({ ...latestView.current, query: queryDraft }), 300);
    return () => clearTimeout(timer);
  }, [queryDraft, view.query]);
  function organize(ids: string[]) {
    void run(async () => setMemberships(await Promise.all(ids.map(async materialId => read(await api.materials.get({ materialId }))))));
  }
  function exitSelection() {
    setSelecting(false);
    setSelected([]);
    selectionButton.current?.focus();
  }
  const selectedUsed = rows.some(item => selected.includes(item.id) && item.used);
  const useIds = selected.length ? selected : detail ? [detail.id] : [];
  async function prepareMaterials(materialIds: string[]) {
    const materials = await Promise.all(materialIds.map(async materialId => read(await api.materials.get({ materialId })))); const assetIds: string[] = [];
    for (const material of materials) assetIds.push((await prepareMaterialImage(material, ranges[material.id] ?? 'full')).assetId);
    return read(await api.materials.prepareDraft({ orderedMaterialIds: materialIds, expectedEditSeqs: materials.map(item => item.editSeq), selectedAssetIds: assetIds, trackUsageOnly: true }));
  }
  async function useMaterials(target?: MaterialNoteTarget, materialIds = useIds) {
    await onUse(await prepareMaterials(materialIds), target);
  }
  function saveName() {
    if (busy || !renaming) return;
    const next = normalizeMaterialName(name);
    if (!next) { setNameInvalid(true); setError(userMessage('INVALID_MATERIAL_NAME')); nameInput.current?.focus(); return; }
    const target = renaming;
    void run(async () => {
      const updated = read(await api.materials.rename({ materialId: target.id, name: next, expectedName: target.name }));
      setRows(old => old.map(item => item.id === updated.id ? { ...item, name: updated.name } : item));
      setDetail(old => old?.id === updated.id ? { ...old, name: updated.name } : old);
      setRenaming(null); await load();
    });
  }
  function updateMaterial(updated: MaterialSnapshot) {
    setDetail(updated);
    setRows(old => old.map(item => item.id === updated.id ? updated : item));
  }
  const unavailable = busy || loading || offline;
  const dateLabel = noteDateLabel(view.dateRange);
  const compactActions = sidebarTarget !== undefined;
  const selectionToggle = <BatchSelectionButton ref={selectionButton} active={selecting} disabled={unavailable || !rows.length && !selecting}
    onToggle={() => selecting ? exitSelection() : setSelecting(true)} />;
  const directory = <>
    <div className="material-discovery-row"><label className="material-search"><Icon name="search"/><input aria-label={t('搜索素材')} placeholder={t('搜索素材')} value={queryDraft} maxLength={200} disabled={unavailable} onChange={event => setQueryDraft(event.target.value)} />{queryDraft && <button type="button" aria-label={t('清除素材搜索')} title={t('清除搜索')} disabled={unavailable} onClick={() => void changeView({ ...view, query: '' })}><Icon name="close"/></button>}</label>
      <MaterialFilters view={view} groups={groups} disabled={unavailable} onApply={(next, reportError) => changeView({ ...next, query: queryDraft }, undefined, reportError)}/>
      <MaterialCollectionControls groups={groups} busy={unavailable} perform={run} refresh={() => load()}/>
    </div>
    {(view.scope !== 'all' || dateLabel || view.usage !== 'all') && <div className="material-active-filters" role="status">
      {view.scope !== 'all' && <button disabled={unavailable} aria-label={t('清除素材集范围')} title={groups.find(group => group.id === view.scope)?.name ?? t('未加入素材集')} onClick={() => void changeView({ ...view, scope: 'all' })}><Icon name="folder"/><span>{groups.find(group => group.id === view.scope)?.name ?? t('未加入素材集')}</span><Icon name="close"/></button>}
      {view.usage !== 'all' && <button disabled={unavailable} aria-label={t('清除素材使用状态')} onClick={() => void changeView({ ...view, usage: 'all' })}><span>{view.usage === 'used' ? t('已使用') : t('未使用')}</span><Icon name="close"/></button>}
      {dateLabel && <button disabled={unavailable} aria-label={t('清除素材日期筛选')} onClick={() => void changeView({ ...view, dateRange: emptyNoteDates })}><Icon name="clock"/><span>{dateLabel}</span><Icon name="close"/></button>}
      {(dateLabel || view.usage !== 'all' || view.query) && <button className="material-clear-filters" disabled={unavailable} onClick={() => void changeView({ ...view, query: '', dateRange: emptyNoteDates, usage: 'all' })}>{t('清空筛选')}</button>}
    </div>}
    <div className="basket-controls">
      {api.runtime.importImageFile && <button type="button" className="basket-paste" aria-label={t('导入图片')} title={t('导入图片')} disabled={unavailable} onClick={() => void run(async () => {
        const result = await api.runtime.importImageFile!(materialCaptureContext(latestView.current));
        if (!result.ok && result.error.code === 'CANCELLED') return;
        await focusAdded(read(result).materialId);
      })}><Icon name="folder" />{compactActions ? t('导入') : t('导入图片')}</button>}
      <button type="button" className="basket-paste" aria-label={t('粘贴图片')} title={t('粘贴图片')} disabled={unavailable} onClick={() => void run(async () => {
        const result = await api.runtime.importClipboard(materialCaptureContext(latestView.current));
        if (!result.ok && result.error.code === 'CLIPBOARD_IMAGE_EMPTY') { setNoticeTone('info'); setNotice(userMessage(result.error.code)); return; }
        await focusAdded(read(result).materialId);
      })}><Icon name="clipboard" />{compactActions ? t('粘贴') : t('粘贴图片')}</button>
      <IconButton type="button" icon="refresh" label={t('刷新')} disabled={unavailable} onClick={() => void run(load)} />
      {selectionTarget === undefined && selectionToggle}
    </div>
    <div className="material-list" aria-label={t('素材列表')} onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented && selecting && !unavailable) { event.preventDefault(); exitSelection(); }
    }}>
      {selecting && rows.length > 0 && <label className="select-page"><input type="checkbox" checked={selected.length === rows.length}
        ref={node => { if (node) node.indeterminate = selected.length > 0 && selected.length < rows.length; }}
        disabled={unavailable} onChange={event => setSelected(event.target.checked ? rows.map(item => item.id) : [])} />{t('全选当前页（')}{rows.length}{t(' 项）')}</label>}
      {!rows.length && <p className="empty">{loading ? t('正在读取素材…') : t('没有符合条件的素材')}</p>}
      {rows.map((material, index) => <div className={`material-card ${detail?.id === material.id ? 'selected' : ''}${selected.includes(material.id) ? ' is-checked' : ''}`} key={material.id} data-material-id={material.id}>
        <div className="material-thumbnail"><SafeImage source={`../assets/${material.originalAssetId}.png`} link={material.mime === svgMime ? { assetId: material.originalAssetId, extension: 'svg', revision: `${refreshVersion}:${material.editSeq}` } : undefined} alt="" loading="lazy" /><button className="material-thumbnail-open" aria-label={t('预览素材 {{1}}', { 1: index + 1 })} aria-description={material.name} title={material.name} disabled={unavailable} onClick={() => void run(async () => setDetail(read(await api.materials.get({ materialId: material.id }))))} /></div>
        <div className="material-card-title">{selecting && <input aria-label={t('选择素材 {{1}}', { 1: index + 1 })} type="checkbox" checked={selected.includes(material.id)} disabled={unavailable} onChange={event => setSelected(old => event.target.checked ? [...old, material.id] : old.filter(id => id !== material.id))} />}
          <button className="quiet" title={material.name} aria-pressed={detail?.id === material.id} disabled={unavailable} onClick={() => void run(async () => setDetail(read(await api.materials.get({ materialId: material.id }))))}>{material.name}</button>
          <span className={`material-usage ${material.used ? 'used' : 'unused'}`}>{material.used ? t('已使用') : t('未使用')}</span></div>
        <p className="muted" title={new Date(material.createdAt).toLocaleString(getLanguage())}>{material.width} × {material.height}<span>{new Date(material.createdAt).toLocaleDateString(getLanguage(), { month: '2-digit', day: '2-digit' })}</span></p>
        <div className="material-card-actions">{selected.includes(material.id) && <span className="selection-order">{t('写入顺序 ')}{selected.indexOf(material.id) + 1}</span>}
          <IconButton icon="folder" label={t('设置素材集：{{1}}', { 1: material.name })} disabled={unavailable} onClick={() => organize([material.id])} />
          <IconButton icon="edit" label={t('重命名素材')} title={t('重命名「{{1}}」', { 1: material.name })} disabled={unavailable} onClick={() => { setError(''); setNameInvalid(false); setName(material.name); setRenaming(material); }} />
          <IconButton icon="trash" label={t('删除素材')} className="danger" disabled={busy || offline || material.used} title={material.used ? t('有笔记引用，移除全部引用后才能删除') : t('删除该图片素材')} onClick={() => { setError(''); setDeleting([material.id]); }} /></div>
      </div>)}
      <div className="basket-pages">{cursor && <button disabled={unavailable} onClick={() => changeView(view)}>{t('回到首页')}</button>}{nextCursor && <button disabled={unavailable} onClick={() => changeView(view, nextCursor)}>{t('下一页')}</button>}</div>
    </div>
  </>;
  return <section className="basket-overlay" aria-label={t('素材篮')}>
    <header className="toolbar basket-heading"><div className="basket-heading-title"><Icon name="basket" /><h1 title={detail?.name}>{sidebarTarget !== undefined ? detail?.name ?? t('素材详情') : t('素材篮')}</h1><details className="basket-guide" ref={guide} onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) event.currentTarget.open = false; }}><summary aria-label={t('素材使用说明')} title={t('素材使用说明')}><Icon name="help" /></summary><p>{t('已使用素材须移除所有笔记引用后才能删除')}</p></details></div></header>
    {offline && <p className="notice" role="status">{detail?.mime === svgMime ? t('工作区已断开，可复制当前 SVG 源码') : t('工作区已断开')}</p>}
    {!deleting && !choosingNote && !renaming && !memberships && <ErrorPopup message={error} onDismiss={() => setError('')} returnFocus={() => lastAction.current} />}
    {notice && <InlineNotice action={addedId ? { label: t('查看'), onClick: () => void run(async () => { const id = addedId; await load(emptyMaterialView, null); setSelected([]); setDetail(read(await api.materials.get({ materialId: id }))); setAddedId(undefined); }) } : undefined} key={notice} message={notice} tone={noticeTone} onDismiss={() => setNotice('')} />}
    {sidebarTarget && createPortal(directory, sidebarTarget)}
    {selectionTarget && createPortal(selectionToggle, selectionTarget)}
    <div className={`basket-content${sidebarTarget !== undefined ? ' has-sidebar' : ''}`}>{sidebarTarget === undefined && directory}<div className="material-detail">
      {detail?.mime === svgMime ? <SvgMaterialEditor key={detail.id} ref={svgEditor} material={detail} readOnly={unavailable} offline={offline} refreshVersion={refreshVersion} onSaved={updateMaterial} />
        : detail ? <MaterialEditor key={detail.id} ref={editor} material={detail} readOnly={unavailable} initialRange={ranges[detail.id] ?? 'full'} onRangeChange={range => setRanges(old => ({ ...old, [detail.id]: range }))} onSaved={updateMaterial} />
          : <div className="material-detail-empty"><Icon name="image" /><h2>{t('选择一张图片')}</h2><p>{t('查看、标注，或选中多张写入笔记')}</p></div>}
    </div></div>
    <footer className="basket-footer"><span>{selected.length ? t('已选择 {{1}} 项{{2}}', { 1: selected.length, 2: selectedUsed ? t(' · 已使用素材不能删除') : '' }) : detail ? t('使用当前图片') : t('选择素材，整理成一篇笔记')}</span>{useIds.length > 0 && <div className="actions"><IconButton icon="folder" label={t('设置素材集')} disabled={unavailable} onClick={() => organize(useIds)} />
      {selected.length > 0 && <><IconButton icon="close" label={t('取消选择')} disabled={unavailable} onClick={exitSelection} />
      <IconButton icon="trash" label={t('删除所选')} className="danger" disabled={busy || selectedUsed} title={selectedUsed ? t('请取消选择已使用素材后再删除') : t('删除选中的未使用素材')} onClick={() => { setError(''); setDeleting(selected); }} /></>}
      <ActionMenu label={t('写入笔记')} variant={onOrganize ? undefined : 'primary'} upwards disabled={unavailable} items={[
        { label: t('写入新笔记'), icon: 'plus', onClick: () => void run(() => useMaterials()) },
        { label: t('加入笔记'), icon: 'notes', onClick: () => { setError(''); setChoosingNote([...useIds]); } },
      ]} />{onOrganize && <button className="primary basket-ai-action" disabled={unavailable} onClick={() => void run(async () => {
        if (useIds.length > 10) throw new UserFacingError(t('一次最多整理 10 张图片，请减少选择'));
        await onOrganize(await prepareMaterials(useIds));
      })}><Icon name="sparkles" />{t('AI整理')}</button>}</div>}</footer>
    {memberships && <MaterialMembershipDialog materials={memberships} groups={groups} busy={busy} error={error} onClose={() => { setMemberships(null); setError(''); }} onApply={changes => void run(async () => {
      if (changes.length) read(await api.materialCollections.updateMemberships({ materialIds: memberships.map(item => item.id), changes }));
      await load(); setSelected([]); setMemberships(null);
    })} />}
    {choosingNote && <MaterialNotePicker current={currentNote} materialCount={choosingNote.length} busy={busy} error={error} onClearError={() => setError('')} onClose={() => { setChoosingNote(null); setError(''); }} onChoose={target => void run(() => useMaterials(target, choosingNote))} />}
    {renaming && <ConfirmDialog title={t('重命名素材')} confirmLabel={t('保存名称')} tone="primary" focusInput busy={busy} error={error} onCancel={() => { setRenaming(null); setError(''); }} onConfirm={saveName}>
      <label className="collection-name-field">{t('名称')}<input ref={nameInput} aria-label={t('素材名称')} aria-invalid={nameInvalid} value={name} maxLength={materialNameMaxLength} disabled={unavailable} onChange={event => { setName(event.target.value); setNameInvalid(false); setError(''); }} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); saveName(); } }} /></label>
    </ConfirmDialog>}
    {deleting && <ConfirmDialog title={t('删除 {{1}} 项图片素材？', { 1: deleting.length })} confirmLabel={t('确认删除')} busy={busy} error={error} onCancel={() => { setDeleting(null); setError(''); }} onConfirm={() => void run(async () => {
      await beforeRemove?.();
      const result = read(await api.materials.remove({ materialIds: deleting, expectedBasketRevision: revision, retainedAssetIds }));
      if (detail && deleting.includes(detail.id)) setDetail(null); setSelected([]); setDeleting(null);
      setNoticeTone('deletion');
      setNotice(result.pendingCount ? t('素材已移除，部分图片文件暂未清理，重启后会重试') : result.retainedCount ? t('素材已删除，当前打开文件仍用到的图片资源已保留') : t('已删除素材及未引用图片')); await load();
    })}><p>{t('删除后无法恢复，正在编辑的笔记所用图片会保留')}</p></ConfirmDialog>}
  </section>;
});
