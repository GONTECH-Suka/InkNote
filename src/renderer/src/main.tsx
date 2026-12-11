import { createRoot } from 'react-dom/client';
import { App } from './App';
import { CaptureApp } from './CaptureApp';
import { RenderErrorBoundary } from './RenderErrorBoundary';
import { getLanguage, setLanguage, subscribeLanguage, t } from '../../shared/i18n';
import './style.css';
import './workbench.css';
import './basket.css';
import './typography.css';
import './material-text.css';
import './sidebar-layout.css';
import './selects.css';

const root = createRoot(document.getElementById('root')!);

function WorkbenchRecovery() {
  return <main className="welcome">
    <h2 role="alert">{t('界面意外停止')}</h2>
    <p>{t('尚未写入工作区的编辑可能无法恢复。')}</p>
    <div className="welcome-actions"><button className="primary" onClick={() => window.location.reload()}>{t('重新打开界面')}</button></div>
  </main>;
}

async function start() {
  const preferences = window.inknote.preferences;
  const stored = await preferences?.getLanguage?.().catch(() => undefined);
  if (stored?.ok) await setLanguage(stored.value);
  document.documentElement.lang = getLanguage();
  subscribeLanguage(() => { document.documentElement.lang = getLanguage(); });
  preferences?.onLanguageChanged?.(language => { void setLanguage(language); });
  root.render(window.location.hash === '#capture' ? <CaptureApp /> :
    <RenderErrorBoundary fallback={<WorkbenchRecovery />}><App /></RenderErrorBoundary>);
}

void start().catch(() => { root.render(<WorkbenchRecovery />); });
