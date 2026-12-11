import { EventEmitter } from 'node:events';
import type { BrowserWindow, NativeImage, MenuItemConstructorOptions } from 'electron';
import { beforeEach, expect, test, vi } from 'vitest';

const os = vi.hoisted(() => ({ trays: [] as unknown[], shortcutAvailable: true, shortcut: undefined as (() => void) | undefined, quit: vi.fn(), unregister: vi.fn(), trayFails: false }));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  class Tray extends EventEmitter {
    menu: MenuItemConstructorOptions[] = []; destroyed = false; tooltip = '';
    constructor() { super(); if (os.trayFails) throw Error('tray unavailable'); os.trays.push(this); }
    setToolTip(text: string) { this.tooltip = text; }
    setContextMenu(menu: MenuItemConstructorOptions[]) { this.menu = menu; }
    destroy() { this.destroyed = true; }
  }
  return { app: Object.assign(new EventEmitter(), { quit: os.quit }), Tray,
    Menu: { buildFromTemplate: (items: MenuItemConstructorOptions[]) => items },
    globalShortcut: { register: (_key: string, callback: () => void) => { if (os.shortcutAvailable) os.shortcut = callback; return os.shortcutAvailable; }, unregister: os.unregister },
    dialog: { showMessageBox: async () => ({ response: 0 }) },
  };
});
import { app, dialog } from 'electron';
import { createDesktopShell } from '../src/main/desktop-shell';
import { setLanguage } from '../src/shared/i18n';

class Window extends EventEmitter {
  visible = true; minimized = false; focused = false;
  minimizable = true; maximizable = true; closable = true;
  sent: string[] = [];
  webContents = { send: (channel: string) => this.sent.push(channel) };
  hide() { this.visible = false; }
  show() { this.visible = true; }
  focus() { this.focused = true; }
  isMinimized() { return this.minimized; }
  restore() { this.minimized = false; }
  isDestroyed() { return false; }
  isMinimizable() { return this.minimizable; }
  isMaximizable() { return this.maximizable; }
  isClosable() { return this.closable; }
  setMinimizable(value: boolean) { this.minimizable = value; }
  setMaximizable(value: boolean) { this.maximizable = value; }
  setClosable(value: boolean) { this.closable = value; }
}
type TestTray = EventEmitter & { menu: MenuItemConstructorOptions[]; destroyed: boolean; tooltip: string };
beforeEach(() => { app.removeAllListeners(); os.trays = []; os.shortcutAvailable = true; os.shortcut = undefined; os.trayFails = false; vi.clearAllMocks(); });

test('modal dialogs block native window actions and restore the previous controls before an explicit quit', () => {
  const window = new Window();
  window.maximizable = false;
  const shell = createDesktopShell({ window: window as unknown as BrowserWindow, icon: {} as NativeImage, capture: async () => ({ ok: true, value: undefined }) });
  try {
    shell.setModalWindowControls(true);
    shell.setModalWindowControls(true);
    expect(window).toMatchObject({ minimizable: false, maximizable: false, closable: false });
    const prevented = vi.fn();
    window.emit('close', { preventDefault: prevented });
    expect(prevented).toHaveBeenCalledOnce();
    expect(window.visible).toBe(true);
    expect(window.sent).not.toContain('inknote:runtime:closeRequested');
    shell.setModalWindowControls(false);
    expect(window).toMatchObject({ minimizable: true, maximizable: false, closable: true });
    shell.setModalWindowControls(true);
    expect(shell.confirmQuit()).toBe(true);
    expect(window).toMatchObject({ minimizable: true, maximizable: false, closable: true });
    expect(os.quit).toHaveBeenCalledOnce();
  } finally { shell.dispose(); }
});

test('changing language rebuilds the menu on the same tray', async () => {
  const window = new Window();
  const shell = createDesktopShell({ window: window as unknown as BrowserWindow, icon: {} as NativeImage, capture: async () => ({ ok: true, value: undefined }) });
  try {
    await setLanguage('en-US'); shell.refreshMenu();
    expect(os.trays).toHaveLength(1);
    const tray = os.trays[0] as TestTray;
    expect(tray.menu.map(item => item.label).filter(Boolean)).toEqual(['Open InkNote', 'Capture', 'Quit']);
    await setLanguage('zh-CN'); shell.refreshMenu();
    expect(tray.menu.map(item => item.label).filter(Boolean)).toEqual(['打开 InkNote', '截图', '退出']);
  } finally { await setLanguage('zh-CN'); shell.dispose(); }
});

test('closing keeps the desktop session resident, and tray open restores the same window', () => {
  const window = new Window();
  const shell = createDesktopShell({ window: window as unknown as BrowserWindow, icon: {} as NativeImage, capture: async () => ({ ok: true, value: undefined }) });
  try {
    const prevented = vi.fn(); window.emit('close', { preventDefault: prevented });
    expect(prevented).toHaveBeenCalled(); expect(window.visible).toBe(false);
    expect(window.sent).not.toContain('inknote:runtime:closeRequested'); expect(os.quit).not.toHaveBeenCalled();
    const tray = os.trays[0] as TestTray;
    expect(tray.menu.map(item => item.label).filter(Boolean)).toEqual(['打开 InkNote', '截图', '退出']);
    window.minimized = true; tray.emit('click');
    expect(window.visible).toBe(true); expect(window.minimized).toBe(false); expect(window.focused).toBe(true);
  } finally { shell.dispose(); }
});

test('a quit reservation blocks both screenshot shortcuts and tray capture until released or committed', async () => {
  const window = new Window();
  let captureActive = true;
  const capture = vi.fn(async () => ({ ok: true as const, value: undefined }));
  const shell = createDesktopShell({ window: window as unknown as BrowserWindow, icon: {} as NativeImage, captureActive: () => captureActive, capture });
  try {
    expect(shell.reserveQuit()).toBe(false);
    captureActive = false;
    expect(shell.reserveQuit()).toBe(true);
    os.shortcut!();
    const tray = os.trays[0] as TestTray;
    tray.menu.find(item => item.label === '截图')!.click!({} as never, undefined, {} as never);
    expect(capture).not.toHaveBeenCalled();
    shell.releaseQuit();
    os.shortcut!();
    expect(capture).toHaveBeenCalledOnce();
    expect(shell.reserveQuit()).toBe(true);
    expect(shell.confirmQuit()).toBe(true);
    expect(os.quit).toHaveBeenCalledOnce();
  } finally { shell.dispose(); }
});

test.each(['hidden', 'minimized', 'visible'])('tray and system exit leave the %s window untouched while checking whether it can quit', state => {
  const window = new Window();
  const shell = createDesktopShell({ window: window as unknown as BrowserWindow, icon: {} as NativeImage, capture: async () => ({ ok: true, value: undefined }) });
  try {
    if (state === 'hidden') window.hide();
    if (state === 'minimized') window.minimized = true;
    const tray = os.trays[0] as TestTray;
    tray.menu.find(item => item.label === '退出')!.click!({} as never, undefined, {} as never);
    expect(window.visible).toBe(state !== 'hidden'); expect(window.minimized).toBe(state === 'minimized'); expect(window.focused).toBe(false);
    expect(window.sent).toContain('inknote:runtime:closeRequested');
    expect(os.quit).not.toHaveBeenCalled(); expect(tray.destroyed).toBe(false);
    const prevented = vi.fn(); app.emit('before-quit', { preventDefault: prevented });
    expect(prevented).toHaveBeenCalled(); expect(shell.isQuitting()).toBe(false);
    expect(window.visible).toBe(state !== 'hidden'); expect(window.minimized).toBe(state === 'minimized'); expect(window.focused).toBe(false);
    shell.confirmQuit(); expect(os.quit).toHaveBeenCalledOnce(); expect(shell.isQuitting()).toBe(true);
    const afterConfirm = vi.fn(); window.emit('close', { preventDefault: afterConfirm }); app.emit('before-quit', { preventDefault: afterConfirm });
    expect(afterConfirm).not.toHaveBeenCalled();
    app.emit('will-quit'); expect(tray.destroyed).toBe(true);
  } finally { shell.dispose(); }
});

test('a shortcut conflict is reported, tray capture stays usable and retry can enable the shortcut', async () => {
  os.shortcutAvailable = false;
  const window = new Window(), captures: string[] = [];
  const shell = createDesktopShell({ window: window as unknown as BrowserWindow, icon: {} as NativeImage, capture: async trigger => { captures.push(trigger); return { ok: true, value: undefined }; } });
  try {
    expect(shell.getState()).toEqual({ trayAvailable: true, screenshotShortcutRegistered: false });
    const tray = os.trays[0] as TestTray;
    tray.menu.find(item => item.label === '截图')!.click!({} as never, undefined, {} as never);
    await Promise.resolve(); expect(captures).toEqual(['tray']);
    os.shortcutAvailable = true;
    expect(shell.retryScreenshotShortcut().screenshotShortcutRegistered).toBe(true);
    expect(window.sent).toContain('inknote:desktop:stateChanged');
    os.shortcut!(); await Promise.resolve(); expect(captures).toEqual(['tray', 'shortcut']);
  } finally { shell.dispose(); }
  expect(os.unregister).toHaveBeenCalledWith('Control+Alt+I');
});

test('when the tray is unavailable closing uses the guarded exit instead of hiding an unreachable window', () => {
  os.trayFails = true;
  const window = new Window();
  const shell = createDesktopShell({ window: window as unknown as BrowserWindow, icon: {} as NativeImage, capture: async () => ({ ok: true, value: undefined }) });
  try {
    window.emit('close', { preventDefault() {} });
    expect(shell.getState().trayAvailable).toBe(false); expect(window.visible).toBe(true);
    expect(window.sent).toContain('inknote:runtime:closeRequested'); expect(os.quit).not.toHaveBeenCalled();
  } finally { shell.dispose(); }
});

test('an unfinished capture blocks tray and confirmed exit until it is completed', () => {
  let active = true;
  const window = new Window();
  const shell = createDesktopShell({ window: window as unknown as BrowserWindow, icon: {} as NativeImage, captureActive: () => active, capture: async () => ({ ok: true, value: undefined }) });
  try {
    const tray = os.trays[0] as TestTray;
    tray.menu.find(item => item.label === '退出')!.click!({} as never, undefined, {} as never);
    expect(window.sent).not.toContain('inknote:runtime:closeRequested');
    expect(shell.confirmQuit()).toBe(false); expect(os.quit).not.toHaveBeenCalled(); expect(shell.isQuitting()).toBe(false);
    active = false; tray.menu.find(item => item.label === '退出')!.click!({} as never, undefined, {} as never);
    expect(window.sent).toContain('inknote:runtime:closeRequested');
    expect(shell.confirmQuit()).toBe(true); expect(os.quit).toHaveBeenCalledOnce();
  } finally { shell.dispose(); }
});

test('background capture failure opens the workbench and reports a clear error', async () => {
  const notice = vi.spyOn(dialog, 'showMessageBox').mockResolvedValue({ response: 0, checkboxChecked: false });
  const window = new Window();
  const shell = createDesktopShell({ window: window as unknown as BrowserWindow, icon: {} as NativeImage, capture: async () => { throw Error('capture unavailable'); } });
  try {
    window.hide(); os.shortcut!();
    await vi.waitFor(() => expect(notice).toHaveBeenCalled());
    expect(window.visible).toBe(true);
    const calls = notice.mock.calls as unknown as [BrowserWindow, { title: string; message: string }][];
    expect(calls[0][1]).toMatchObject({ title: '无法截图', message: '截图未能开始，请重试' });
  } finally { shell.dispose(); notice.mockRestore(); }
});

test('desktop automation mode keeps native tray and global shortcuts disabled', () => {
  const window = new Window();
  const shell = createDesktopShell({ enabled: false, window: window as unknown as BrowserWindow, icon: {} as NativeImage, capture: async () => ({ ok: true, value: undefined }) });
  try {
    expect(os.trays).toEqual([]); expect(os.shortcut).toBeUndefined();
    expect(shell.retryScreenshotShortcut()).toEqual({ trayAvailable: false, screenshotShortcutRegistered: false });
    window.emit('close', { preventDefault() {} }); expect(window.sent).toContain('inknote:runtime:closeRequested');
  } finally { shell.dispose(); }
});
