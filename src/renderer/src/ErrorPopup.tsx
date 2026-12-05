import { t } from '../../shared/i18n';
import { useEffect, useId, useRef, useState } from 'react';
import { Icon, IconButton } from './Icon';
import './error-popup.css';

interface ErrorPopupProps {
  message: string;
  enabled?: boolean;
  title?: string;
  onDismiss?(): void;
  returnFocus?(): HTMLElement | null | undefined;
  action?: { label: string; onClick(): void };
}

export function ErrorPopup(props: ErrorPopupProps) {
  return props.message ? <Popup key={props.message} {...props} /> : null;
}

function Popup({ message, enabled = true, title = t('操作未完成'), onDismiss, returnFocus, action }: ErrorPopupProps) {
  const [dismissed, setDismissed] = useState(false);
  const open = enabled && !dismissed;
  const dialog = useRef<HTMLDialogElement>(null), acknowledge = useRef<HTMLButtonElement>(null);
  const titleId = useId(), messageId = useId();
  useEffect(() => {
    if (!open) return;
    const node = dialog.current!;
    let opener: HTMLElement | undefined;
    let active = true;
    // An error can appear on the same render as its parent dialog.
    queueMicrotask(() => {
      if (!active || !node.isConnected) return;
      const previous = returnFocus?.() ?? document.activeElement;
      if (previous instanceof HTMLElement) opener = previous;
      if (typeof node.showModal === 'function') node.showModal();
      else node.setAttribute('open', '');
      acknowledge.current?.focus();
    });
    return () => {
      active = false;
      if (!node.open) return;
      if (typeof node.close === 'function') node.close();
      else node.removeAttribute('open');
      if (opener?.isConnected) opener.focus();
    };
  }, [open]);
  function dismiss() { setDismissed(true); onDismiss?.(); }
  if (!open) return null;
  return <dialog ref={dialog} className="error-popup" role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={messageId}
    onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); event.stopPropagation(); dismiss(); }}>
    <header><span className="error-popup-symbol"><Icon name="info" /></span><h2 id={titleId}>{title}</h2>
      <IconButton type="button" icon="close" label={t('关闭错误提示')} onClick={dismiss} /></header>
    <p id={messageId} role="alert">{message}</p>
    <footer><button ref={acknowledge} type="button" className={action ? undefined : 'primary'} onClick={dismiss}>{t('知道了')}</button>
      {action && <button type="button" className="primary" onClick={() => { dismiss(); action.onClick(); }}>{action.label}</button>}</footer>
  </dialog>;
}
