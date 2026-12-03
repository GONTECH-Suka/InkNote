import { SelectValue } from './SelectValue';
import { useEffect, useRef, useState } from 'react';
import { ModelSettings } from './ModelSettings';
import { Icon } from './Icon';
import type { SaveMode } from '../../shared/preferences';
import type { DesktopStatusController } from './useDesktopStatus';
import './settings.css';
import { errorMessage } from './user-feedback';
export function SettingsDialog({ mode, busy, error, onChange, onClose, initialSection = 'general', desktop, onBackup, onImport }: {
  mode: SaveMode; busy: boolean; error: string; onChange(mode: SaveMode): void; onClose(): void;
  initialSection?: 'general' | 'model';
  desktop?: DesktopStatusController;
  onBackup?(): Promise<string | void>; onImport?(): Promise<string | void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [modelSaving, setModelSaving] = useState(false);
  const [section, setSection] = useState<'general' | 'workspace' | 'model'>(initialSection);
  const [dataBusy, setDataBusy] = useState(false), [dataMessage, setDataMessage] = useState(''), [dataError, setDataError] = useState('');
  const blocked = busy || modelSaving || dataBusy;
  const sectionTitle = { general: '通用', workspace: '工作区数据', model: '模型服务' }[section];
  async function runData(action: () => Promise<string | void>) {
    if (dataBusy || busy) return; setDataBusy(true); setDataMessage(''); setDataError('');
    try { setDataMessage(await action() ?? ''); } catch (cause) { setDataError(errorMessage(cause)); }
    finally { setDataBusy(false); }
  }
  useEffect(() => { if (typeof dialog.current!.showModal === 'function') dialog.current!.showModal(); else dialog.current!.setAttribute('open', ''); }, []);
  return <dialog ref={dialog} className="settings-dialog" aria-label="设置" onCancel={event => { event.preventDefault(); if (!busy && !modelSaving && !dataBusy) onClose(); }}>
    <div className="settings-shell"><aside className="settings-rail">
      <div className="settings-brand"><span>I</span><div><strong>InkNote</strong><small>偏好设置</small></div></div>
      <nav aria-label="设置分类">
        <button aria-pressed={section === 'general'} disabled={blocked} onClick={() => setSection('general')}><Icon name="settings" /><span>通用</span></button>
        {(onBackup || onImport) && <button aria-pressed={section === 'workspace'} disabled={blocked} onClick={() => setSection('workspace')}><Icon name="folder" /><span>工作区数据</span></button>}
        <button aria-pressed={section === 'model'} disabled={blocked} onClick={() => setSection('model')}><Icon name="sparkles" /><span>模型服务</span></button>
      </nav>
    </aside><div className="settings-main">
      <header className="settings-toolbar"><div className="settings-breadcrumb">设置 <span>/</span> <strong>{sectionTitle}</strong></div><button className="settings-close" aria-label="关闭设置" title="关闭设置" disabled={blocked} onClick={onClose}><Icon name="close" /></button></header>
      <div className="settings-scroll">
        <section className="settings-general" hidden={section !== 'general'} aria-label="通用设置">
          <header className="settings-page-heading"><h2>编辑与保存</h2></header>
          <section className="settings-card">
            <div className="settings-save-row"><label htmlFor="editor-save-mode">保存方式</label><select id="editor-save-mode" aria-label="保存方式" value={mode} disabled={busy} onChange={event => onChange(event.target.value as SaveMode)}><SelectValue/><option value="manual">手动保存</option><option value="auto">自动保存（停止输入 1 秒后）</option></select></div>
            <div className="settings-mode-detail"><Icon name={mode === 'manual' ? 'notes' : 'clock'} /><p>{mode === 'manual' ? '按 Ctrl+S 或点击“保存”写入笔记文件。' : '停止输入 1 秒后保存，也可以随时按 Ctrl+S。'}</p></div>
          </section>
          {desktop?.state && <section className="settings-card desktop-settings" aria-label="桌面与截图">
            <div className="settings-card-heading"><span className="settings-section-icon"><Icon name="capture" /></span><div><h3>桌面与截图</h3><p>随时截图，收起窗口后也能继续使用。</p></div></div>
            <div className="settings-shortcut-row"><div><strong>截图快捷键</strong><kbd>Ctrl + Alt + I</kbd></div><span className={desktop.state.screenshotShortcutRegistered ? 'shortcut-ready' : 'shortcut-unavailable'}>{desktop.state.screenshotShortcutRegistered ? '已启用' : '未启用'}</span></div>
            {!desktop.state.screenshotShortcutRegistered && <div className="settings-shortcut-warning" role="status"><p>快捷键未能启用，可能已被其他程序占用。{desktop.state.trayAvailable ? '仍可从左侧或托盘截图。' : '仍可从左侧截图。'}</p><button disabled={desktop.retrying} onClick={() => void desktop.retry()}>{desktop.retrying ? '正在尝试…' : '重新尝试'}</button></div>}
            <p className="settings-tray-detail">{desktop.state.trayAvailable ? '关闭窗口后收起到托盘，打开的笔记和未保存内容会保留。右键托盘图标，选择“退出”可关闭应用。' : '托盘暂不可用，关闭窗口将进入退出确认。'}</p>
          </section>}
          {desktop?.error && <p className="settings-feedback is-error" role="alert">{desktop.error}</p>}
        </section>
        {(onBackup || onImport) && <section hidden={section !== 'workspace'} aria-label="工作区数据" aria-busy={dataBusy}>
          <header className="settings-page-heading"><h2>工作区数据</h2></header>
          <section className="settings-card workspace-data-card">
            <div className="settings-card-heading"><span className="settings-section-icon"><Icon name="folder" /></span><div><h3>备份与导入</h3><p>备份笔记、图片、分类和标注。</p></div></div>
            <div className="workspace-data-actions">
              {onBackup && <button disabled={blocked} onClick={() => void runData(onBackup)}>备份当前工作区</button>}
              {onImport && <button disabled={blocked} onClick={() => void runData(onImport)}>导入工作区</button>}
            </div>
            {dataBusy && <p className="settings-feedback" role="status"><span className="workspace-data-spinner" aria-hidden="true" />正在处理工作区数据…</p>}
            {dataMessage && <p className="settings-feedback" role="status">{dataMessage}</p>}
            {dataError && <p className="settings-feedback is-error" role="alert">{dataError}</p>}
          </section>
        </section>}
        <div hidden={section !== 'model'}><ModelSettings onSaving={setModelSaving} /></div>
        {error && <p className="settings-feedback is-error" role="alert">{error}</p>}
      </div>
      <footer className="settings-footer">{section !== 'workspace' && <span><span className="settings-footer-dot" />{busy || modelSaving ? '正在保存设置…' : section === 'general' ? '通用偏好自动保存' : '模型配置需点击保存生效'}</span>}<button className="primary" disabled={blocked} onClick={onClose}>完成</button></footer>
    </div></div>
  </dialog>;
}
