import { t } from '../../shared/i18n';
import { useEffect, useRef, useState } from 'react';
import type { DesktopState } from '../../shared/desktop';

export function useDesktopStatus() {
  const bridge = window.inknote.desktop;
  const [state, setState] = useState<DesktopState>();
  const [retrying, setRetrying] = useState(false), [error, setError] = useState('');
  const active = useRef(false), pending = useRef(false);
  useEffect(() => {
    active.current = true;
    if (!bridge) return () => { active.current = false; };
    let updated = false;
    const unsubscribe = bridge.onStateChanged(next => { updated = true; if (active.current) setState(next); });
    void bridge.getState().then(next => { if (active.current && !updated) setState(next); }).catch(() => { if (active.current) setError(t('桌面状态暂时无法读取，请重试')); });
    return () => { active.current = false; unsubscribe(); };
  }, [bridge]);
  async function retry() {
    if (!bridge || pending.current) return;
    pending.current = true; setRetrying(true); setError('');
    try { const next = await bridge.retryScreenshotShortcut(); if (active.current) setState(next); }
    catch { if (active.current) setError(t('快捷键未能启用，请稍后重试')); }
    finally { pending.current = false; if (active.current) setRetrying(false); }
  }
  return { state, retrying, error, retry };
}
export type DesktopStatusController = ReturnType<typeof useDesktopStatus>;
