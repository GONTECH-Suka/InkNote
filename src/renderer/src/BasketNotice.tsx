import { t } from '../../shared/i18n';
import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import './basket-notice.css';

export function BasketNotice({ message, informational = false, onDismiss, action }: {
  message: string; informational?: boolean; onDismiss(): void; action?: { label: string; onClick(): void };
}) {
  const [leaving, setLeaving] = useState(false);
  const dismiss = useRef(onDismiss); dismiss.current = onDismiss;
  useEffect(() => {
    if (action) return;
    const timer = setTimeout(() => setLeaving(true), 5000);
    return () => clearTimeout(timer);
  }, [action]);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => dismiss.current(), 240);
    return () => clearTimeout(timer);
  }, [leaving]);
  return <div className={`basket-notice${leaving ? ' leaving' : ''}`} role="status" aria-label={informational ? t('提示') : undefined}>
    <div className="basket-notice-clip"><div className={`notice${informational ? ' info' : ''}`}>
      <Icon name={informational ? 'info' : 'check'} /><span className="basket-notice-message">{message}</span>
      {action && <button className="quiet notice-action" onClick={action.onClick}>{action.label}</button>}
      <button type="button" className="notice-dismiss" aria-label={t('关闭提示')} title={t('关闭')} disabled={leaving} onClick={() => setLeaving(true)}><Icon name="close" /></button>
    </div></div>
  </div>;
}
