import { t } from '../../shared/i18n';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ErrorPopup } from './ErrorPopup';

export function ConfirmDialog({ title, children, confirmLabel, cancelLabel = t('取消'), busy, error, onCancel, onConfirm, alternateAction, tone = 'danger',focusInput=false,className='' }: {
  title: string; children?: ReactNode; confirmLabel: string; busy: boolean; error: string;
  onCancel(): void; onConfirm(): void;
  alternateAction?: { label: string; onClick(): void };
  tone?: 'danger' | 'primary'; cancelLabel?: string;
  focusInput?:boolean;
  className?:string;
}) {
  const dialog = useRef<HTMLDialogElement>(null); const cancel = useRef<HTMLButtonElement>(null); const titleId = useId();
  const action = useRef<HTMLButtonElement>(null);
  const lastAction = useRef<HTMLButtonElement>(null);
  const [attempt, setAttempt] = useState(0);
  function invoke(button: HTMLButtonElement, handler: () => void) {
    lastAction.current = button;
    setAttempt(value => value + 1);
    handler();
  }
  useEffect(() => {
    const node = dialog.current!;
    if (typeof node.showModal === 'function') node.showModal(); else node.setAttribute('open', '');
    if(focusInput)dialog.current?.querySelector<HTMLInputElement>('input')?.focus();else cancel.current?.focus();
  }, []);
  return <dialog className={`confirm-dialog ${className}`} ref={dialog} role="alertdialog" aria-labelledby={titleId} aria-modal="true"
    onCancel={event => { event.preventDefault(); if (!busy) onCancel(); }}>
    <h2 id={titleId}>{title}</h2>{children && <div className="confirm-description">{children}</div>}
    <div className="actions"><button ref={cancel} disabled={busy} onClick={onCancel}>{cancelLabel}</button>
      {alternateAction && <button disabled={busy} onClick={event => invoke(event.currentTarget, alternateAction.onClick)}>{alternateAction.label}</button>}
      <button ref={action} className={tone === 'danger' ? 'danger-button' : 'primary'} disabled={busy} onClick={event => invoke(event.currentTarget, onConfirm)}>{busy ? t('正在处理…') : confirmLabel}</button></div>
    <ErrorPopup key={attempt} message={busy ? '' : error} returnFocus={() => focusInput ? dialog.current?.querySelector('input') : lastAction.current ?? action.current} />
  </dialog>;
}
