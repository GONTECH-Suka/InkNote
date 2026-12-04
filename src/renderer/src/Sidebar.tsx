import { useEffect, useRef, useState } from 'react';
import type { NoteSummary } from '../../shared/contracts';
import type { SaveMode } from '../../shared/preferences';
import { Icon,IconButton } from './Icon';
import { NoteCollectionControls } from './NoteCollectionControls';
import type { NoteCatalogController } from './useNoteCatalog';
import { NoteDateFilter } from './NoteDateFilter';
import { CollectionMembershipDialog } from './CollectionMembershipDialog';
import type { NoteMenuAction } from '../../shared/bridge';

export function Sidebar({ notes, activeNoteId, unsavedNoteIds, externalNoteIds = [], query, onQuery, mode, busy, captureDisabled, basketOpen,
  onNew, onCapture, onNotes, onBasket, onOpen, onDelete, onSettings, onNoteMenu, onMore, loadingMore,catalog,basketTargetRef }: {
  basketTargetRef?(node: HTMLDivElement | null): void;
  catalog?:NoteCatalogController;
  notes: NoteSummary[]; activeNoteId?: string | null; unsavedNoteIds: string[]; externalNoteIds?: string[]; query: string; onQuery(query: string): void;
  mode: SaveMode; busy: boolean; captureDisabled: boolean; basketOpen: boolean;
  onNew(): void; onCapture(): void; onNotes(): void; onBasket(): void; onOpen(id: string): void; onDelete(id: string): void; onSettings(): void;
  onMore?: () => void; loadingMore?: boolean;
  onNoteMenu?(id: string): Promise<NoteMenuAction>;
}) {
  const [collapsed, setCollapsed] = useState(false), [panel, setPanel] = useState<'notes' | 'search'>('notes'); const search = useRef<HTMLInputElement>(null), focusSearch = useRef(false);
  const [organizing,setOrganizing]=useState(false),[selection,setSelection]=useState<string[]>([]),[membership,setMembership]=useState<NoteSummary[]|null>(null);
  async function openNoteMenu(note: NoteSummary) {
    if (busy) return;
    if (onNoteMenu && await onNoteMenu(note.id) !== 'collections') return;
    if (catalog) setMembership([note]);
  }
  const filtered=Boolean(query||catalog?.dateLabel),scoped=Boolean(catalog&&catalog.scope!=='all');
  const collectionQuery=panel==='search'?query.trim().toLocaleLowerCase():'';
  const matchingCollections=collectionQuery?catalog?.collections.filter(group=>group.name.toLocaleLowerCase().includes(collectionQuery))??[]:[];
  useEffect(()=>{setSelection([]);setOrganizing(false);},[catalog?.scope,query,catalog?.dateLabel]);
  useEffect(()=>{setSelection(old=>old.filter(id=>notes.some(note=>note.id===id)));},[notes]);
  useEffect(() => { if (!basketOpen && !collapsed && panel === 'search' && focusSearch.current) { search.current?.focus(); focusSearch.current = false; } }, [collapsed, panel, basketOpen]);
  useEffect(() => { if (basketOpen) setCollapsed(false); }, [basketOpen]);
  return <aside className={`sidebar workspace-sidebar${collapsed ? ' collapsed' : ''}`} aria-label="工作区侧栏">
    <nav className="activity-bar" aria-label="工作区导航">
      <button aria-label="笔记" aria-pressed={!basketOpen && !collapsed && panel === 'notes'} title="笔记" disabled={busy} onClick={() => { const close = !basketOpen && !collapsed && panel === 'notes'; onNotes();if(!catalog)onQuery(''); setPanel('notes'); setCollapsed(close); }}><Icon name="notes" /></button>
      <button aria-label="搜索笔记" aria-pressed={!basketOpen && !collapsed && panel === 'search'} title="搜索笔记" disabled={busy} onClick={() => { const close = !basketOpen && !collapsed && panel === 'search'; onNotes(); focusSearch.current = !close; if (!close && panel === 'search' && !collapsed) search.current?.focus(); setPanel('search'); setCollapsed(close); }}><Icon name="search" /></button>
      <button aria-label="截取屏幕区域" title="截取屏幕区域 · Ctrl+Alt+I" disabled={captureDisabled} onClick={onCapture}><Icon name="capture" /></button>
      <button aria-label="打开素材篮" aria-pressed={basketOpen} title="素材篮" disabled={busy} onClick={() => { if (basketOpen && collapsed) { setCollapsed(false); return; } if (!basketOpen) setCollapsed(false); onBasket(); }}><Icon name="basket" /></button>
      <div className="activity-bottom">{collapsed && <button aria-label="展开侧栏" title="展开侧栏" onClick={() => setCollapsed(false)}><Icon name="expand" /></button>}
        <button aria-label="设置" title="设置" disabled={busy} onClick={onSettings}><Icon name="settings" /><span className="sr-only">设置</span></button></div>
    </nav>
    <div className="sidebar-panel" hidden={collapsed}>
    <header className="sidebar-header"><strong className="sidebar-panel-title">{basketOpen ? '素材篮' : panel === 'search' ? '搜索' : '笔记'}</strong><div className="sidebar-panel-tools">
      {!basketOpen && <button className="sidebar-icon-button" aria-label="新建笔记" title="新建笔记" disabled={busy} onClick={onNew}><Icon name="plus" /><span className="sr-only">新建笔记</span></button>}
      <button className="sidebar-icon-button sidebar-toggle" aria-label="收起侧栏" title="收起侧栏" onClick={() => setCollapsed(true)}><Icon name="collapse" /></button>
    </div></header>
    {basketOpen ? <div className="sidebar-basket-content" ref={basketTargetRef} /> : <>{panel === 'search' && !collapsed && <div className="sidebar-search-row"><div className="sidebar-search"><Icon name="search" /><input ref={search} aria-label="搜索笔记" value={query} maxLength={200} placeholder="搜索笔记或笔记集…" onChange={event => onQuery(event.target.value)} />
      {query && <button className="sidebar-icon-button" aria-label="清空搜索" title="清空搜索" onClick={() => { onQuery(''); search.current?.focus(); }}><Icon name="close" /></button>}
    </div>{catalog&&<NoteDateFilter catalog={catalog} disabled={busy}/>}</div>}
    {catalog?<NoteCollectionControls catalog={catalog} busy={busy} onOrganize={()=>{setSelection([]);setOrganizing(true);}}/>:<div className="sidebar-section-title" hidden={collapsed}><h2>{query ? '搜索结果' : '笔记'}</h2><span className="sidebar-note-count">{notes.length}{onMore ? '+' : ''}</span></div>}
    {organizing&&<div className="note-organize-bar"><label className="note-select-all" title={notes.length>200?'一次最多整理 200 篇，请分批选择':'选择当前已加载的笔记'}><input type="checkbox" aria-label="选择当前列表全部笔记" checked={notes.length>0&&selection.length===notes.length} ref={node=>{if(node)node.indeterminate=selection.length>0&&selection.length<notes.length;}} disabled={busy||!notes.length||notes.length>200} onChange={event=>setSelection(event.target.checked?notes.map(note=>note.id):[])}/>全选</label><span>已选 {selection.length} 篇</span><button disabled={busy||!selection.length} onClick={()=>setMembership(notes.filter(n=>selection.includes(n.id)))}>设置笔记集</button><button disabled={busy} onClick={()=>{setOrganizing(false);setSelection([]);}}>取消整理</button></div>}
    <div className="sidebar-scroll sidebar-note-list" hidden={collapsed} aria-label="笔记列表">
      {matchingCollections.length>0&&<section className="note-collection-results" aria-label="匹配的笔记集"><h3>笔记集<span>{matchingCollections.length}</span></h3><ul key={collectionQuery}>{matchingCollections.map(group=><li key={group.id}><button aria-label={`查看笔记集：${group.name}`} title={group.name} disabled={busy} onClick={()=>{catalog!.setScope(group.id);onQuery('');search.current?.focus();}}><Icon name="folder"/><span>{group.name}</span><small aria-label={`${group.noteCount} 篇笔记`}>{group.noteCount} 篇</small></button></li>)}</ul></section>}
      {matchingCollections.length>0&&notes.length>0&&<h3 className="note-search-results-heading">笔记</h3>}
      {!notes.length && !matchingCollections.length && <div className="sidebar-empty"><Icon name={filtered ? 'search' : 'notes'} /><p>{filtered ? '没有找到匹配的笔记' : scoped?'当前范围暂无笔记':'还没有已保存的笔记'}</p><span>{filtered ? '试试其他关键词或日期范围。' : scoped?'切换查看范围，或新建笔记。':'新建笔记，或截图后写入笔记。'}</span></div>}
      {notes.map(note => <div className={`sidebar-note-row${organizing?' is-organizing':''}`} key={note.id} onContextMenu={onNoteMenu || catalog ? event => { event.preventDefault(); void openNoteMenu(note); } : undefined}>
        {organizing&&<label className="note-select-hit"><input aria-label={`选择笔记：${note.title}`} type="checkbox" disabled={busy||!selection.includes(note.id)&&selection.length>=200} checked={selection.includes(note.id)} onChange={event=>setSelection(old=>event.target.checked?[...old,note.id]:old.filter(id=>id!==note.id))}/></label>}
        <button className={`list-item sidebar-note ${activeNoteId === note.id && !basketOpen ? 'selected' : ''}`} disabled={busy} onClick={() => onOpen(note.id)} title={note.title}>
        <span className="sidebar-note-icon"><Icon name="notes" /></span><span className="sidebar-note-copy"><strong>{note.title}</strong><small>{new Date(note.updatedAt).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })}{note.availability === 'missing' && <span className="missing-note-label"> · 文件缺失</span>}</small></span>
        {externalNoteIds.includes(note.id) && <span className="sidebar-note-external" aria-label="外部修改待处理" title="外部修改待处理">!</span>}
        {unsavedNoteIds.includes(note.id) && <span className="sidebar-note-dirty" aria-label="未保存" title="未保存">●</span>}
      </button>{catalog&&!organizing&&<IconButton className="note-collection-action" icon="folder" label={`设置笔记集：${note.title}`} title="设置笔记集" disabled={busy} onClick={()=>setMembership([note])}/>}<button className="sidebar-note-delete" aria-label={`删除笔记：${note.title}`} title="删除笔记" disabled={busy} onClick={() => onDelete(note.id)}><Icon name="trash" /></button></div>)}
      {onMore && <button className="quiet sidebar-load-more" disabled={busy || loadingMore} onClick={onMore}>{loadingMore ? '正在加载…' : '加载更多笔记'}</button>}
    </div></>}
    <footer className="sidebar-footer"><button className={`sidebar-save-mode ${mode}`} aria-label={`保存方式：${mode === 'auto' ? '自动保存' : '手动保存'}`} title={mode === 'auto' ? '自动保存已开启，点击更改' : '手动保存 · Ctrl+S，点击更改'} disabled={busy} onClick={onSettings}><span className="save-mode-dot" /><span>{mode === 'auto' ? '自动保存' : '手动保存'}</span></button>
    </footer>
    </div>
    {membership&&catalog&&<CollectionMembershipDialog notes={membership} collections={catalog.collections} onClose={()=>setMembership(null)} onSaved={async()=>{await catalog.refresh();setSelection([]);setOrganizing(false);}}/>}
  </aside>;
}
