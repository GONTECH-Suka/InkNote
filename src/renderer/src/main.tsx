import { createRoot } from 'react-dom/client';
import { App } from './App';
import { CaptureApp } from './CaptureApp';
import { getLanguage, setLanguage, subscribeLanguage } from '../../shared/i18n';
import './style.css';
import './workbench.css';
import './basket.css';
import './typography.css';
import './material-text.css';
import './sidebar-layout.css';
import './selects.css';

async function start() {
  const preferences = window.inknote.preferences;
  const stored = await preferences?.getLanguage?.().catch(() => undefined);
  if (stored?.ok) await setLanguage(stored.value);
  document.documentElement.lang = getLanguage();
  subscribeLanguage(() => { document.documentElement.lang = getLanguage(); });
  preferences?.onLanguageChanged?.(language => { void setLanguage(language); });
  createRoot(document.getElementById('root')!).render(window.location.hash === '#capture' ? <CaptureApp /> : <App />);
}

void start();
