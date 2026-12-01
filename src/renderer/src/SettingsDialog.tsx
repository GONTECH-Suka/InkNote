import { useEffect, useRef, useState } from 'react';
import { ModelSettings } from './ModelSettings';
import { Icon } from './Icon';
import type { SaveMode } from '../../shared/preferences';
import './settings.css';
export function SettingsDialog({ mode, busy, error, onChange, onClose, initialSection = 'general' }: {
  mode: SaveMode; busy: boolean; error: string; onChange(mode: SaveMode): void; onClose(): void;
  initialSection?: 'general' | 'model';
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [modelSaving, setModelSaving] = useState(false);
  const [section, setSection] = useState(initialSection);
  useEffect(() => { if (typeof dialog.current!.showModal === 'function') dialog.current!.showModal(); else dialog.current!.setAttribute('open', ''); }, []);
  return <dialog ref={dialog} className="settings-dialog" aria-label="设置" onCancel={event => { event.preventDefault(); if (!busy && !modelSaving) onClose(); }}>
    <div className="settings-shell"><aside className="settings-rail">
      <div className="settings-brand"><span>I</span><div><strong>InkNote</strong><small>偏好设置</small></div></div>
      <p className="settings-nav-label">工作区</p><nav aria-label="设置分类">
        <button aria-pressed={section === 'general'} disabled={busy || modelSaving} onClick={() => setSection('general')}><Icon name="settings" /><span>通用</span></button>
        <button aria-pressed={section === 'model'} disabled={busy || modelSaving} onClick={() => setSection('model')}><Icon name="sparkles" /><span>模型服务</span></button>
      </nav>
    </aside><div className="settings-main">
      <header className="settings-toolbar"><div className="settings-breadcrumb">设置 <span>/</span> <strong>{section === 'general' ? '通用' : '模型服务'}</strong></div><button className="settings-close" aria-label="关闭设置" title="关闭设置" disabled={busy || modelSaving} onClick={onClose}><Icon name="close" /></button></header>
      <div className="settings-scroll">
        <section className="settings-general" hidden={section !== 'general'} aria-label="通用设置">
          <header className="settings-page-heading"><span className="settings-eyebrow">你的工作区</span><h2>编辑与保存</h2><p>选择适合你的记录节奏，让注意力留在内容上。</p></header>
          <section className="settings-card"><div className="settings-card-heading"><span className="settings-section-icon"><Icon name="notes" /></span><div><h3>笔记保存</h3><p>更改立即生效，下一次打开应用时仍会保留。</p></div></div>
            <div className="settings-save-row"><div><label htmlFor="editor-save-mode">保存方式</label><p>决定编辑中的内容何时写入笔记文件。</p></div><select id="editor-save-mode" aria-label="保存方式" value={mode} disabled={busy} onChange={event => onChange(event.target.value as SaveMode)}><option value="manual">手动保存</option><option value="auto">自动保存（停止输入 1 秒后）</option></select></div>
            <div className="settings-mode-detail"><Icon name={mode === 'manual' ? 'notes' : 'clock'} /><div><strong>{mode === 'manual' ? '按自己的节奏保存' : '让记录自动落盘'}</strong><p>{mode === 'manual' ? '按 Ctrl+S 或点击“保存”写入笔记文件。' : '停止输入 1 秒后写入笔记文件，也可以随时按 Ctrl+S 保存。'}</p></div>{mode === 'manual' && <kbd>Ctrl S</kbd>}</div>
          </section>
          <div className="settings-local-note"><Icon name="shield" /><div><strong>切换文件，继续思考</strong><p>未保存的修改会留在打开的文件中。关闭时，你可以选择保存、放弃更改，或返回继续编辑。</p></div></div>
        </section>
        <div hidden={section !== 'model'}><ModelSettings onSaving={setModelSaving} /></div>
        {error && <p className="settings-feedback is-error" role="alert">{error}</p>}
      </div>
      <footer className="settings-footer"><span><span className="settings-footer-dot" />{busy || modelSaving ? '正在保存设置…' : section === 'general' ? '通用偏好自动保存' : '模型配置需点击保存生效'}</span><button className="primary" disabled={busy || modelSaving} onClick={onClose}>完成</button></footer>
    </div></div>
  </dialog>;
}
