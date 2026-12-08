import { t } from '../../shared/i18n';
import { useEffect, useRef, useState } from 'react';
import type { ExternalNoteState } from '../../shared/external-notes';
import { ConfirmDialog } from './ConfirmDialog';
import { ErrorPopup } from './ErrorPopup';
import { ExternalMergeEditor } from './ExternalMergeEditor';
import { errorMessage } from './user-feedback';
import { Icon, IconButton } from './Icon';
import './external-notes.css';

export function ExternalChangeDialog({ local, state, onClose, onResolve, onRemember, onEdit }: {
  local: string; state: ExternalNoteState; onClose(): void; onEdit(markdown: string): void;
  onResolve(action: 'adopt' | 'copy' | 'merge', markdown: string, revision: string): Promise<void>;
  onRemember(markdown: string, revision: string): Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [markdown, setMarkdown] = useState(state.mergeBody ?? local);
  const revision = state.diskRevision, disk = state.diskBody ?? '';
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [confirmAdopt, setConfirmAdopt] = useState(false);
  const remember = useRef(onRemember); remember.current = onRemember;
  useEffect(() => { const node = dialog.current!; if (node.showModal) node.showModal(); else node.setAttribute('open', ''); }, []);
  useEffect(() => { if (busy || markdown === local && !state.mergeBody) return;
    const timer = setTimeout(() => { void remember.current(markdown, revision).catch(cause => setError(errorMessage(cause))); }, 300);
    return () => clearTimeout(timer);
  }, [markdown, revision, busy]);
  async function close() { if (busy) return; setBusy(true); try { if (markdown !== local) await onRemember(markdown, revision); onClose(); } catch (cause) { setError(errorMessage(cause)); } finally { setBusy(false); } }
  async function resolve(action: 'adopt' | 'copy' | 'merge') {
    if (busy) return; setBusy(true); setError('');
    try { await onResolve(action, markdown, revision); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(false); setConfirmAdopt(false); }
  }
  return <><dialog ref={dialog} className="external-change-dialog" aria-label={t('处理外部修改')} onCancel={event => { event.preventDefault(); void close(); }}>
    <header className="external-change-header"><div className="external-change-heading"><span className="external-change-symbol"><Icon name="split" /></span><div><h2>{t('处理外部修改')}</h2><p>{t('对照两边内容，在软件内完成合并')}</p></div></div><IconButton className="external-change-close" icon="close" label={t('暂不处理外部修改')} disabled={busy} onClick={() => void close()} /></header>
    {state.kind === 'missing' && <p className="external-change-message">{t('找不到原文件，可将当前内容另存为新笔记')}</p>}
    <ExternalMergeEditor disk={disk} value={markdown} disabled={busy} onChange={text => { onEdit(text); setMarkdown(text); }} />
    {!confirmAdopt && <ErrorPopup message={error} />}
    <footer className="external-change-footer"><button className="external-adopt-all" disabled={busy || state.diskBody === null} onClick={() => setConfirmAdopt(true)}><Icon name="arrowLeft" />{t('采用外部修改')}</button><div className="external-save-actions">
      <button className="external-save-copy" disabled={busy} onClick={() => void resolve('copy')}><Icon name="notes" />{t('另存为新笔记')}</button><button className="primary external-save-merge" disabled={busy || state.diskBody === null} onClick={() => void resolve('merge')}><Icon name="check" />{busy ? t('正在处理…') : t('保存合并结果')}</button></div></footer>
  </dialog>{confirmAdopt && <ConfirmDialog title={t('采用外部修改？')} confirmLabel={t('确认采用')} busy={busy} error="" onCancel={() => setConfirmAdopt(false)} onConfirm={() => void resolve('adopt')}><p>{t('将用外部版本')}<strong>{t('替换当前正文')}</strong>{t('并保留本地修改副本')}</p></ConfirmDialog>}</>;
}
