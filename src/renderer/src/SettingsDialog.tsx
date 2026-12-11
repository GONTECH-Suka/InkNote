import { SelectValue } from './SelectValue';
import { useEffect, useRef, useState } from 'react';
import { ModelSettings } from './ModelSettings';
import { Icon } from './Icon';
import type { SaveMode } from '../../shared/preferences';
import type { DesktopStatusController } from './useDesktopStatus';
import './settings.css';
import { errorMessage, resultValue } from './user-feedback';
import { ErrorPopup } from './ErrorPopup';
import { InlineNotice } from './InlineNotice';
import { t, setLanguage, type Language } from '../../shared/i18n';
import { useLanguage } from './useLanguage';
import { useModalWindowControls } from './useModalWindowControls';
export function SettingsDialog({ mode, busy, error, onChange, onClose, initialSection = 'general', desktop, onBackup, onImport }: {
  mode: SaveMode; busy: boolean; error: string; onChange(mode: SaveMode): void; onClose(): void;
  initialSection?: 'general' | 'model';
  desktop?: DesktopStatusController;
  onBackup?(): Promise<string | void>; onImport?(): Promise<string | void>;
}) {
  useModalWindowControls();
  const dialog = useRef<HTMLDialogElement>(null);
  const [modelSaving, setModelSaving] = useState(false);
  const [section, setSection] = useState<'general' | 'workspace' | 'model'>(initialSection);
  const [dataBusy, setDataBusy] = useState(false), [dataMessage, setDataMessage] = useState(''), [dataError, setDataError] = useState('');
  const [languageBusy, setLanguageBusy] = useState(false), [languageError, setLanguageError] = useState('');
  const language = useLanguage();
  const blocked = busy || modelSaving || dataBusy || languageBusy;
  const sectionTitle = { general: t('通用'), workspace: t('工作区数据'), model: t('模型服务') }[section];
  async function runData(action: () => Promise<string | void>) {
    if (dataBusy || busy) return; setDataBusy(true); setDataMessage(''); setDataError('');
    try { setDataMessage(await action() ?? ''); } catch (cause) { setDataError(errorMessage(cause)); }
    finally { setDataBusy(false); }
  }
  async function changeLanguage(next: Language) {
    if (blocked || next === language || !window.inknote.preferences.setLanguage) return;
    setLanguageBusy(true); setLanguageError('');
    try { await setLanguage(resultValue(await window.inknote.preferences.setLanguage(next))); }
    catch (cause) { setLanguageError(errorMessage(cause)); }
    finally { setLanguageBusy(false); }
  }
  useEffect(() => { if (typeof dialog.current!.showModal === 'function') dialog.current!.showModal(); else dialog.current!.setAttribute('open', ''); }, []);
  return <dialog ref={dialog} className="settings-dialog" aria-label={t('设置')} onCancel={event => { event.preventDefault(); if (!blocked) onClose(); }}>
    <div className="settings-shell"><aside className="settings-rail">
      <div className="settings-brand"><span>I</span><div><strong>InkNote</strong><small>{t('偏好设置')}</small></div></div>
      <nav aria-label={t('设置分类')}>
        <button aria-pressed={section === 'general'} disabled={blocked} onClick={() => setSection('general')}><Icon name="settings" /><span>{t('通用')}</span></button>
        {(onBackup || onImport) && <button aria-pressed={section === 'workspace'} disabled={blocked} onClick={() => setSection('workspace')}><Icon name="folder" /><span>{t('工作区数据')}</span></button>}
        <button aria-pressed={section === 'model'} disabled={blocked} onClick={() => setSection('model')}><Icon name="sparkles" /><span>{t('模型服务')}</span></button>
      </nav>
    </aside><div className="settings-main">
      <header className="settings-toolbar"><div className="settings-breadcrumb">{t('设置 ')}<span>/</span> <strong>{sectionTitle}</strong></div><button className="settings-close" aria-label={t('关闭设置')} title={t('关闭设置')} disabled={blocked} onClick={onClose}><Icon name="close" /></button></header>
      <div className="settings-scroll">
        <section className="settings-general" hidden={section !== 'general'} aria-label={t('通用设置')}>
          <header className="settings-page-heading"><h2>{t('编辑与保存')}</h2></header>
          <section className="settings-card">
            {window.inknote.preferences.setLanguage && <div className="settings-save-row settings-language-row"><label htmlFor="interface-language">{t('语言')}</label><select id="interface-language" value={language} disabled={blocked} onChange={event => void changeLanguage(event.target.value as Language)}>
              <SelectValue /><option value="zh-CN" lang="zh-CN">简体中文</option><option value="en-US" lang="en-US">English</option>
            </select></div>}
            <div className="settings-save-row"><label htmlFor="editor-save-mode">{t('保存方式')}</label><select id="editor-save-mode" aria-label={t('保存方式')} value={mode} disabled={busy} onChange={event => onChange(event.target.value as SaveMode)}><SelectValue/><option value="manual">{t('手动保存')}</option><option value="auto">{t('自动保存（停止输入 1 秒后）')}</option></select></div>
            <div className="settings-mode-detail"><Icon name={mode === 'manual' ? 'notes' : 'clock'} /><p>{mode === 'manual' ? t('按 Ctrl+S 或点击「保存」') : t('停止输入 1 秒后自动保存')}</p></div>
          </section>
          {desktop?.state && <section className="settings-card desktop-settings" aria-label={t('桌面与截图')}>
            <div className="settings-card-heading"><span className="settings-section-icon"><Icon name="capture" /></span><div><h3>{t('桌面与截图')}</h3></div></div>
            <div className="settings-shortcut-row"><div><strong>{t('截图快捷键')}</strong><kbd>Ctrl + Alt + I</kbd></div><span className={desktop.state.screenshotShortcutRegistered ? 'shortcut-ready' : 'shortcut-unavailable'}>{desktop.state.screenshotShortcutRegistered ? t('已启用') : t('未启用')}</span></div>
            {!desktop.state.screenshotShortcutRegistered && <div className="settings-shortcut-warning" role="status"><p>{desktop.state.trayAvailable ? t('快捷键可能被占用，可从左侧或托盘截图') : t('快捷键可能被占用，可从左侧截图')}</p><button disabled={desktop.retrying} onClick={() => void desktop.retry()}>{desktop.retrying ? t('正在尝试…') : t('重新尝试')}</button></div>}
            <p className="settings-tray-detail">{desktop.state.trayAvailable ? t('关闭窗口会收起到托盘，右键托盘图标可退出') : t('托盘不可用，关闭窗口时会确认退出')}</p>
          </section>}
        </section>
        {(onBackup || onImport) && <section hidden={section !== 'workspace'} aria-label={t('工作区数据')} aria-busy={dataBusy}>
          <header className="settings-page-heading"><h2>{t('工作区数据')}</h2></header>
          <section className="settings-card workspace-data-card">
            <div className="settings-card-heading"><span className="settings-section-icon"><Icon name="folder" /></span><div><h3>{t('备份与导入')}</h3><p>{t('备份笔记、图片、分类和标注')}</p></div></div>
            <div className="workspace-data-actions">
              {onBackup && <button disabled={blocked} onClick={() => void runData(onBackup)}>{t('备份当前工作区')}</button>}
              {onImport && <button disabled={blocked} onClick={() => void runData(onImport)}>{t('导入工作区')}</button>}
            </div>
            {dataBusy && <p className="workspace-data-progress" role="status"><span className="workspace-data-spinner" aria-hidden="true" />{t('正在处理工作区数据…')}</p>}
            {dataMessage && <InlineNotice key={dataMessage} message={dataMessage} onDismiss={() => setDataMessage('')} />}
          </section>
        </section>}
        <div hidden={section !== 'model'}><ModelSettings onSaving={setModelSaving} showFeedback={section === 'model' && !error} /></div>
        <ErrorPopup enabled={!error && section === 'general'} message={desktop?.error ?? ''} />
        <ErrorPopup enabled={!error && section === 'workspace'} message={dataError} onDismiss={() => setDataError('')} />
        <ErrorPopup message={error || languageError} onDismiss={() => setLanguageError('')} />
      </div>
      <footer className="settings-footer">{section !== 'workspace' && <span><span className="settings-footer-dot" />{busy || modelSaving ? t('正在保存设置…') : section === 'general' ? t('通用偏好自动保存') : t('模型配置需点击保存生效')}</span>}<button className="primary" disabled={blocked} onClick={onClose}>{t('完成')}</button></footer>
    </div></div>
  </dialog>;
}
