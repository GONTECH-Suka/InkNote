import { useEffect, useRef, useState } from 'react';
import type { NoteSummary } from '../../shared/contracts';
import type { SaveMode } from '../../shared/preferences';
import { Icon } from './Icon';

export function Sidebar({ notes, activeNoteId, unsavedNoteIds, query, onQuery, mode, busy, captureDisabled, basketOpen,
  onNew, onCapture, onNotes, onBasket, onOpen, onDelete, onSettings, onMore, loadingMore }: {
  notes: NoteSummary[]; activeNoteId?: string | null; unsavedNoteIds: string[]; query: string; onQuery(query: string): void;
  mode: SaveMode; busy: boolean; captureDisabled: boolean; basketOpen: boolean;
  onNew(): void; onCapture(): void; onNotes(): void; onBasket(): void; onOpen(id: string): void; onDelete(id: string): void; onSettings(): void;
  onMore?: () => void; loadingMore?: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false), [panel, setPanel] = useState<'notes' | 'search'>('notes'); const search = useRef<HTMLInputElement>(null), focusSearch = useRef(false);
  useEffect(() => { if (!collapsed && panel === 'search' && focusSearch.current) { search.current?.focus(); focusSearch.current = false; } }, [collapsed, panel]);
  return <aside className={`sidebar workspace-sidebar${collapsed ? ' collapsed' : ''}`} aria-label="工作区侧栏">
    <nav className="activity-bar" aria-label="工作区导航">
      <button aria-label="笔记" aria-pressed={!basketOpen && !collapsed && panel === 'notes'} title="笔记" disabled={busy} onClick={() => { const close = !basketOpen && !collapsed && panel === 'notes'; onNotes(); onQuery(''); setPanel('notes'); setCollapsed(close); }}><Icon name="notes" /></button>
      <button aria-label="搜索笔记" aria-pressed={!basketOpen && !collapsed && panel === 'search'} title="搜索笔记" disabled={busy} onClick={() => { const close = !basketOpen && !collapsed && panel === 'search'; onNotes(); focusSearch.current = !close; if (!close && panel === 'search' && !collapsed) search.current?.focus(); setPanel('search'); setCollapsed(close); }}><Icon name="search" /></button>
      <button aria-label="截取屏幕区域" title="截取屏幕区域 · Ctrl+Alt+I" disabled={captureDisabled} onClick={onCapture}><Icon name="capture" /></button>
      <button aria-label="打开素材篮" aria-pressed={basketOpen} title="素材篮" disabled={busy} onClick={onBasket}><Icon name="basket" /></button>
      <div className="activity-bottom">{collapsed && <button aria-label="展开侧栏" title="展开侧栏" onClick={() => setCollapsed(false)}><Icon name="expand" /></button>}
        <button aria-label="设置" title="设置" disabled={busy} onClick={onSettings}><Icon name="settings" /><span className="sr-only">设置</span></button></div>
    </nav>
    <div className="sidebar-panel" hidden={collapsed}>
    <header className="sidebar-header"><strong className="sidebar-panel-title">{panel === 'search' ? '搜索' : '笔记'}</strong><div className="sidebar-panel-tools">
      <button className="sidebar-icon-button" aria-label="新建笔记" title="新建笔记" disabled={busy} onClick={onNew}><Icon name="plus" /><span className="sr-only">新建笔记</span></button>
      <button className="sidebar-icon-button sidebar-toggle" aria-label="收起侧栏" title="收起侧栏" onClick={() => setCollapsed(true)}><Icon name="collapse" /></button>
    </div></header>
    {panel === 'search' && !collapsed && <div className="sidebar-search"><Icon name="search" /><input ref={search} aria-label="搜索笔记" value={query} maxLength={200} placeholder="搜索笔记…" onChange={event => onQuery(event.target.value)} />
      {query && <button className="sidebar-icon-button" aria-label="清空搜索" title="清空搜索" onClick={() => { onQuery(''); search.current?.focus(); }}><Icon name="close" /></button>}
    </div>}
    <div className="sidebar-section-title" hidden={collapsed}><h2>{query ? '搜索结果' : '笔记'}</h2><span className="sidebar-note-count">{notes.length}{onMore ? '+' : ''}</span></div>
    <div className="sidebar-scroll sidebar-note-list" hidden={collapsed} aria-label="笔记列表">
      {!notes.length && <div className="sidebar-empty"><Icon name={query ? 'search' : 'notes'} /><p>{query ? '没有找到匹配的笔记' : '还没有已保存的笔记'}</p><span>{query ? '试试其他标题或正文关键词。' : '新建笔记，或截图后写入笔记。'}</span></div>}
      {notes.map(note => <div className="sidebar-note-row" key={note.id}><button className={`list-item sidebar-note ${activeNoteId === note.id && !basketOpen ? 'selected' : ''}`} disabled={busy} onClick={() => onOpen(note.id)} title={note.title}>
        <span className="sidebar-note-icon"><Icon name="notes" /></span><span className="sidebar-note-copy"><strong>{note.title}</strong><small>{new Date(note.updatedAt).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })}</small></span>
        {unsavedNoteIds.includes(note.id) && <span className="sidebar-note-dirty" aria-label="未保存" title="未保存">●</span>}
      </button><button className="sidebar-note-delete" aria-label={`删除笔记：${note.title}`} title="删除笔记" disabled={busy} onClick={() => onDelete(note.id)}><Icon name="trash" /></button></div>)}
      {onMore && <button className="quiet sidebar-load-more" disabled={busy || loadingMore} onClick={onMore}>{loadingMore ? '正在加载…' : '加载更多笔记'}</button>}
    </div>
    <footer className="sidebar-footer"><button className={`sidebar-save-mode ${mode}`} aria-label={`保存方式：${mode === 'auto' ? '自动保存' : '手动保存'}`} title={mode === 'auto' ? '自动保存已开启，点击更改' : '手动保存 · Ctrl+S，点击更改'} disabled={busy} onClick={onSettings}><span className="save-mode-dot" /><span>{mode === 'auto' ? '自动保存' : '手动保存'}</span></button>
    </footer>
    </div>
  </aside>;
}
