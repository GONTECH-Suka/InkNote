import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, protocol, safeStorage, session, shell, utilityProcess } from 'electron';
import type { IpcMainInvokeEvent, UtilityProcess } from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import writeFileAtomic from 'write-file-atomic';
import { commandSchemas, type Command } from '../shared/commands';
import type { NoteMenuAction, RuntimeState } from '../shared/bridge';
import type { AssetView, Result } from '../shared/contracts';
import { imageFileExtensions, imageMimeForPath, maxImageBytes } from '../shared/images';
import { folderImportConfirm, folderImportId } from '../shared/folder-import';
import { createCaptureWindow, type ServiceCommand } from './capture-window';
import { captureConfirmSchema, captureFinishSchema, captureIdSchema, captureContextSchema } from '../shared/capture';
import { imageHeaders, rendererOrigin } from './resource-policy';
import { serviceStartupCode } from '../shared/service-startup';
import { createEditorPreferences } from './preferences';
import { languageSchema, saveModeSchema } from '../shared/preferences';
import { t, setLanguage } from '../shared/i18n';
import { ModelError, modelConfigurationSchema } from '../shared/model';
import { createDesktopShell } from './desktop-shell';
import { createTerminalSession } from './terminal-session';
import { launchTerminal } from './terminal-process';
import { terminalInput, terminalResize, terminalSessionId, terminalStart } from '../shared/terminal';
import trayIcon from '../../resources/inknote-tray.png?asset';
import appIcon from '../../resources/inknote.png?asset';
import { isClearedWorkspacePath, workspaceIdentityFile } from '../service/storage/workspace-location';

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const testMode = process.env.INKNOTE_TEST_MODE === '1';
const option = (prefix: string) => process.argv.find(arg => arg.startsWith(prefix))?.slice(prefix.length);
if (testMode && option('--test-data=')) app.setPath('userData', option('--test-data=')!);
if (!app.requestSingleInstanceLock()) app.exit(0);
let window: BrowserWindow | null = null;
let worker: UtilityProcess | null = null;
let state: RuntimeState = { state: 'noLibrary', libraryEpoch: null };
let permitClose = false;
let root: string | null = null;
let restarts = 0;
let choosingLibrary = false;
let choosingImportFolder = false;
let folderImportWork: Promise<unknown> | undefined;
let serviceAttempt = 0;
let modelSettings: ReturnType<typeof createEditorPreferences> | null = null;
let captureWindows: ReturnType<typeof createCaptureWindow> | null = null;
let desktopShell: ReturnType<typeof createDesktopShell> | null = null;
const terminal = createTerminalSession();
const requests = new Map<string, { resolve: (result: unknown) => void; timer: ReturnType<typeof setTimeout> }>();
const capabilities = new Map<string, { epoch: string; windowId: number; assetId: string; expires: number }>();
const previewCapabilities = new Map<string, { epoch: string; windowId: number; previewId: string; imageId: string; expires: number }>();
const error = (code: string): Result<never> => ({ ok: false, error: { code, messageKey: code, actions: [] } });
const notify = () => { window?.webContents.send('inknote:runtime:stateChanged', state); };
async function startService(selectedRoot: string, { expectedExisting, beforeActivate, importSource, reuseClearedPath }: {
  expectedExisting?: boolean; beforeActivate?: () => Promise<void>; importSource?: string; reuseClearedPath?: boolean;
} = {}) {
  const contains = (base: string, path: string) => { const ref = relative(base, path); return !ref || ref !== '..' && !ref.startsWith(`..${sep}`) && !isAbsolute(ref); };
  if (contains(app.getPath('userData'), selectedRoot) || app.isPackaged && contains(dirname(app.getPath('exe')), selectedRoot)) throw Error('WORKSPACE_LOCATION_INVALID');
  const attempt = ++serviceAttempt;
  const epoch = randomUUID();
  const child = utilityProcess.fork(join(__dirname, 'service.js'), [selectedRoot, epoch, expectedExisting ? '1' : '0', join(app.getPath('userData'), 'storage'), importSource ?? '', reuseClearedPath ? '1' : '0'], { serviceName: 'InkNote local library', stdio: 'pipe' });
  child.stdout?.on('data', () => {});
  child.stderr?.on('data', chunk => { if (testMode) console.error('InkNote service:', String(chunk)); });
  let wasReady = false, activating = false, failed = false;
  await new Promise<void>((resolveReady, rejectReady) => {
    const fail = (cause: Error) => { failed = true; clearTimeout(timer); if (worker !== child) child.kill(); rejectReady(cause); };
    const timer = setTimeout(() => fail(new Error('SERVICE_START_TIMEOUT')), 300_000);
    child.on('message', message => {
      if (message.epoch !== epoch || failed) return;
      if (message.type === 'startupFailed') { fail(new Error(serviceStartupCode(message.error))); return; }
      if (message.type === 'workspaceUnavailable') {
        const code = serviceStartupCode(message.error, 'WORKSPACE_DISCONNECTED');
        if (worker !== child) { fail(new Error(code)); return; }
        worker = null;
        state = { state: 'unavailable', libraryEpoch: null, errorCode: code };
        capabilities.clear(); previewCapabilities.clear();
        for (const pending of requests.values()) { clearTimeout(pending.timer); pending.resolve(error(code)); }
        requests.clear();
        notify(); disposeTerminal(); void captureWindows?.cancelIfStale();
        child.kill();
        return;
      }
      if (message.type === 'ready') {
        if (activating) return; activating = true; clearTimeout(timer);
        void (async () => {
          try {
            if (attempt !== serviceAttempt) throw new Error('SERVICE_START_SUPERSEDED');
            await beforeActivate?.(); if (failed || attempt !== serviceAttempt) throw new Error('SERVICE_EXITED');
            if (beforeActivate) disposeTerminal();
            const previous = worker; worker = child; root = selectedRoot; wasReady = true; clearTimeout(timer);
            capabilities.clear(); previewCapabilities.clear();
            for (const pending of requests.values()) { clearTimeout(pending.timer); pending.resolve(error('LIBRARY_EPOCH_CHANGED')); } requests.clear();
            state = { state: 'ready', libraryEpoch: epoch, libraryPath: selectedRoot, ...(beforeActivate ? { workspaceChanged: true } : {}) };
            notify(); previous?.kill(); resolveReady();
          } catch (cause) { fail(cause as Error); }
        })(); return;
      }
      if (worker !== child) return;
      if (message.type === 'notesChanged') {
        if (message.epoch === state.libraryEpoch && Array.isArray(message.noteIds)) window?.webContents.send('inknote:notes:changed', { epoch: message.epoch, noteIds: message.noteIds });
        return;
      }
      if (message.type === 'folderImportProgress') {
        if (requests.has(message.requestId)) window?.webContents.send('inknote:runtime:folderImportProgress', { epoch, progress: message.progress });
        return;
      }
      if (message.type === 'modelRuntimeRequest') {
        void (async () => {
          try {
            if (!modelSettings) throw new ModelError('MODEL_CONFIGURATION_UNAVAILABLE');
            const api = modelSettings.modelRuntime;
            const value = message.action === 'getConfiguration' ? await api.getConfiguration() : message.action === 'getRequestConfig' ? await api.getRequestConfig(message.payload.revision) :
              message.action === 'recordTestResult' ? await api.recordTestResult(message.payload.revision, message.payload.kind, message.payload.result) : (() => { throw new ModelError('INVALID_COMMAND'); })();
            if (worker === child) child.postMessage({ type: 'modelRuntimeReply', epoch, rpcId: message.rpcId, result: { ok: true, value } });
          } catch (cause) { if (worker === child) child.postMessage({ type: 'modelRuntimeReply', epoch, rpcId: message.rpcId, result: error(cause instanceof ModelError ? cause.message : 'MODEL_CONFIGURATION_UNAVAILABLE') }); }
        })(); return;
      }
      const pending = requests.get(message.requestId);
      if (pending) { clearTimeout(pending.timer); requests.delete(message.requestId); pending.resolve(message.result); }
    });
    child.once('exit', () => {
      failed = true; clearTimeout(timer); if (!activating || wasReady) rejectReady(new Error('SERVICE_EXITED'));
      if (worker !== child) return;
      worker = null;
      state = { state: 'unavailable', libraryEpoch: null, errorCode: state.errorCode ?? 'SERVICE_EXITED' };
      for (const pending of requests.values()) { clearTimeout(pending.timer); pending.resolve(error('SERVICE_UNAVAILABLE')); }
      requests.clear(); notify(); void captureWindows?.cancelIfStale();
      if (wasReady && restarts++ === 0 && root && !permitClose && !desktopShell?.isQuitting() && !choosingLibrary) void startService(root, { expectedExisting: true }).catch(cause => {
        if (worker) return;
        state = { state: 'unavailable', libraryEpoch: null, errorCode: serviceStartupCode(cause) }; notify();
      });
    });
  });
}
function authorize(event: IpcMainInvokeEvent, allowCapture = false) {
  if (allowCapture && captureWindows?.isOwner(event)) return;
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('UNAUTHORIZED_WINDOW');
}
function disposeTerminal() { terminal.stopAll(); }
function sendCommand(command: ServiceCommand, payload: unknown, ownerId = window?.webContents.id): Promise<unknown> {
  if (!worker || !state.libraryEpoch || !window) return Promise.resolve(error('SERVICE_UNAVAILABLE'));
  const requestId = randomUUID();
  return new Promise(resolveResponse => {
    const timeout = command === 'backupWorkspace' ? 600_000 : command === 'prepareFolderImport' || command === 'confirmFolderImport' ? 1_800_000 : 30_000;
    const timer = setTimeout(() => { requests.delete(requestId); resolveResponse(error('COMMAND_RESULT_UNKNOWN')); }, timeout);
    requests.set(requestId, { resolve: resolveResponse, timer });
    worker!.postMessage({ requestId, epoch: state.libraryEpoch, owner: String(ownerId), command, payload });
  });
}
async function runFolderImport(command: 'prepareFolderImport' | 'confirmFolderImport', payload: unknown, owner: number) {
  const work = sendCommand(command, payload, owner);
  folderImportWork = work;
  try { return await work; } finally { if (folderImportWork === work) folderImportWork = undefined; }
}
async function finishFolderImport(cancel: boolean) {
  if (!worker || !folderImportWork && !cancel) return;
  if (cancel) await sendCommand('cancelFolderImport', null);
  await folderImportWork;
}
async function boot() {
await app.whenReady();
const preferences = createEditorPreferences(app.getPath('userData'), { protection: {
  available: () => safeStorage.isAsyncEncryptionAvailable(), encrypt: text => safeStorage.encryptStringAsync(text), decrypt: bytes => safeStorage.decryptStringAsync(bytes),
} }); modelSettings = preferences;
const storedLanguage = await preferences.getLanguage();
if (storedLanguage.ok) await setLanguage(storedLanguage.value);
ipcMain.handle('inknote:terminal:start', async (event, epoch: unknown, payload: unknown): Promise<Result<void>> => {
  authorize(event);
  const parsed = terminalStart.safeParse(payload);
  if (!parsed.success) return error('INVALID_COMMAND');
  const workspace = root, sender = event.sender, frame = event.senderFrame;
  const current = () => Boolean(workspace && !choosingLibrary && state.state === 'ready' && state.libraryEpoch === epoch &&
    !sender.isDestroyed() && frame && sender.mainFrame === frame);
  if (!workspace || !current()) return error('LIBRARY_EPOCH_CHANGED');
  const { id, noteId, cols, rows } = parsed.data;
  try {
    await terminal.start(id, async signal => {
      const location = noteId ? await sendCommand('locateNoteFile', { noteId }, sender.id) as Result<{ path: string }> : undefined;
      const cwd = location?.ok ? dirname(location.value.path) : workspace;
      if (signal.aborted || !current()) throw new Error('LIBRARY_EPOCH_CHANGED');
      return launchTerminal(join(__dirname, 'terminal-worker.js'), cwd, cols, rows, signal);
    }, message => { if (!sender.isDestroyed() && sender.mainFrame === frame) sender.send('inknote:terminal:event', message); });
    return { ok: true, value: undefined };
  } catch (cause) {
    const code = cause instanceof Error ? cause.message : '';
    return error(['TERMINAL_ACTIVE', 'LIBRARY_EPOCH_CHANGED'].includes(code) ? code : 'TERMINAL_START_FAILED');
  }
});
ipcMain.handle('inknote:terminal:write', (event, payload: unknown): Result<void> => {
  authorize(event);
  const input = terminalInput.safeParse(payload);
  if (!input.success) return error('INVALID_COMMAND');
  try { terminal.write(input.data.id, input.data.data); return { ok: true, value: undefined }; }
  catch { return error('TERMINAL_IO_FAILED'); }
});
ipcMain.handle('inknote:terminal:resize', (event, payload: unknown): Result<void> => {
  authorize(event);
  const input = terminalResize.safeParse(payload);
  if (!input.success) return error('INVALID_COMMAND');
  try { terminal.resize(input.data.id, input.data.cols, input.data.rows); return { ok: true, value: undefined }; }
  catch { return error('TERMINAL_IO_FAILED'); }
});
ipcMain.handle('inknote:terminal:stop', (event, id: unknown): Result<void> => {
  authorize(event);
  const input = terminalSessionId.safeParse(id);
  if (!input.success) return error('INVALID_COMMAND');
  try { terminal.stop(input.data); return { ok: true, value: undefined }; }
  catch { return error('TERMINAL_IO_FAILED'); }
});
ipcMain.handle('inknote:preferences:getLanguage', event => { authorize(event, true); return preferences.getLanguage(); });
ipcMain.handle('inknote:preferences:setLanguage', async (event, input) => {
  authorize(event);
  const parsed = languageSchema.safeParse(input);
  if (!parsed.success) return error('INVALID_PREFERENCES');
  const result = await preferences.setLanguage(parsed.data);
  if (result.ok) {
    await setLanguage(result.value);
    desktopShell?.refreshMenu();
    for (const target of BrowserWindow.getAllWindows()) target.webContents.send('inknote:preferences:languageChanged', result.value);
  }
  return result;
});
ipcMain.handle('inknote:model:getConfiguration', event => { authorize(event); return preferences.model.getConfiguration(); });
ipcMain.handle('inknote:model:configure', (event, input) => { authorize(event); const parsed = modelConfigurationSchema.safeParse(input); return parsed.success ? preferences.model.configure(parsed.data) : error('INVALID_MODEL_CONFIGURATION'); });
ipcMain.handle('inknote:model:listModels', (event, input) => { authorize(event); return preferences.model.listModels(input); });
ipcMain.handle('inknote:preferences:get', event => { authorize(event); return preferences.get(); });
ipcMain.handle('inknote:preferences:setSaveMode', (event, input) => {
  authorize(event); const mode = saveModeSchema.safeParse(input?.saveMode);
  if (!mode.success || typeof input !== 'object' || Object.keys(input).length !== 1) return error('INVALID_PREFERENCES');
  return preferences.setSaveMode({ saveMode: mode.data });
});
const partition = session.fromPartition('persist:inknote');
const capturePartition = session.fromPartition('inknote-capture');
const devUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
const devOrigin = devUrl ? rendererOrigin(devUrl) : null;
const uiRoot = await realpath(join(__dirname, '../renderer'));
for (const [resourceSession, role] of [[partition, 'workbench'], [capturePartition, 'capture']] as const) {
resourceSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
resourceSession.setPermissionCheckHandler(() => false);
resourceSession.on('will-download', event => event.preventDefault());
resourceSession.webRequest.onBeforeRequest((details, callback) => {
  const url = new URL(details.url);
  callback({ cancel: !(url.protocol === 'app:' && url.host === 'inknote') &&
    !(devOrigin && (url.origin === devOrigin || url.origin === devOrigin.replace('http:', 'ws:'))) });
});
await resourceSession.protocol.handle('app', async request => {
  try {
    const url = new URL(request.url);
    if (url.host === 'inknote' && request.method === 'GET' && url.pathname.startsWith('/capture/')) {
      return role === 'capture' && captureWindows?.resource(url) || new Response('', { status: 403 });
    }
    if (url.host === 'inknote' && request.method === 'GET' && url.pathname.startsWith('/previews/')) {
      const token = url.searchParams.get('cap') ?? '';
      const cap = previewCapabilities.get(token);
      if (role !== 'workbench' || !cap || cap.epoch !== state.libraryEpoch || cap.expires < Date.now() || !window || cap.windowId !== window.webContents.id || url.pathname !== `/previews/${cap.previewId}/${cap.imageId}`) return new Response('', { status: 403 });
      const image = await sendCommand('readPreviewImage', { previewId: cap.previewId, imageId: cap.imageId }, cap.windowId) as Result<{ bytes: Uint8Array; mime: string }>;
      if (previewCapabilities.get(token) !== cap || cap.epoch !== state.libraryEpoch || cap.expires < Date.now()) return new Response('', { status: 403 });
      return image.ok ? new Response(new Uint8Array(image.value.bytes), { headers: imageHeaders(image.value.mime, devOrigin) }) : new Response('', { status: 404 });
    }
    if (url.host === 'inknote' && request.method === 'GET' && url.pathname.startsWith('/assets/')) {
      const assetId = url.pathname.slice(8);
      const token = url.searchParams.get('cap') ?? '';
      const cap = capabilities.get(token);
      const hasOwner = (id: number) => role === 'capture' ? captureWindows?.isOwnerId(id) && captureWindows.isAssetAllowed(assetId) : window?.webContents.id === id;
      if (!cap || cap.assetId !== assetId || cap.epoch !== state.libraryEpoch || cap.expires < Date.now() || !hasOwner(cap.windowId)) return new Response('', { status: 403 });
      const response = await sendCommand('readAsset', { assetId }, cap.windowId) as Result<{ bytes: Uint8Array; mime: string }>;
      if (capabilities.get(token) !== cap || cap.epoch !== state.libraryEpoch || cap.expires < Date.now() || !hasOwner(cap.windowId)) return new Response('', { status: 403 });
      if (!response.ok) return new Response('', { status: 404 });
      return new Response(new Uint8Array(response.value.bytes), { headers: imageHeaders(response.value.mime, devOrigin) });
    }
    if (url.host !== 'inknote' || request.method !== 'GET' || !url.pathname.startsWith('/ui/')) return new Response('', { status: 403 });
    const path = await realpath(resolve(uiRoot, decodeURIComponent(url.pathname.slice(4)) || 'index.html'));
    const rel = relative(uiRoot, path);
    if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) return new Response('', { status: 403 });
    const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' }[extname(path)];
    if (!mime) return new Response('', { status: 403 });
    return new Response(new Uint8Array(await readFile(path)), { headers: {
      'Content-Type': mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; font-src 'self'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'",
    } });
  } catch { return new Response('', { status: 404 }); }
});
}
ipcMain.handle('inknote:runtime:getState', event => { authorize(event, true); return state; });
ipcMain.handle('inknote:runtime:showNoteMenu', async (event, epoch: unknown, input: unknown): Promise<Result<NoteMenuAction>> => {
  authorize(event);
  const owner = window!;
  const parsed = commandSchemas['notes.read'].safeParse(input);
  const workspaceCurrent = () => window === owner && !owner.isDestroyed() && state.state === 'ready' && state.libraryEpoch === epoch;
  if (!parsed.success) return error('INVALID_COMMAND');
  if (!workspaceCurrent()) return error('LIBRARY_EPOCH_CHANGED');
  const action = await new Promise<NoteMenuAction | 'reveal'>(resolve => {
    let selected: NoteMenuAction | 'reveal' = 'dismissed';
    const menu = Menu.buildFromTemplate([
      { label: t('在资源管理器中显示'), click: () => { selected = 'reveal'; } },
      { type: 'separator' },
      { label: t('设置笔记集'), click: () => { selected = 'collections'; } },
    ]);
    menu.popup({ window: owner, callback: () => resolve(selected) });
  });
  if (action === 'dismissed') return { ok: true, value: action };
  if (!workspaceCurrent()) return error('LIBRARY_EPOCH_CHANGED');
  if (action === 'collections') return { ok: true, value: action };
  const location = await sendCommand('locateNoteFile', parsed.data, event.sender.id) as Result<{ path: string }>;
  if (!workspaceCurrent()) return error('LIBRARY_EPOCH_CHANGED');
  if (!location.ok) return location.error.code === 'NOTE_FILE_MISSING' ? error('NOTE_LOCATION_MISSING') : location;
  try { shell.showItemInFolder(location.value.path); }
  catch { return error('NOTE_LOCATION_UNAVAILABLE'); }
  return { ok: true, value: 'dismissed' };
});
ipcMain.handle('inknote:desktop:getState', event => { authorize(event); return desktopShell!.getState(); });
ipcMain.handle('inknote:desktop:showWindow', event => { authorize(event); desktopShell?.showWindow(); });
ipcMain.handle('inknote:desktop:setModalWindowControls', (event, locked: unknown) => {
  authorize(event);
  if (typeof locked === 'boolean') desktopShell?.setModalWindowControls(locked);
});
ipcMain.handle('inknote:desktop:retryScreenshotShortcut', event => { authorize(event); return desktopShell!.retryScreenshotShortcut(); });
ipcMain.handle('inknote:runtime:chooseLibrary', async event => {
  authorize(event);
  if (choosingLibrary || choosingImportFolder || captureWindows?.isActive()) return error('CAPTURE_BUSY');
  choosingLibrary = true;
  const previousRoot = root; let settingsTouched = false;
  try {
    await finishFolderImport(true);
    const picked = await dialog.showOpenDialog(window!, { title: root ? t('更换 InkNote 工作区') : t('选择 InkNote 本地笔记库目录'), properties: ['openDirectory', 'createDirectory'] });
    if (picked.canceled || !picked.filePaths.length) return error('CANCELLED');
    const selectedRoot = await realpath(picked.filePaths[0]);
    if (root && state.state === 'ready' && !relative(root, selectedRoot)) {
      try { await stat(join(selectedRoot, workspaceIdentityFile)); return { ok: true, value: state }; }
      catch (cause) { if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause; }
    }
    const beforeActivate = async () => {
      await mkdir(app.getPath('userData'), { recursive: true });
      settingsTouched = true;
      await writeFileAtomic(join(app.getPath('userData'), 'library.json'), JSON.stringify({ selectedRoot }), { fsync: true });
    };
    try { await startService(selectedRoot, { beforeActivate }); }
    catch (cause) {
      if (serviceStartupCode(cause) !== 'WORKSPACE_IDENTITY_MISSING' || !await isClearedWorkspacePath(selectedRoot)) throw cause;
      if (worker && root && !relative(root, selectedRoot)) {
        const previous = worker;
        worker = null;
        await new Promise<void>(resolveExit => { previous.once('exit', () => resolveExit()); previous.kill(); });
      }
      await startService(selectedRoot, { beforeActivate, reuseClearedPath: true });
    }
    restarts = 0;
    return { ok: true, value: state };
  } catch (cause) {
    const code = serviceStartupCode(cause);
    if (settingsTouched && previousRoot && root === previousRoot) try {
      await writeFileAtomic(join(app.getPath('userData'), 'library.json'), JSON.stringify({ selectedRoot: previousRoot }), { fsync: true });
    } catch { return error('PREFERENCES_UNAVAILABLE'); }
    if ((!worker || state.state !== 'ready') && state.errorCode !== 'WORKSPACE_DISCONNECTED') { state = { state: 'unavailable', libraryEpoch: null, errorCode: code }; notify(); }
    return error(code);
  } finally { choosingLibrary = false; }
});
ipcMain.handle('inknote:runtime:backupLibrary', async event => {
  authorize(event);
  if (choosingLibrary || choosingImportFolder || captureWindows?.isActive()) return error('WORKSPACE_BUSY');
  if (!root || state.state !== 'ready') return error('SERVICE_UNAVAILABLE');
  choosingLibrary = true;
  try {
    await finishFolderImport(false);
    const selected = await dialog.showSaveDialog(window!, { title: t('备份当前工作区'), defaultPath: `InkNote-${new Date().toISOString().slice(0,10)}.inknote`, filters: [{ name: t('InkNote 工作区备份'), extensions: ['inknote'] }] });
    if (selected.canceled || !selected.filePath) return error('CANCELLED');
    return await sendCommand('backupWorkspace', { destination: selected.filePath });
  } catch { return error('BACKUP_FAILED'); }
  finally { choosingLibrary = false; }
});
ipcMain.handle('inknote:runtime:chooseImportFolder', async (event, epoch: unknown) => {
  authorize(event);
  if (!root || state.state !== 'ready' || state.libraryEpoch !== epoch) return error('LIBRARY_EPOCH_CHANGED');
  if (choosingLibrary || choosingImportFolder || folderImportWork || captureWindows?.isActive()) return error('WORKSPACE_BUSY');
  choosingImportFolder = true;
  try {
    const picked = await dialog.showOpenDialog(window!, { title: t('选择笔记来源文件夹'), properties: ['openDirectory'] });
    if (picked.canceled || !picked.filePaths.length) return error('CANCELLED');
    if (state.libraryEpoch !== epoch || event.sender.isDestroyed() || event.sender.mainFrame !== event.senderFrame) return error('LIBRARY_EPOCH_CHANGED');
    const selected = resolve(picked.filePaths[0]);
    const within = (base: string) => { const ref = relative(base, selected); return ref !== '..' && !ref.startsWith(`..${sep}`) && !isAbsolute(ref); };
    if (within(app.getPath('userData')) || app.isPackaged && within(dirname(app.getPath('exe')))) return error('FOLDER_IMPORT_SOURCE_INVALID');
    choosingImportFolder = false;
    return await runFolderImport('prepareFolderImport', selected, event.sender.id);
  } catch { return error('FOLDER_IMPORT_SOURCE_UNREADABLE'); }
  finally { choosingImportFolder = false; }
});
ipcMain.handle('inknote:runtime:confirmFolderImport', (event, epoch: unknown, payload: unknown) => {
  authorize(event);
  const input = folderImportConfirm.safeParse(payload);
  if (!input.success) return error('INVALID_COMMAND');
  if (state.state !== 'ready' || state.libraryEpoch !== epoch) return error('LIBRARY_EPOCH_CHANGED');
  if (choosingLibrary || choosingImportFolder || folderImportWork) return error('WORKSPACE_BUSY');
  return runFolderImport('confirmFolderImport', input.data, event.sender.id);
});
ipcMain.handle('inknote:runtime:cancelFolderImport', async (event, epoch: unknown, id: unknown, wait: unknown) => {
  authorize(event);
  const input = folderImportId.optional().safeParse(id);
  if (!input.success) return error('INVALID_COMMAND');
  if (state.state !== 'ready' || state.libraryEpoch !== epoch) return error('LIBRARY_EPOCH_CHANGED');
  if (wait === true && input.data === undefined) {
    if (choosingImportFolder) return error('WORKSPACE_BUSY');
    await finishFolderImport(true);
    return { ok: true, value: undefined };
  }
  return sendCommand('cancelFolderImport', input.data ?? null, event.sender.id);
});
ipcMain.handle('inknote:runtime:chooseNoteFile', async event => {
  authorize(event); const selectedRoot = root, epoch = state.libraryEpoch;
  if (!selectedRoot || state.state !== 'ready') return error('SERVICE_UNAVAILABLE');
  const selected = await dialog.showOpenDialog(window!, { title: t('选择改名或移动后的笔记'), defaultPath: join(selectedRoot, 'notes'), properties: ['openFile'], filters: [{ name: 'Markdown', extensions: ['md'] }] });
  if (selected.canceled || !selected.filePaths.length) return error('CANCELLED');
  if (epoch !== state.libraryEpoch) return error('LIBRARY_EPOCH_CHANGED');
  const target = await realpath(selected.filePaths[0]);
  const ref = relative(selectedRoot, target).split(sep).join('/');
  if (isAbsolute(ref) || ref.startsWith('../') || !/^(?:notes\/.+\/|notes\/)?[^/]+\.md$/i.test(ref)) return error('NOTE_FILE_OUTSIDE_WORKSPACE');
  return { ok: true, value: { relativePath: ref } };
});
ipcMain.handle('inknote:runtime:chooseWorkspaceImage', async event => {
  authorize(event); const selectedRoot = root, epoch = state.libraryEpoch;
  if (!selectedRoot || state.state !== 'ready') return error('SERVICE_UNAVAILABLE');
  const selected = await dialog.showOpenDialog(window!, { title: t('选择工作区图片'), defaultPath: join(selectedRoot, 'assets'),
    properties: ['openFile'], filters: [{ name: t('图片'), extensions: imageFileExtensions }] });
  if (selected.canceled || !selected.filePaths.length) return error('CANCELLED');
  try {
    const path = await realpath(selected.filePaths[0]);
    const ref = relative(selectedRoot, path).split(sep).join('/');
    if (epoch !== state.libraryEpoch) return error('LIBRARY_EPOCH_CHANGED');
    if (!/^assets\//i.test(ref) || !imageMimeForPath(ref)) return error('IMAGE_OUTSIDE_WORKSPACE');
    return { ok: true, value: { relativePath: ref } };
  } catch { return error('IMAGE_MISSING'); }
});
ipcMain.handle('inknote:runtime:importLibrary', async event => {
  authorize(event);
  if (choosingLibrary || choosingImportFolder || captureWindows?.isActive()) return error('WORKSPACE_BUSY');
  choosingLibrary = true;
  const previousRoot = root; let settingsTouched = false;
  try {
    await finishFolderImport(true);
    const source = await dialog.showOpenDialog(window!, { title: t('选择工作区备份'), properties: ['openFile'], filters: [{ name: t('InkNote 工作区备份'), extensions: ['inknote'] }] });
    if (source.canceled || !source.filePaths.length) return error('CANCELLED');
    const target = await dialog.showOpenDialog(window!, { title: t('选择一个新的空文件夹'), properties: ['openDirectory', 'createDirectory'] });
    if (target.canceled || !target.filePaths.length) return error('CANCELLED');
    const selectedRoot = await realpath(target.filePaths[0]);
    await startService(selectedRoot, { importSource: source.filePaths[0], beforeActivate: async () => {
      await mkdir(app.getPath('userData'), { recursive: true }); settingsTouched = true;
      await writeFileAtomic(join(app.getPath('userData'), 'library.json'), JSON.stringify({ selectedRoot }), { fsync: true });
    } });
    restarts = 0; return { ok: true, value: state };
  } catch (cause) {
    if (settingsTouched && previousRoot && root === previousRoot) try {
      await writeFileAtomic(join(app.getPath('userData'), 'library.json'), JSON.stringify({ selectedRoot: previousRoot }), { fsync: true });
    } catch { return error('PREFERENCES_UNAVAILABLE'); }
    return error(serviceStartupCode(cause, 'BACKUP_INVALID'));
  } finally { choosingLibrary = false; }
});
ipcMain.handle('inknote:runtime:copyText', (event, text) => { authorize(event); if (typeof text !== 'string' || text.length > 2_000_000) throw new Error('INVALID_TEXT'); return clipboard.writeText(text); });
ipcMain.handle('inknote:runtime:importImageFile', async (event, input) => {
  authorize(event);
  const parsed = captureContextSchema.safeParse(input ?? {});
  if (!parsed.success) return error('INVALID_COMMAND');
  if (state.state !== 'ready' || !state.libraryEpoch) return error('SERVICE_UNAVAILABLE');
  const epoch = state.libraryEpoch;
  const selected = await dialog.showOpenDialog(window!, { title: t('导入图片'), properties: ['openFile'],
    filters: [{ name: t('图片'), extensions: imageFileExtensions }] });
  const source = selected.filePaths[0];
  if (selected.canceled || !source) return error('CANCELLED');
  const fileName = basename(source);
  if (!imageMimeForPath(fileName)) return error('IMAGE_FORMAT_UNSUPPORTED');
  let bytes: Buffer;
  try {
    const handle = await open(source, 'r');
    try {
      const before = await handle.stat();
      if (!before.isFile()) return error('IMAGE_UNREADABLE');
      if (before.size > maxImageBytes) return error('IMAGE_TOO_LARGE');
      bytes = Buffer.alloc(before.size);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) return error('IMAGE_UNREADABLE');
        offset += bytesRead;
      }
      const after = await handle.stat();
      if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) return error('IMAGE_UNREADABLE');
    } finally { await handle.close(); }
  } catch { return error('IMAGE_UNREADABLE'); }
  if (state.libraryEpoch !== epoch || state.state !== 'ready') return error('LIBRARY_EPOCH_CHANGED');
  return sendCommand('importCaptured', { importId: randomUUID(), bytes, fileName, importKind: 'file', ...parsed.data });
});
ipcMain.handle('inknote:runtime:importClipboard', async (event, input) => {
  authorize(event);
  const parsed = captureContextSchema.safeParse(input ?? {}); if (!parsed.success) return error('INVALID_COMMAND');
  if (state.state !== 'ready' || !state.libraryEpoch) return error('SERVICE_UNAVAILABLE');
  const startingEpoch = state.libraryEpoch;
  const items = await clipboard.read();
  const item = items.find(entry => entry.types.includes('image/png') || entry.types.includes('image/jpeg'));
  if (!item) return error('CLIPBOARD_IMAGE_EMPTY');
  const blob = await item.getType(item.types.includes('image/png') ? 'image/png' : 'image/jpeg');
  if (blob.size > maxImageBytes) return error('IMAGE_TOO_LARGE');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (state.libraryEpoch !== startingEpoch || state.state !== 'ready') return error('LIBRARY_EPOCH_CHANGED');
  return sendCommand('importCaptured', { importId: randomUUID(), bytes, importKind: 'clipboard', ...parsed.data });
});
ipcMain.handle('inknote:runtime:getAssetUrl', async (event, assetId) => {
  authorize(event, true);
  if (typeof assetId !== 'string' || !/^[a-f0-9-]{36}$/.test(assetId)) return error('INVALID_ASSET');
  if (captureWindows?.isOwner(event) && !captureWindows.isAssetAllowed(assetId)) return error('UNAUTHORIZED_ASSET');
  const response = await sendCommand('inspectAsset', { assetId }) as Result<AssetView>;
  if (!response.ok || response.value.availability !== 'ready') return error('IMAGE_NOT_READY');
  for (const [token, cap] of capabilities) if (cap.expires < Date.now()) capabilities.delete(token);
  const cap = randomUUID();
  capabilities.set(cap, { epoch: state.libraryEpoch!, windowId: event.sender.id, assetId, expires: Date.now() + 300_000 });
  return { ok: true, value: { url: `app://inknote/assets/${assetId}?cap=${cap}` } };
});
ipcMain.handle('inknote:runtime:getGenerationImageUrl', async (event, input) => {
  authorize(event); if (!input || typeof input.previewId !== 'string' || !/^[a-f0-9-]{36}$/.test(input.previewId) || typeof input.imageId !== 'string' || !/^image_[1-9][0-9]{0,4}$/.test(input.imageId)) return error('INVALID_ASSET');
  const image = await sendCommand('readPreviewImage', input, event.sender.id) as Result<unknown>; if (!image.ok) return image;
  for (const [id, cap] of previewCapabilities) if (cap.expires < Date.now()) previewCapabilities.delete(id);
  const cap = randomUUID(); previewCapabilities.set(cap, { epoch: state.libraryEpoch!, windowId: event.sender.id, previewId: input.previewId, imageId: input.imageId, expires: Date.now() + 300000 });
  return { ok: true, value: { url: `app://inknote/previews/${input.previewId}/${input.imageId}?cap=${cap}` } };
});
ipcMain.handle('inknote:runtime:reserveClose', async event => {
  authorize(event);
  await finishFolderImport(true);
  return desktopShell?.reserveQuit() ?? false;
});
ipcMain.handle('inknote:runtime:releaseClose', event => { authorize(event); desktopShell?.releaseQuit(); });
ipcMain.handle('inknote:runtime:confirmClose', async event => {
  authorize(event);
  if (!desktopShell?.isQuitPending()) await finishFolderImport(true);
  return desktopShell?.confirmQuit() ?? false;
});
ipcMain.handle('inknote:command', async (event, message) => {
  authorize(event, true);
  if (!message || message.epoch !== state.libraryEpoch || state.state !== 'ready') return error('LIBRARY_EPOCH_CHANGED');
  const command = message.command as Command;
  if (!Object.hasOwn(commandSchemas, command)) return error('INVALID_COMMAND');
  if (command === 'images.previewSvg' || command === 'images.saveSvg') {
    if (typeof message.payload?.source !== 'string' || Buffer.byteLength(message.payload.source) > maxImageBytes) return error('IMAGE_TOO_LARGE');
  } else if (Buffer.byteLength(JSON.stringify(message.payload) ?? '') > (command === 'drafts.save' ? 2_097_152 : 1_048_576)) return error('PAYLOAD_TOO_LARGE');
  const parsed = commandSchemas[command].safeParse(message.payload);
  if (!parsed.success) return error('INVALID_COMMAND');
  const fromCapture = captureWindows?.isOwner(event);
  if (fromCapture && !captureWindows?.allowCommand(command, parsed.data)) return error('UNAUTHORIZED_COMMAND');
  const result = await sendCommand(command, parsed.data, event.sender.id);
  if (fromCapture && command === 'images.prepareOutput') {
    const prepared = result as Result<{ kind: string; asset?: AssetView }>;
    if (prepared.ok && prepared.value.kind === 'ready' && prepared.value.asset) captureWindows?.trackAsset(prepared.value.asset.assetId);
  }
  return result;
});
ipcMain.handle('inknote:images:completeOutput', async (event, message) => {
  authorize(event, true);
  if (captureWindows?.isOwner(event) && captureWindows.isCancelling()) return error('CAPTURE_SESSION_INVALID');
  if (!message || message.epoch !== state.libraryEpoch || state.state !== 'ready') return error('LIBRARY_EPOCH_CHANGED');
  if (typeof message.ticketId !== 'string' || !/^[a-f0-9-]{36}$/.test(message.ticketId) ||
      !(message.bytes instanceof Uint8Array) || message.bytes.byteLength > 20 * 1024 * 1024) return error('INVALID_OUTPUT');
  const result = await sendCommand('completeImageOutput', { ticketId: message.ticketId, bytes: message.bytes }, event.sender.id) as Result<AssetView>;
  if (captureWindows?.isOwner(event) && result.ok) captureWindows.trackAsset(result.value.assetId);
  return result;
});
ipcMain.handle('inknote:capture:begin', (event, input) => { authorize(event); const parsed = captureContextSchema.safeParse(input ?? {}); if (!parsed.success) return error('INVALID_COMMAND'); return choosingLibrary || desktopShell?.isQuitPending() ? error('CAPTURE_BUSY') : captureWindows?.begin('workbench', parsed.data.materialCollectionId) ?? error('CAPTURE_NOT_READY'); });
ipcMain.handle('inknote:capture:getSession', event => captureWindows?.getSession(event) ?? error('CAPTURE_NOT_READY'));
ipcMain.handle('inknote:capture:confirm', (event, input) => {
  const parsed = captureConfirmSchema.safeParse(input);
  return parsed.success ? captureWindows?.confirm(event, parsed.data) ?? error('CAPTURE_NOT_READY') : error('INVALID_SELECTION');
});
ipcMain.handle('inknote:capture:cancel', (event, input) => {
  const parsed = captureIdSchema.safeParse(input);
  return parsed.success ? captureWindows?.cancel(event, parsed.data) ?? error('CAPTURE_NOT_READY') : error('INVALID_CAPTURE');
});
ipcMain.handle('inknote:capture:finish', (event, input) => {
  const parsed = captureFinishSchema.safeParse(input);
  return parsed.success ? captureWindows?.finish(event, parsed.data) ?? error('CAPTURE_NOT_READY') : error('INVALID_CAPTURE');
});
let reopeningWorkspace = false;
try {
  const saved = testMode && option('--test-library=') ? { selectedRoot: option('--test-library=')! } :
    JSON.parse(await readFile(join(app.getPath('userData'), 'library.json'), 'utf8')) as { selectedRoot: string };
  if (typeof saved.selectedRoot !== 'string') throw new Error('INVALID_LIBRARY_SETTING');
  reopeningWorkspace = true;
  await startService(saved.selectedRoot, { expectedExisting: !testMode });
} catch (cause) {
  if (reopeningWorkspace || (cause as NodeJS.ErrnoException).code !== 'ENOENT') state = { state: 'unavailable', libraryEpoch: null, errorCode: serviceStartupCode(cause) };
}
window = new BrowserWindow({ width: 1280, height: 860, minWidth: 940, minHeight: 640,
  icon: nativeImage.createFromPath(appIcon),
  title: 'InkNote', backgroundColor: '#f7f5ef', show: !testMode,
  ...(process.platform === 'win32' ? {
    titleBarStyle: 'hidden',
    titleBarOverlay: { height: 40, color: '#eceee5', symbolColor: '#304538' },
  } : {}),
  webPreferences: { preload: join(__dirname, '../preload/index.js'), session: partition,
    sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true },
});
window.setMenuBarVisibility(false);
const uiUrl = devUrl ?? 'app://inknote/ui/index.html';
captureWindows = createCaptureWindow({ session: capturePartition, preload: join(__dirname, '../preload/index.js'), uiUrl,
  runtime: () => state, request: sendCommand,
  completed: event => window?.webContents.send('inknote:capture:completed', event),
  focusWorkbench: () => { window?.show(); window?.focus(); },
  requestOwnerDisconnected: ownerId => {
    for (const [token, cap] of capabilities) if (cap.windowId === ownerId) capabilities.delete(token);
    worker?.postMessage({ command: 'ownerDisconnected', owner: String(ownerId) });
  },
});
window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
window.webContents.on('will-navigate', (event, url) => { if (url !== uiUrl) event.preventDefault(); });
window.webContents.on('will-attach-webview', event => event.preventDefault());
window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
  if (!inPlace && mainFrame) {
    desktopShell?.setModalWindowControls(false);
    desktopShell?.releaseQuit();
    disposeTerminal();
  }
});
window.webContents.on('render-process-gone', () => {
  desktopShell?.setModalWindowControls(false);
  desktopShell?.releaseQuit();
  disposeTerminal();
  capabilities.clear();
  previewCapabilities.clear();
  const workbench = window;
  if (!workbench || workbench.isDestroyed()) return;
  worker?.postMessage({ command: 'ownerDisconnected', owner: String(workbench.webContents.id) });
  if (desktopShell?.isQuitting()) return;
  void dialog.showMessageBox(workbench, {
    type: 'warning', title: 'InkNote', message: t('界面意外停止'),
    detail: t('尚未写入工作区的编辑可能无法恢复。'), buttons: [t('重新打开界面')],
  }).then(async () => {
    if (!workbench.isDestroyed() && !desktopShell?.isQuitting()) await workbench.loadURL(uiUrl);
  }).catch(() => {
    if (!workbench.isDestroyed() && !desktopShell?.isQuitting()) dialog.showErrorBox('InkNote', t('应用启动失败，请检查本地运行环境后重试'));
  });
});
window.on('closed', () => { permitClose = true; disposeTerminal(); capabilities.clear(); previewCapabilities.clear(); worker?.kill(); window = null; });
desktopShell = createDesktopShell({ window, icon: nativeImage.createFromPath(trayIcon), enabled: !testMode,
  captureActive: () => Boolean(captureWindows?.isActive()),
  capture: async trigger => choosingLibrary ? error('CAPTURE_BUSY') : captureWindows!.begin(trigger),
});
app.on('second-instance', () => desktopShell?.showWindow());
app.on('activate', () => desktopShell?.showWindow());
app.on('window-all-closed', () => app.quit());
await window.loadURL(uiUrl);
}
void boot().catch(async cause => {
  if (testMode) await writeFile(join(process.cwd(), '.cache/main-startup-error.txt'), String(cause?.stack ?? cause));
  else dialog.showErrorBox('InkNote', t('应用启动失败，请检查本地运行环境后重试'));
  app.exit(1);
});
