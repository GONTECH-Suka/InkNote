import { createRoot } from 'react-dom/client';
import { App } from './App';
import { CaptureApp } from './CaptureApp';
import './style.css';
import './workbench.css';
import './basket.css';
import './typography.css';
import './material-text.css';
import './sidebar-layout.css';
import './selects.css';

createRoot(document.getElementById('root')!).render(window.location.hash === '#capture' ? <CaptureApp /> : <App />);
