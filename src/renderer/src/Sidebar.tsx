import { getLanguage, t } from '../../shared/i18n';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { NoteSummary } from '../../shared/contracts';
import type { SaveMode } from '../../shared/preferences';
import { Icon,IconButton } from './Icon';
import { NoteCollectionControls } from './NoteCollectionControls';
import type { NoteCatalogController } from './useNoteCatalog';
import { NoteDateFilter } from './NoteDateFilter';
import { CollectionMembershipDialog } from './CollectionMembershipDialog';
import type { NoteMenuAction } from '../../shared/bridge';
import { BatchSelectionButton } from './BatchSelectionButton';

const MAX_SELECTED_NOTES = 200;

export function Sidebar({ notes, activeNoteId, unsavedNoteIds, externalNoteIds = [], query, onQuery, mode, busy, captureDisabled, basketOpen,
  onNew, onCapture, onNotes, onBasket, onOpen, onDelete, onDeleteSelected, onSettings, onNoteMenu, onMore, loadingMore, catalog, basketTargetRef, basketSelectionTargetRef, selectionTarget }: {
  basketTargetRef?(node: HTMLDivElement | null): void;
  basketSelectionTargetRef?(node: HTMLDivElement | null): void;
  selectionTarget?: HTMLDivElement | null;
  catalog?:NoteCatalogController;
  notes: NoteSummary[]; activeNoteId?: string | null; unsavedNoteIds: string[]; externalNoteIds?: string[]; query: string; onQuery(query: string): void;
  mode: SaveMode; busy: boolean; captureDisabled: boolean; basketOpen: boolean;
  onNew(): void; onCapture(): void; onNotes(): void; onBasket(): void; onOpen(id: string): void; onDelete(id: string): void; onSettings(): void;
  onDeleteSelected(ids: string[], onFinished: (removed: string[]) => void): void;
  onMore?: () => void; loadingMore?: boolean;
  onNoteMenu?(id: string): Promise<NoteMenuAction>;
}) {
  const [collapsed, setCollapsed] = useState(false), [panel, setPanel] = useState<'notes' | 'search'>('notes'); const search = useRef<HTMLInputElement>(null), focusSearch = useRef(false);
  const [selection, setSelection] = useState<string[]>([]), [membership, setMembership] = useState<NoteSummary[] | null>(null);
  const [selecting, setSelecting] = useState(false);
  const selectionButton = useRef<HTMLButtonElement>(null);
  const selectionSet = new Set(selection);
  const selectedNotes = notes.filter(note => selectionSet.has(note.id));
  const selectedCount = selectedNotes.length;
  function exitSelection() {
    setSelecting(false);
    setSelection([]);
    selectionButton.current?.focus();
  }
  function toggleNote(id: string) {
    setSelection(old => old.includes(id) ? old.filter(noteId => noteId !== id) : old.length < MAX_SELECTED_NOTES ? [...old, id] : old);
  }
  function deleteSelection() {
    const ids = selectedNotes.map(note => note.id);
    onDeleteSelected(ids, removed => {
      setSelection(old => old.filter(id => !removed.includes(id)));
    });
  }
  async function openNoteMenu(note: NoteSummary) {
    if (busy) return;
    if (onNoteMenu && await onNoteMenu(note.id) !== 'collections') return;
    if (catalog) setMembership([note]);
  }
  const filtered=Boolean(query||catalog?.dateLabel),scoped=Boolean(catalog&&catalog.scope!=='all');
  const collectionQuery=panel==='search'?query.trim().toLocaleLowerCase():'';
  const matchingCollections=collectionQuery?catalog?.collections.filter(group=>group.name.toLocaleLowerCase().includes(collectionQuery))??[]:[];
  useEffect(() => { setSelection([]); }, [catalog?.scope, query, catalog?.dateLabel, basketOpen]);
  useEffect(()=>{setSelection(old=>old.filter(id=>notes.some(note=>note.id===id)));},[notes]);
  useEffect(() => { if (!basketOpen && !collapsed && panel === 'search' && focusSearch.current) { search.current?.focus(); focusSearch.current = false; } }, [collapsed, panel, basketOpen]);
  useEffect(() => { if (basketOpen) { setCollapsed(false); setSelecting(false); } }, [basketOpen]);
  return <aside className={`sidebar workspace-sidebar${collapsed ? ' collapsed' : ''}`} aria-label={t('工作区侧栏')}>
    <nav className="activity-bar" aria-label={t('工作区导航')}>
      <button aria-label={t('笔记')} aria-pressed={!basketOpen && !collapsed && panel === 'notes'} title={t('笔记')} disabled={busy} onClick={() => { const close = !basketOpen && !collapsed && panel === 'notes'; onNotes();if(!catalog)onQuery(''); setPanel('notes'); setCollapsed(close); }}><Icon name="notes" /></button>
      <button aria-label={t('搜索笔记')} aria-pressed={!basketOpen && !collapsed && panel === 'search'} title={t('搜索笔记')} disabled={busy} onClick={() => { const close = !basketOpen && !collapsed && panel === 'search'; onNotes(); focusSearch.current = !close; if (!close && panel === 'search' && !collapsed) search.current?.focus(); setPanel('search'); setCollapsed(close); }}><Icon name="search" /></button>
      <button aria-label={t('截取屏幕区域')} title={t('截取屏幕区域 · Ctrl+Alt+I')} disabled={captureDisabled} onClick={onCapture}><Icon name="capture" /></button>
      <button aria-label={t('打开素材篮')} aria-pressed={basketOpen} title={t('素材篮')} disabled={busy} onClick={() => { if (basketOpen && collapsed) { setCollapsed(false); return; } if (!basketOpen) setCollapsed(false); onBasket(); }}><Icon name="basket" /></button>
      <div className="activity-bottom">{collapsed && <button aria-label={t('展开侧栏')} title={t('展开侧栏')} onClick={() => setCollapsed(false)}><Icon name="expand" /></button>}
        <button aria-label={t('设置')} title={t('设置')} disabled={busy} onClick={onSettings}><Icon name="settings" /><span className="sr-only">{t('设置')}</span></button></div>
    </nav>
    <div className="sidebar-panel" hidden={collapsed} onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented && selecting && !basketOpen && !busy) { event.preventDefault(); exitSelection(); }
    }}>
    <header className="sidebar-header"><strong className="sidebar-panel-title">{basketOpen ? t('素材篮') : panel === 'search' ? t('搜索') : t('笔记')}</strong><div className="sidebar-panel-tools">
      {!basketOpen && <button className="sidebar-icon-button" aria-label={t('新建笔记')} title={t('新建笔记')} disabled={busy} onClick={onNew}><Icon name="plus" /><span className="sr-only">{t('新建笔记')}</span></button>}
      {basketOpen ? <div className="sidebar-selection-slot" ref={basketSelectionTargetRef} /> : <BatchSelectionButton ref={selectionButton} active={selecting}
        disabled={busy || !notes.length && !selecting} onToggle={() => selecting ? exitSelection() : setSelecting(true)} />}
      <button className="sidebar-icon-button sidebar-toggle" aria-label={t('收起侧栏')} title={t('收起侧栏')} onClick={() => setCollapsed(true)}><Icon name="collapse" /></button>
    </div></header>
    {basketOpen ? <div className="sidebar-basket-content" ref={basketTargetRef} /> : <>{panel === 'search' && !collapsed && <div className="sidebar-search-row"><div className="sidebar-search"><Icon name="search" /><input ref={search} aria-label={t('搜索笔记')} value={query} maxLength={200} placeholder={t('搜索笔记或笔记集…')} onChange={event => onQuery(event.target.value)} />
      {query && <button className="sidebar-icon-button" aria-label={t('清空搜索')} title={t('清空搜索')} onClick={() => { onQuery(''); search.current?.focus(); }}><Icon name="close" /></button>}
    </div>{catalog&&<NoteDateFilter catalog={catalog} disabled={busy}/>}</div>}
    {catalog ? <NoteCollectionControls catalog={catalog} busy={busy} /> : <div className="sidebar-section-title" hidden={collapsed}><h2>{query ? t('搜索结果') : t('笔记')}</h2><span className="sidebar-note-count">{notes.length}{onMore ? '+' : ''}</span></div>}
    <div className={`sidebar-scroll sidebar-note-list${selecting ? ' is-selecting' : ''}`} hidden={collapsed} aria-label={t('笔记列表')}>
      {matchingCollections.length>0&&<section className="note-collection-results" aria-label={t('匹配的笔记集')}><h3>{t('笔记集')}<span>{matchingCollections.length}</span></h3><ul key={collectionQuery}>{matchingCollections.map(group=><li key={group.id}><button aria-label={t('查看笔记集：{{1}}', { 1: group.name })} title={group.name} disabled={busy} onClick={()=>{catalog!.setScope(group.id);onQuery('');search.current?.focus();}}><Icon name="folder"/><span>{group.name}</span><small aria-label={t('{{1}} 篇笔记', { 1: group.noteCount })}>{group.noteCount}{t(' 篇')}</small></button></li>)}</ul></section>}
      {matchingCollections.length>0&&notes.length>0&&<h3 className="note-search-results-heading">{t('笔记')}</h3>}
      {!notes.length && !matchingCollections.length && <div className="sidebar-empty"><Icon name={filtered ? 'search' : 'notes'} /><p>{filtered ? t('没有找到匹配的笔记') : scoped?t('当前范围暂无笔记'):t('还没有已保存的笔记')}</p><span>{filtered ? t('试试其他关键词或日期范围') : scoped?t('切换查看范围，或新建笔记'):t('新建笔记，或截图后写入笔记')}</span></div>}
      {selecting && notes.length > 0 && <label className="select-page" title={notes.length > MAX_SELECTED_NOTES ? t('一次最多整理 200 篇，请分批选择') : t('选择当前已加载的笔记')}>
        <input type="checkbox" aria-label={t('选择当前列表全部笔记')} checked={selectedCount === notes.length}
          ref={node => { if (node) node.indeterminate = selectedCount > 0 && selectedCount < notes.length; }}
          disabled={busy || notes.length > MAX_SELECTED_NOTES} onChange={event => setSelection(event.target.checked ? notes.map(note => note.id) : [])} />
        {t('全选当前列表（{{1}} 篇）', { 1: notes.length })}
      </label>}
      {notes.map(note => <div className={`sidebar-note-row${selectionSet.has(note.id) ? ' is-checked' : ''}`} key={note.id} onContextMenu={onNoteMenu || catalog ? event => { event.preventDefault(); void openNoteMenu(note); } : undefined}>
        {selecting && <label className="note-select-hit"><input aria-label={t('选择笔记：{{1}}', { 1: note.title })} type="checkbox" disabled={busy || !selectionSet.has(note.id) && selectedCount >= MAX_SELECTED_NOTES} checked={selectionSet.has(note.id)} onChange={() => toggleNote(note.id)} /></label>}
        <button className={`list-item sidebar-note${activeNoteId === note.id ? ' selected' : ''}`} disabled={busy} onClick={() => onOpen(note.id)} title={note.title}>
        <span className="sidebar-note-icon"><Icon name="notes" /></span><span className="sidebar-note-copy"><strong>{note.title}</strong><small>{new Date(note.updatedAt).toLocaleDateString(getLanguage(), { month: '2-digit', day: '2-digit' })}{note.availability === 'missing' && <span className="missing-note-label">{t(' · 文件缺失')}</span>}</small></span>
        {externalNoteIds.includes(note.id) && <span className="sidebar-note-external" aria-label={t('外部修改待处理')} title={t('外部修改待处理')}>!</span>}
        {unsavedNoteIds.includes(note.id) && <span className="sidebar-note-dirty" aria-label={t('未保存')} title={t('未保存')}>●</span>}
      </button>{catalog&&<IconButton className="note-collection-action" icon="folder" label={t('设置笔记集：{{1}}', { 1: note.title })} title={t('设置笔记集')} disabled={busy} onClick={()=>setMembership([note])}/>}
        <IconButton className="sidebar-note-delete" icon="trash" label={t('删除笔记：{{1}}', { 1: note.title })} title={t('删除笔记')} disabled={busy} onClick={() => onDelete(note.id)} /></div>)}
      {onMore && <button className="quiet sidebar-load-more" disabled={busy || loadingMore} onClick={onMore}>{loadingMore ? t('正在加载…') : t('加载更多笔记')}</button>}
    </div>
    </>}
    <footer className="sidebar-footer"><button className={`sidebar-save-mode ${mode}`} aria-label={t('保存方式：{{1}}', { 1: mode === 'auto' ? t('自动保存') : t('手动保存') })} title={mode === 'auto' ? t('自动保存已开启，点击更改') : t('手动保存 · Ctrl+S，点击更改')} disabled={busy} onClick={onSettings}><span className="save-mode-dot" /><span>{mode === 'auto' ? t('自动保存') : t('手动保存')}</span></button>
    </footer>
    </div>
    {!basketOpen && selecting && selectedCount > 0 && selectionTarget && createPortal(
      <section className="basket-footer" aria-label={t('笔记批量操作')}>
        <span role="status">{t('已选择 {{1}} 篇笔记', { 1: selectedCount })}</span>
        <div className="actions">
          {catalog && <IconButton icon="folder" label={t('设置笔记集')} disabled={busy} onClick={() => setMembership(selectedNotes)} />}
          <IconButton icon="close" label={t('取消选择')} disabled={busy} onClick={exitSelection} />
          <IconButton icon="trash" label={t('删除所选')} className="danger" disabled={busy} onClick={deleteSelection} />
        </div>
      </section>, selectionTarget)}
    {membership&&catalog&&<CollectionMembershipDialog notes={membership} collections={catalog.collections} onClose={()=>setMembership(null)} onSaved={async()=>{await catalog.refresh();setSelection([]);}}/>}
  </aside>;
}
