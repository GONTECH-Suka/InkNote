import { t } from '../shared/i18n';
import { app, dialog, globalShortcut, Menu, Tray } from 'electron';
import type { BrowserWindow, NativeImage } from 'electron';
import type { Result } from '../shared/contracts';
import type { DesktopState } from '../shared/desktop';

interface Options {
  window: BrowserWindow; icon: NativeImage;
  enabled?: boolean;
  captureActive?(): boolean;
  capture(trigger: 'tray' | 'shortcut'): Promise<Result<unknown>>;
}

export function createDesktopShell(options: Options) {
  const window = options.window;
  let tray: Tray | null = null;
  let quitting = false;
  let quitReserved = false;
  let shortcutRegistered = false;
  let windowControls: { minimizable: boolean; maximizable: boolean; closable: boolean } | undefined;
  function setModalWindowControls(locked: boolean) {
    if (window.isDestroyed()) return;
    if (locked) {
      if (windowControls || quitting) return;
      windowControls = { minimizable: window.isMinimizable(), maximizable: window.isMaximizable(), closable: window.isClosable() };
      window.setMinimizable(false);
      window.setMaximizable(false);
      window.setClosable(false);
    } else if (windowControls) {
      window.setMinimizable(windowControls.minimizable);
      window.setMaximizable(windowControls.maximizable);
      window.setClosable(windowControls.closable);
      windowControls = undefined;
    }
  }
  const getState = (): DesktopState => ({ trayAvailable: Boolean(tray), screenshotShortcutRegistered: shortcutRegistered });
  async function capture(trigger: 'tray' | 'shortcut') {
    if (quitting || quitReserved) return;
    try {
      const result = await options.capture(trigger);
      if (result.ok || result.error.code === 'CAPTURE_BUSY') return;
      showWindow();
      await dialog.showMessageBox(window, { type: 'warning', title: t('无法截图'), message: result.error.code === 'SERVICE_UNAVAILABLE' ? t('请先打开可用的笔记库，再截图') : t('截图未能开始，请重试') });
    } catch {
      showWindow();
      await dialog.showMessageBox(window, { type: 'warning', title: t('无法截图'), message: t('截图未能开始，请重试') });
    }
  }
  function retryScreenshotShortcut() {
    if (!shortcutRegistered && options.enabled !== false) {
      try { shortcutRegistered = globalShortcut.register('Control+Alt+I', () => { void capture('shortcut'); }); }
      catch { shortcutRegistered = false; }
    }
    window.webContents.send('inknote:desktop:stateChanged', getState());
    return getState();
  }
  function showWindow() {
    if (quitting || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show(); window.focus();
  }
  function canQuit() {
    if (!options.captureActive?.()) return true;
    void dialog.showMessageBox(window, { type: 'info', title: t('截图尚未结束'), message: t('请先完成或取消截图，再退出 InkNote') });
    return false;
  }
  function requestQuit() { if (!quitting && !quitReserved && canQuit()) window.webContents.send('inknote:runtime:closeRequested'); }
  function close(event: { preventDefault(): void }) {
    if (quitting) return;
    event.preventDefault();
    if (quitReserved || windowControls) return;
    if (tray) window.hide(); else requestQuit();
  }
  function beforeQuit(event: { preventDefault(): void }) { if (!quitting) { event.preventDefault(); requestQuit(); } }
  function dispose() {
    setModalWindowControls(false);
    window.removeListener('close', close);
    app.removeListener('before-quit', beforeQuit); app.removeListener('will-quit', dispose);
    if (shortcutRegistered) globalShortcut.unregister('Control+Alt+I'); shortcutRegistered = false;
    tray?.destroy(); tray = null;
  }
  function refreshMenu() {
    tray?.setContextMenu(Menu.buildFromTemplate([
      { label: t('打开 InkNote'), click: showWindow },
      { label: t('截图'), click: () => { void capture('tray'); } },
      { type: 'separator' }, { label: t('退出'), click: requestQuit },
    ]));
  }
  try {
    if (options.enabled !== false) {
      tray = new Tray(options.icon); tray.setToolTip('InkNote');
      refreshMenu();
      tray.on('click', showWindow);
    }
  } catch { tray?.destroy(); tray = null; }
  window.on('close', close);
  app.on('before-quit', beforeQuit); app.on('will-quit', dispose);
  retryScreenshotShortcut();
  return { showWindow, getState, retryScreenshotShortcut, refreshMenu, setModalWindowControls,
    isQuitting: () => quitting,
    isQuitPending: () => quitting || quitReserved,
    reserveQuit() {
      if (quitting || quitReserved || options.captureActive?.()) return false;
      quitReserved = true;
      return true;
    },
    releaseQuit() { quitReserved = false; },
    confirmQuit() {
      if (quitting) return true;
      if (!quitReserved && !canQuit()) return false;
      quitting = true;
      quitReserved = false;
      setModalWindowControls(false);
      app.quit();
      return true;
    },
    dispose,
  };
}
