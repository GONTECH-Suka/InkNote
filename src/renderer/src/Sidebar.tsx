import { useEffect, useRef, useState } from 'react';
import type { NoteSummary } from '../../shared/contracts';
import type { SaveMode } from '../../shared/preferences';
import { Icon } from './Icon';

export function Sidebar({ notes, activeNoteId, unsavedNoteIds, query, onQuery, mode, busy, clipboardDisabled, captureDisabled, basketOpen,
  onNew, onCapture, onClipboard, onNotes, onBasket, onOpen, onSettings, onMore, loadingMore }: {
  notes: NoteSummary[]; activeNoteId?: string | null; unsavedNoteIds: string[]; query: string; onQuery(query: string): void;
  mode: SaveMode; busy: boolean; clipboardDisabled: boolean; captureDisabled: boolean; basketOpen: boolean;
  onNew(): void; onCapture(): void; onClipboard(): void; onNotes(): void; onBasket(): void; onOpen(id: string): void; onSettings(): void;
  onMore?: () => void; loadingMore?: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false); const search = useRef<HTMLInputElement>(null), focusSearch = useRef(false);
  useEffect(() => { if (!collapsed && focusSearch.current) { search.current?.focus(); focusSearch.current = false; } }, [collapsed]);
  return <aside className={`sidebar workspace-sidebar${collapsed ? ' collapsed' : ''}`} aria-label="工作区侧栏">
    <header className="sidebar-header"><div className="sidebar-brand"><span className="sidebar-brand-mark">I</span><div className="sidebar-brand-copy"><strong>InkNote</strong><span>本地工作区</span></div></div>
      <button className="sidebar-icon-button sidebar-toggle" aria-label={collapsed ? '展开侧栏' : '收起侧栏'} title={collapsed ? '展开侧栏' : '收起侧栏'} onClick={() => setCollapsed(!collapsed)}><Icon name={collapsed ? 'expand' : 'collapse'} /></button>
    </header>
    <div className="sidebar-create-row" role="group" aria-label="快速记录">
      <button className="sidebar-new" aria-label="新建笔记" title="新建笔记" disabled={busy} onClick={onNew}><Icon name="plus" /><span className="sidebar-action-label">新建笔记</span></button>
      <button className="sidebar-capture" aria-label="截取屏幕区域" title="截取屏幕区域 · Ctrl+Alt+I" disabled={captureDisabled} onClick={onCapture}><Icon name="capture" /><span className="sidebar-action-label">截图</span></button>
      <button className="sidebar-icon-button sidebar-paste" aria-label="从剪贴板加入图片" title="从剪贴板加入图片" disabled={clipboardDisabled} onClick={onClipboard}><Icon name="clipboard" /></button>
    </div>
    <div className="sidebar-search" hidden={collapsed}><Icon name="search" /><input ref={search} aria-label="搜索笔记" value={query} maxLength={200} placeholder="搜索笔记…" onChange={event => onQuery(event.target.value)} />
      {query && <button className="sidebar-icon-button" aria-label="清空搜索" title="清空搜索" onClick={() => { onQuery(''); search.current?.focus(); }}><Icon name="close" /></button>}
    </div>
    {collapsed && <button className="sidebar-icon-button sidebar-search-trigger" aria-label="搜索笔记" title="搜索笔记" onClick={() => { focusSearch.current = true; setCollapsed(false); }}><Icon name="search" /></button>}
    <nav className="sidebar-navigation" aria-label="工作区导航"><button aria-label="笔记" aria-pressed={!basketOpen} title="笔记" disabled={busy} onClick={() => { onNotes(); if (collapsed) setCollapsed(false); }}><Icon name="notes" /><span className="sidebar-action-label">笔记</span></button>
      <button aria-label="打开素材篮" aria-pressed={basketOpen} title="打开素材篮" disabled={busy} onClick={onBasket}><Icon name="basket" /><span className="sidebar-action-label">素材篮</span></button>
    </nav>
    <div className="sidebar-section-title" hidden={collapsed}><h2>{query ? '搜索结果' : '笔记'}</h2><span className="sidebar-note-count">{notes.length}{onMore ? '+' : ''}</span></div>
    <div className="sidebar-scroll sidebar-note-list" hidden={collapsed} aria-label="笔记列表">
      {!notes.length && <div className="sidebar-empty"><Icon name={query ? 'search' : 'notes'} /><p>{query ? '没有找到匹配的笔记' : '还没有已保存的笔记'}</p><span>{query ? '试试其他标题或正文关键词。' : '新建笔记，或截图后写入笔记。'}</span></div>}
      {notes.map(note => <button key={note.id} className={`list-item sidebar-note ${activeNoteId === note.id && !basketOpen ? 'selected' : ''}`} disabled={busy} onClick={() => onOpen(note.id)} title={note.title}>
        <span className="sidebar-note-icon"><Icon name="notes" /></span><span className="sidebar-note-copy"><strong>{note.title}</strong><small>{new Date(note.updatedAt).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })}</small></span>
        {unsavedNoteIds.includes(note.id) && <span className="sidebar-note-dirty" aria-label="未保存" title="未保存">●</span>}
      </button>)}
      {onMore && <button className="quiet sidebar-load-more" disabled={busy || loadingMore} onClick={onMore}>{loadingMore ? '正在加载…' : '加载更多笔记'}</button>}
    </div>
    <footer className="sidebar-footer"><button className="sidebar-settings" aria-label="设置" title="设置" disabled={busy} onClick={onSettings}><Icon name="settings" /><span className="sidebar-action-label">设置</span></button>
      <button className={`sidebar-save-mode ${mode}`} aria-label={`保存方式：${mode === 'auto' ? '自动保存' : '手动保存'}`} title={mode === 'auto' ? '自动保存已开启，点击更改' : '手动保存 · Ctrl+S，点击更改'} disabled={busy} onClick={onSettings}><span className="save-mode-dot" /><span>{mode === 'auto' ? '自动保存' : '手动保存'}</span></button>
    </footer>
  </aside>;
}
