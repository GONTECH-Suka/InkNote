import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import './basket-notice.css';

export function BasketNotice({ message, error = false, informational = false, onDismiss, action }: {
  message: string; error?: boolean; informational?: boolean; onDismiss(): void; action?: { label: string; onClick(): void };
}) {
  const [leaving, setLeaving] = useState(false);
  const dismiss = useRef(onDismiss); dismiss.current = onDismiss;
  useEffect(() => {
    if (error || action) return;
    const timer = setTimeout(() => setLeaving(true), 5000);
    return () => clearTimeout(timer);
  }, [error, action]);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => dismiss.current(), 240);
    return () => clearTimeout(timer);
  }, [leaving]);
  return <div className={`basket-notice${leaving ? ' leaving' : ''}`} role={error ? 'alert' : 'status'} aria-label={informational && !error ? '提示' : undefined}>
    <div className="basket-notice-clip"><div className={`notice${error ? ' error' : informational ? ' info' : ''}`}>
      {!error && <Icon name={informational ? 'info' : 'check'} />}<span className="basket-notice-message">{message}</span>
      {action && <button className="quiet notice-action" onClick={action.onClick}>{action.label}</button>}
      <button type="button" className="notice-dismiss" aria-label={error ? '关闭错误提示' : '关闭提示'} title="关闭" disabled={leaving} onClick={() => setLeaving(true)}><Icon name="close" /></button>
    </div></div>
  </div>;
}
