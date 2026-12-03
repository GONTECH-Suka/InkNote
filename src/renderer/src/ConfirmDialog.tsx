import { useEffect, useId, useRef, type ReactNode } from 'react';

export function ConfirmDialog({ title, children, confirmLabel, cancelLabel = '取消', busy, error, onCancel, onConfirm, alternativeLabel, onAlternative, tone = 'danger',focusInput=false,className='' }: {
  title: string; children: ReactNode; confirmLabel: string; busy: boolean; error: string;
  onCancel(): void; onConfirm(): void;
  alternativeLabel?: string; onAlternative?(): void; tone?: 'danger' | 'primary'; cancelLabel?: string;
  focusInput?:boolean;
  className?:string;
}) {
  const dialog = useRef<HTMLDialogElement>(null); const cancel = useRef<HTMLButtonElement>(null); const titleId = useId();
  useEffect(() => {
    const node = dialog.current!;
    if (typeof node.showModal === 'function') node.showModal(); else node.setAttribute('open', '');
    if(focusInput)dialog.current?.querySelector<HTMLInputElement>('input')?.focus();else cancel.current?.focus();
  }, []);
  return <dialog className={`confirm-dialog ${className}`} ref={dialog} role="alertdialog" aria-labelledby={titleId} aria-modal="true"
    onCancel={event => { event.preventDefault(); if (!busy) onCancel(); }}>
    <h2 id={titleId}>{title}</h2><div className="confirm-description">{children}</div>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="actions"><button ref={cancel} disabled={busy} onClick={onCancel}>{cancelLabel}</button>
      {alternativeLabel && <button className="danger" disabled={busy} onClick={onAlternative}>{alternativeLabel}</button>}
      <button className={tone === 'danger' ? 'danger-button' : 'primary'} disabled={busy} onClick={onConfirm}>{busy ? '正在处理…' : confirmLabel}</button></div>
  </dialog>;
}
