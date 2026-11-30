import { createRoot } from 'react-dom/client';
import { App } from './App';
import { CaptureApp } from './CaptureApp';
import './style.css';

createRoot(document.getElementById('root')!).render(window.location.hash === '#capture' ? <CaptureApp /> : <App />);
