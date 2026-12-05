import { getLanguage, t } from '../../shared/i18n';
import { errorMessage } from './user-feedback';
import { useEffect, useRef, useState } from 'react';
import type { NoteSummary, PageCursor } from '../../shared/contracts';
import { catalogValue } from './useNoteCatalog';
import { Icon, IconButton } from './Icon';
import { ConfirmDialog } from './ConfirmDialog';
import { ErrorPopup } from './ErrorPopup';
import './material-note-picker.css';

export type MaterialNoteTarget = { draftId: string } | { noteId: string };
export interface CurrentMaterialNote { draftId: string; noteId: string | null; title: string }

export function MaterialNotePicker({ current, busy, error, onChoose, onClose, onClearError, materialCount, generated }: {
  current?: CurrentMaterialNote; busy: boolean; error: string;
  onChoose(target: MaterialNoteTarget): void; onClose(): void; onClearError(): void; materialCount?: number; generated?: true;
}) {
  const dialog = useRef<HTMLDialogElement>(null), search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(''), [rows, setRows] = useState<NoteSummary[]>([]);
  const [cursor, setCursor] = useState<PageCursor>(), [loading, setLoading] = useState(true), [loadError, setLoadError] = useState('');
  const request = useRef(0);
  const [confirmation, setConfirmation] = useState<{ target: MaterialNoteTarget; title: string } | null>(null);
  const targetButton = useRef<HTMLButtonElement | null>(null), restoringTarget = useRef(false);
  useEffect(() => {
    if (!confirmation && restoringTarget.current) {
      restoringTarget.current = false;
      if (targetButton.current?.isConnected) targetButton.current.focus(); else search.current?.focus();
    }
  }, [confirmation]);
  function selectTarget(target: MaterialNoteTarget, title: string, button: HTMLButtonElement) {
    onClearError(); targetButton.current = button; setConfirmation({ target, title });
  }
  function cancelConfirmation() { onClearError(); restoringTarget.current = true; setConfirmation(null); }
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null, node = dialog.current!;
    if (typeof node.showModal === 'function') node.showModal(); else node.setAttribute('open', '');
    search.current?.focus();
    return () => { if (opener?.isConnected) opener.focus(); };
  }, []);
  async function load(next?: PageCursor) {
    const number = ++request.current; setLoading(true); setLoadError('');
    try {
      const page = catalogValue(await window.inknote.notes.search({ query, limit: 30, ...(next ? { cursor: next } : {}) }));
      if (number !== request.current) return;
      setRows(old => next ? [...old, ...page.items.filter(item => !old.some(row => row.id === item.id))] : page.items); setCursor(page.nextCursor);
    } catch (cause) { if (number === request.current) setLoadError(errorMessage(cause, t('笔记操作未能完成，请稍后重试'))); }
    finally { if (number === request.current) setLoading(false); }
  }
  useEffect(() => {
    setRows([]); setCursor(undefined); void load();
    return () => { request.current++; };
  }, [query]);
  return <><dialog ref={dialog} className="material-note-picker" aria-label={t('加入笔记')} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header><div><h2>{t('加入笔记')}</h2><p>{generated ? t('将采用的内容追加到文末') : t('添加到文末，之后可调整图片位置')}</p></div><IconButton icon="close" label={t('关闭笔记选择')} disabled={busy} onClick={onClose} /></header>
    <label className="material-target-search"><Icon name="search" /><input ref={search} aria-label={t('查找目标笔记')} placeholder={t('搜索笔记标题')} maxLength={200} value={query} disabled={busy} onChange={event => setQuery(event.target.value)} /></label>
    {current && !query && <button className="material-target-current" disabled={busy} aria-label={t('当前笔记：{{1}}', { 1: current.title })} onClick={event => selectTarget({ draftId: current.draftId }, current.title, event.currentTarget)}><Icon name="notes" /><span><small>{t('当前笔记')}</small><strong>{current.title}</strong></span><Icon name="plus" /></button>}
    <div className="material-target-list" aria-label={t('目标笔记列表')} aria-busy={loading || busy}>
      {rows.filter(row => query || row.id !== current?.noteId).map(row => <button key={row.id} aria-label={t('加入：{{1}}', { 1: row.title })} disabled={busy} onClick={event => selectTarget({ noteId: row.id }, row.title, event.currentTarget)}><Icon name="notes" /><span><strong>{row.title}</strong><small>{new Date(row.updatedAt).toLocaleDateString(getLanguage())}</small></span><Icon name="plus" /></button>)}
      {loading ? <p role="status">{t('正在查找笔记…')}</p> : !rows.length && <p>{t('没有找到笔记')}</p>}
      {cursor && <button className="material-target-more" disabled={loading || busy} onClick={() => void load(cursor)}>{t('加载更多')}</button>}
    </div>
    {!confirmation && <ErrorPopup message={error || loadError} onDismiss={onClearError} />}
    {loadError && <button disabled={loading || busy} onClick={() => void load()}>{t('重试')}</button>}
    {busy && <p role="status">{generated ? t('正在加入内容…') : t('正在加入素材…')}</p>}
  </dialog>{confirmation && <ConfirmDialog title={t('加入这篇笔记？')} confirmLabel={t('确认加入')} tone="primary" busy={busy} error={error} onCancel={cancelConfirmation} onConfirm={() => onChoose(confirmation.target)}><p>{t('将 ')}<strong>{generated ? t('采用的 AI 内容') : t('{{1}} 项素材', { 1: materialCount })}</strong>{t('添加到')}<strong>{t('《{{1}}》', { 1: confirmation.title })}</strong>{t('文末')}</p></ConfirmDialog>}</>;
}
