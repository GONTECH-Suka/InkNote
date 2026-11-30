import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import './basket-notice.css';

export function BasketNotice({ message, error = false, onDismiss }: {
  message: string; error?: boolean; onDismiss(): void;
}) {
  const [leaving, setLeaving] = useState(false);
  const dismiss = useRef(onDismiss); dismiss.current = onDismiss;
  useEffect(() => {
    if (error) return;
    const timer = setTimeout(() => setLeaving(true), 5000);
    return () => clearTimeout(timer);
  }, [error]);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => dismiss.current(), 240);
    return () => clearTimeout(timer);
  }, [leaving]);
  return <div className={`basket-notice${leaving ? ' leaving' : ''}`} role={error ? 'alert' : 'status'}>
    <div className="basket-notice-clip"><div className={`notice${error ? ' error' : ''}`}>
      {!error && <Icon name="check" />}<span className="basket-notice-message">{message}</span>
      <button type="button" className="notice-dismiss" aria-label={error ? '关闭错误提示' : '关闭提示'} title="关闭" disabled={leaving} onClick={() => setLeaving(true)}><Icon name="close" /></button>
    </div></div>
  </div>;
}
