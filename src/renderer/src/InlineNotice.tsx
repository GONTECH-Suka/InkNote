import { t } from '../../shared/i18n';
import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import './inline-notice.css';

export type NoticeTone = 'success' | 'info' | 'warning' | 'deletion';
const icons = { success: 'check', info: 'info', warning: 'info', deletion: 'trash' } as const;

export function InlineNotice({ message, tone = 'success', onDismiss, action, persistent = false }: {
  message: string; tone?: NoticeTone; onDismiss?(): void; action?: { label: string; onClick(): void }; persistent?: boolean;
}) {
  const [phase, setPhase] = useState<'visible' | 'leaving' | 'closed'>('visible');
  const dismiss = useRef(onDismiss); dismiss.current = onDismiss;
  const autoDismiss = !persistent && !action;
  useEffect(() => {
    if (!autoDismiss || phase !== 'visible') return;
    const timer = setTimeout(() => setPhase('leaving'), 5000);
    return () => clearTimeout(timer);
  }, [autoDismiss, phase]);
  useEffect(() => {
    if (phase !== 'leaving') return;
    const timer = setTimeout(() => { setPhase('closed'); dismiss.current?.(); }, 240);
    return () => clearTimeout(timer);
  }, [phase]);
  if (phase === 'closed') return null;
  return <div className={`inline-notice ${tone}${phase === 'leaving' ? ' leaving' : ''}`} role="status" aria-label={tone === 'info' ? t('提示') : undefined}>
    <div className="inline-notice-clip"><div className="inline-notice-body">
      <Icon name={icons[tone]} /><span className="inline-notice-message">{message}</span>
      {action && <button type="button" className="inline-notice-action" disabled={phase === 'leaving'} onClick={action.onClick}>{action.label}</button>}
      <button type="button" className="inline-notice-dismiss" aria-label={t('关闭提示')} title={t('关闭')} disabled={phase === 'leaving'} onClick={() => setPhase('leaving')}><Icon name="close" /></button>
    </div></div>
  </div>;
}
