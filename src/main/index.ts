import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, protocol, session, utilityProcess } from 'electron';
import type { IpcMainInvokeEvent, UtilityProcess } from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import writeFileAtomic from 'write-file-atomic';
import { commandSchemas, type Command } from '../shared/commands';
import type { RuntimeState } from '../shared/bridge';
import type { AssetView, Result } from '../shared/contracts';
import { createCaptureWindow, type ServiceCommand } from './capture-window';
import { captureConfirmSchema, captureFinishSchema, captureIdSchema } from '../shared/capture';
import { imageHeaders, rendererOrigin } from './resource-policy';
import { serviceStartupCode } from '../shared/service-startup';
import { createEditorPreferences } from './preferences';
import { saveModeSchema } from '../shared/preferences';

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
let captureWindows: ReturnType<typeof createCaptureWindow> | null = null;
const requests = new Map<string, { resolve: (result: unknown) => void; timer: ReturnType<typeof setTimeout> }>();
const capabilities = new Map<string, { epoch: string; windowId: number; assetId: string; expires: number }>();
const error = (code: string) => ({ ok: false, error: { code, messageKey: code, actions: [] } });
const notify = () => { window?.webContents.send('inknote:runtime:stateChanged', state); };
async function startService(selectedRoot: string, expectedExisting = false) {
  const epoch = randomUUID();
  capabilities.clear();
  const child = utilityProcess.fork(join(__dirname, 'service.js'), [selectedRoot, epoch, expectedExisting ? '1' : '0'], { serviceName: 'InkNote local library', stdio: 'pipe' });
  child.stdout?.on('data', () => {});
  child.stderr?.on('data', chunk => { if (testMode) console.error('InkNote service:', String(chunk)); });
  worker = child;
  root = selectedRoot;
  let wasReady = false;
  await new Promise<void>((resolveReady, rejectReady) => {
    const timer = setTimeout(() => rejectReady(new Error('SERVICE_START_TIMEOUT')), 20_000);
    child.on('message', message => {
      if (message.epoch !== epoch || worker !== child) return;
      if (message.type === 'startupFailed') { clearTimeout(timer); rejectReady(new Error(serviceStartupCode(message.error))); return; }
      if (message.type === 'ready') { wasReady = true; clearTimeout(timer); state = { state: 'ready', libraryEpoch: epoch }; notify(); resolveReady(); return; }
      const pending = requests.get(message.requestId);
      if (pending) { clearTimeout(pending.timer); requests.delete(message.requestId); pending.resolve(message.result); }
    });
    child.once('exit', () => {
      clearTimeout(timer); rejectReady(new Error('SERVICE_EXITED'));
      if (worker !== child) return;
      worker = null;
      state = { state: 'unavailable', libraryEpoch: null, errorCode: state.errorCode ?? 'SERVICE_EXITED' };
      for (const pending of requests.values()) { clearTimeout(pending.timer); pending.resolve(error('SERVICE_UNAVAILABLE')); }
      requests.clear(); notify();
      if (wasReady && restarts++ === 0 && root && !permitClose) void startService(root, true).catch(cause => {
        state = { state: 'unavailable', libraryEpoch: null, errorCode: serviceStartupCode(cause) }; notify();
      });
    });
  });
}
function authorize(event: IpcMainInvokeEvent, allowCapture = false) {
  if (allowCapture && captureWindows?.isOwner(event)) return;
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('UNAUTHORIZED_WINDOW');
}
function sendCommand(command: ServiceCommand, payload: unknown, ownerId = window?.webContents.id): Promise<unknown> {
  if (!worker || !state.libraryEpoch || !window) return Promise.resolve(error('SERVICE_UNAVAILABLE'));
  const requestId = randomUUID();
  return new Promise(resolveResponse => {
    const timer = setTimeout(() => { requests.delete(requestId); resolveResponse(error('COMMAND_RESULT_UNKNOWN')); }, 30_000);
    requests.set(requestId, { resolve: resolveResponse, timer });
    worker!.postMessage({ requestId, epoch: state.libraryEpoch, owner: String(ownerId), command, payload });
  });
}
async function boot() {
await app.whenReady();
const preferences = createEditorPreferences(app.getPath('userData'));
ipcMain.handle('inknote:preferences:get', event => { authorize(event); return preferences.get(); });
ipcMain.handle('inknote:preferences:setSaveMode', (event, input) => {
  authorize(event); const mode = saveModeSchema.safeParse(input?.saveMode);
  if (!mode.success || typeof input !== 'object' || Object.keys(input).length !== 1) return error('INVALID_PREFERENCES');
  return preferences.setSaveMode({ saveMode: mode.data });
});
const partition = session.fromPartition('persist:inknote');
partition.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
partition.setPermissionCheckHandler(() => false);
partition.on('will-download', event => event.preventDefault());
const devUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
const devOrigin = devUrl ? rendererOrigin(devUrl) : null;
const uiRoot = await realpath(join(__dirname, '../renderer'));
partition.webRequest.onBeforeRequest((details, callback) => {
  const url = new URL(details.url);
  callback({ cancel: !(url.protocol === 'app:' && url.host === 'inknote') &&
    !(devOrigin && (url.origin === devOrigin || url.origin === devOrigin.replace('http:', 'ws:'))) });
});
await partition.protocol.handle('app', async request => {
  try {
    const url = new URL(request.url);
    if (url.host === 'inknote' && request.method === 'GET') {
      const captureResource = captureWindows?.resource(url); if (captureResource) return captureResource;
    }
    if (url.host === 'inknote' && request.method === 'GET' && url.pathname.startsWith('/assets/')) {
      const assetId = url.pathname.slice(8);
      const cap = capabilities.get(url.searchParams.get('cap') ?? '');
      if (!cap || cap.assetId !== assetId || cap.epoch !== state.libraryEpoch || cap.expires < Date.now() ||
          (!window || window.webContents.id !== cap.windowId) && !captureWindows?.isOwnerId(cap.windowId)) return new Response('', { status: 403 });
      const response = await sendCommand('readAsset', { assetId }) as Result<{ bytes: Uint8Array; mime: string }>;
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
ipcMain.handle('inknote:runtime:getState', event => { authorize(event, true); return state; });
ipcMain.handle('inknote:runtime:chooseLibrary', async event => {
  authorize(event);
  if (root) return error('LIBRARY_ALREADY_OPEN');
  const picked = await dialog.showOpenDialog(window!, { title: '选择 InkNote 本地笔记库目录', properties: ['openDirectory', 'createDirectory'] });
  if (picked.canceled) return error('CANCELLED');
  try {
    await startService(picked.filePaths[0]);
    await mkdir(app.getPath('userData'), { recursive: true });
    await writeFileAtomic(join(app.getPath('userData'), 'library.json'), JSON.stringify({ selectedRoot: picked.filePaths[0] }), { fsync: true });
    return { ok: true, value: state };
  } catch (cause) {
    const code = serviceStartupCode(cause);
    state = { state: 'unavailable', libraryEpoch: null, errorCode: code }; notify(); return error(code);
  }
});
ipcMain.handle('inknote:runtime:copyText', (event, text) => { authorize(event); if (typeof text !== 'string' || text.length > 2_000_000) throw new Error('INVALID_TEXT'); return clipboard.writeText(text); });
ipcMain.handle('inknote:runtime:importClipboard', async event => {
  authorize(event);
  const items = await clipboard.read();
  const item = items.find(entry => entry.types.includes('image/png') || entry.types.includes('image/jpeg'));
  if (!item) return error('CLIPBOARD_IMAGE_EMPTY');
  const blob = await item.getType(item.types.includes('image/png') ? 'image/png' : 'image/jpeg');
  if (blob.size > 20 * 1024 * 1024) return error('IMAGE_TOO_LARGE');
  return sendCommand('importCaptured', { importId: randomUUID(), bytes: new Uint8Array(await blob.arrayBuffer()) });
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
ipcMain.handle('inknote:runtime:confirmClose', event => { authorize(event); permitClose = true; window?.close(); });
ipcMain.handle('inknote:command', async (event, message) => {
  authorize(event, true);
  if (!message || message.epoch !== state.libraryEpoch || state.state !== 'ready') return error('LIBRARY_EPOCH_CHANGED');
  const command = message.command as Command;
  if (!Object.hasOwn(commandSchemas, command)) return error('INVALID_COMMAND');
  const bytes = Buffer.byteLength(JSON.stringify(message.payload) ?? '');
  if (bytes > (command === 'drafts.save' ? 2_097_152 : 1_048_576)) return error('PAYLOAD_TOO_LARGE');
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
  if (!message || message.epoch !== state.libraryEpoch || state.state !== 'ready') return error('LIBRARY_EPOCH_CHANGED');
  if (typeof message.ticketId !== 'string' || !/^[a-f0-9-]{36}$/.test(message.ticketId) ||
      !(message.bytes instanceof Uint8Array) || message.bytes.byteLength > 20 * 1024 * 1024) return error('INVALID_OUTPUT');
  const result = await sendCommand('completeImageOutput', { ticketId: message.ticketId, bytes: message.bytes }, event.sender.id) as Result<AssetView>;
  if (captureWindows?.isOwner(event) && result.ok) captureWindows.trackAsset(result.value.assetId);
  return result;
});
ipcMain.handle('inknote:capture:begin', event => { authorize(event); return captureWindows?.begin() ?? error('CAPTURE_NOT_READY'); });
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
try {
  const saved = testMode && option('--test-library=') ? { selectedRoot: option('--test-library=')! } :
    JSON.parse(await readFile(join(app.getPath('userData'), 'library.json'), 'utf8')) as { selectedRoot: string };
  if (typeof saved.selectedRoot !== 'string') throw new Error('INVALID_LIBRARY_SETTING');
  await startService(saved.selectedRoot, !testMode);
} catch (cause) {
  if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') state = { state: 'unavailable', libraryEpoch: null, errorCode: serviceStartupCode(cause) };
}
window = new BrowserWindow({ width: 1280, height: 860, minWidth: 940, minHeight: 640,
  title: 'InkNote', backgroundColor: '#f7f5ef', show: !testMode,
  webPreferences: { preload: join(__dirname, '../preload/index.js'), session: partition,
    sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true },
});
window.setMenuBarVisibility(false);
const uiUrl = devUrl ?? 'app://inknote/ui/index.html';
captureWindows = createCaptureWindow({ session: partition, preload: join(__dirname, '../preload/index.js'), uiUrl,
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
window.webContents.on('render-process-gone', () => {
  capabilities.clear();
  worker?.postMessage({ command: 'ownerDisconnected', owner: String(window!.webContents.id) });
});
window.on('close', event => { if (!permitClose) { event.preventDefault(); window?.webContents.send('inknote:runtime:closeRequested'); } });
window.on('closed', () => { permitClose = true; capabilities.clear(); worker?.kill(); window = null; });
app.on('second-instance', () => { window?.show(); window?.focus(); });
app.on('window-all-closed', () => app.quit());
await window.loadURL(uiUrl);
if (!testMode) globalShortcut.register('Control+Alt+I', () => { void captureWindows?.begin('shortcut'); });
app.on('will-quit', () => globalShortcut.unregisterAll());
}
void boot().catch(async cause => {
  if (testMode) await writeFile(join(process.cwd(), '.cache/main-startup-error.txt'), String(cause?.stack ?? cause));
  else dialog.showErrorBox('InkNote', '应用启动失败，请检查本地运行环境后重试。');
  app.exit(1);
});
