import { t } from '../../shared/i18n';
import { useEffect, useRef, useState } from 'react';
import type { DraftSnapshot } from '../../shared/contracts';
import type { MaterialSelection } from '../../shared/material-organization';
import { GenerationDialog } from './GenerationDialog';
import { MaterialNotePicker, type CurrentMaterialNote, type MaterialNoteTarget } from './MaterialNotePicker';
import { ConfirmDialog } from './ConfirmDialog';
import { ErrorPopup } from './ErrorPopup';
import { errorMessage } from './user-feedback';
import './material-organization.css';

export function MaterialOrganizationDialog({ draft, current, open, settingsOpen, onSettings, onDiscard, onAdopt, onPause }: {
  draft: DraftSnapshot; current?: CurrentMaterialNote; open: boolean; settingsOpen: boolean; onSettings(): void;
  onDiscard(): Promise<void>; onAdopt(markdown: string, target?: MaterialNoteTarget): Promise<void>;
  onPause(selection?: MaterialSelection): Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null), working = useRef(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [discard, setDiscard] = useState(false), [adding, setAdding] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null, node = dialog.current!;
    if (typeof node.showModal === 'function') node.showModal(); else node.setAttribute('open', '');
    node.focus();
    return () => {
      if (node.open) {
        if (typeof node.close === 'function') node.close();
        else node.removeAttribute('open');
      }
      if (opener?.isConnected) opener.focus();
    };
  }, [open]);
  async function run(action: () => Promise<void>) {
    if (working.current) return;
    working.current = true; setBusy(true); setError('');
    try { await action(); }
    catch (cause) { setError(errorMessage(cause, t('暂时无法写入整理结果，请重试'))); }
    finally { working.current = false; setBusy(false); }
  }
  function requestDiscard() { if (!working.current) { setDiscard(true); setError(''); } }
  return <>
    <dialog className="material-organization-dialog" ref={dialog} tabIndex={-1} aria-label={t('整理所选素材')} onCancel={event => { event.preventDefault(); requestDiscard(); }}>
      {open && !settingsOpen && !adding && !discard && <ErrorPopup message={error} onDismiss={() => setError('')} />}
      <GenerationDialog draftId={draft.id} expectedDraftSeq={draft.editSeq} initialMarkdown={draft.bodyMarkdown} currentMarkdown={draft.bodyMarkdown}
        onPrepare={async () => ({ seq: draft.editSeq, markdown: draft.bodyMarkdown })} onClose={requestDiscard} onSettings={onSettings} settingsOpen={settingsOpen}
        onPause={selection => void run(() => onPause(selection))} showFeedback={open && !adding && !discard && !error}
        editingDisabled={busy} adoptionVersion={0} lastAdoption={null} onBeforeAction={action => action()} onCancelPlacement={() => {}}
        onInsert={() => {}} onAppend={() => {}} onReplace={() => {}} onTitle={() => {}}
        materialActions={{ writeNew: markdown => void run(() => onAdopt(markdown)),
          addToNote: markdown => { setError(''); setAdding(markdown); } }} />
    </dialog>
    {open && adding !== null && <MaterialNotePicker generated current={current} busy={busy} error={error} onClearError={() => setError('')}
      onClose={() => { setError(''); setAdding(null); }} onChoose={target => void run(() => onAdopt(adding, target))} />}
    {open && discard && <ConfirmDialog title={t('放弃本次整理？')} confirmLabel={t('放弃整理')} cancelLabel={t('继续整理')} busy={busy} error={error}
      onCancel={() => { setDiscard(false); setError(''); }} onConfirm={() => void run(onDiscard)}><p>{t('本次整理结果会被清除，原素材和标注会保留')}</p></ConfirmDialog>}
  </>;
}
