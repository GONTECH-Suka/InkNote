import { BrowserWindow, type IpcMainInvokeEvent, type Session } from 'electron';
import { randomUUID } from 'node:crypto';
import type { Command } from '../shared/commands';
import type { DraftSnapshot, MaterialSnapshot, Result } from '../shared/contracts';
import type { CapturedMaterial, CaptureCompleted, CaptureView } from '../shared/capture';
import { createDesktopCapture } from './desktop-capture';
import { createCapture } from './capture-session';
import { t } from '../shared/i18n';

export type ServiceCommand = Command | 'discardCaptured' | 'backupWorkspace' | 'importCaptured' | 'readAsset' | 'inspectAsset' | 'completeImageOutput' | 'readPreviewImage' | 'locateNoteFile' |
  'prepareFolderImport' | 'confirmFolderImport' | 'cancelFolderImport';
interface Options {
  session: Session; preload: string; uiUrl: string;
  runtime(): { state: string; libraryEpoch: string | null };
  request(command: ServiceCommand, payload: unknown, ownerId?: number): Promise<unknown>;
  completed(event: CaptureCompleted): void;
  focusWorkbench(): void;
  requestOwnerDisconnected(ownerId: number): void;
}
const fail = (code: string): Result<never> => ({ ok: false, error: { code, messageKey: code, actions: [] } });
export function createCaptureWindow(options: Options) {
  let window: BrowserWindow | null = null; let id: string | null = null; let epoch: string | null = null;
  let frameCap: string | null = null; let allowClose = false; let connected = false; let rendererGone = false;
  const assets = new Set<string>(); let seedId: string | null = null; let finishing = false; let acquiring = false;
  const desktop = createDesktopCapture();
  let cancelling = false;
  const controller = createCapture({ ...desktop,
    discard: material => valid() ? options.request('discardCaptured', { materialId: material.materialId }, window?.webContents.id) as Promise<Result<void>> :
      Promise.resolve({ ok: true, value: undefined }),
    publish: input => options.request('importCaptured', { ...input, pendingCapture: true }, window?.webContents.id) as Promise<Result<CapturedMaterial>> });
  const view = () => id ? controller.get({ captureSessionId: id }) : fail('CAPTURE_SESSION_INVALID');
  const owner = (event: IpcMainInvokeEvent) => Boolean(window && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame);
  const valid = () => Boolean(epoch && epoch === options.runtime().libraryEpoch && options.runtime().state === 'ready');
  function close() {
    allowClose = true; frameCap = null; assets.clear(); seedId = null;
    window?.close(); window = null; id = null; epoch = null;
  }
  async function cancel() {
    if (!id) return fail('CAPTURE_SESSION_INVALID');
    if (finishing) return fail('CAPTURE_BUSY');
    cancelling = true;
    try {
      let result = await controller.cancel({ captureSessionId: id });
      if (!result.ok && !valid()) result = await controller.cancel({ captureSessionId: id });
      if (result.ok) close();
      else if (rendererGone) {
        await controller.abandonCancelled({ captureSessionId: id });
        close();
      }
      return result;
    }
    finally { cancelling = false; }
  }
  return {
    isActive: () => Boolean(window) || acquiring || finishing,
    isCancelling: () => cancelling,
    async cancelIfStale() { if (id && !valid() && !finishing && !cancelling) await cancel(); },
    isOwner: owner,
    isOwnerId(ownerId: number) { return Boolean(window && !window.isDestroyed() && window.webContents.id === ownerId); },
    isAssetAllowed(assetId: string) { return !cancelling && valid() && assets.has(assetId); },
    allowCommand(command: Command, payload: unknown) {
      const current = view(); if (cancelling || !valid() || !current.ok || !current.value.material) return false;
      const materialId = current.value.material.materialId;
      const data = payload as { materialId?: string; assetId?: string; spec?: { materialId: string } };
      return ((command === 'materials.get' || command === 'materials.updateAnnotations' || command === 'materials.rename') && data.materialId === materialId) ||
        (command === 'images.prepareOutput' && data.spec?.materialId === materialId) ||
        (command === 'images.inspect' && Boolean(data.assetId && assets.has(data.assetId)));
    },
    trackAsset(assetId: string) { assets.add(assetId); },
    async begin(trigger: 'workbench' | 'shortcut' | 'tray' = 'workbench', materialCollectionId?: string): Promise<Result<CaptureView>> {
      if (window) { window.show(); window.focus(); return fail('CAPTURE_BUSY'); }
      if (acquiring) return fail('CAPTURE_BUSY');
      const runtime = options.runtime(); if (runtime.state !== 'ready' || !runtime.libraryEpoch) return fail('SERVICE_UNAVAILABLE');
      acquiring = true;
      try {
      epoch = runtime.libraryEpoch;
      const started = await controller.begin({ trigger, materialCollectionId });
      if (!started.ok) { epoch = null; return started; }
      if (!valid()) { await controller.cancel({ captureSessionId: started.value.captureSessionId }); return fail('LIBRARY_EPOCH_CHANGED'); }
      id = started.value.captureSessionId; frameCap = randomUUID(); allowClose = false; connected = false; rendererGone = false;
      const bounds = started.value.display!.bounds;
      window = new BrowserWindow({ ...bounds, title: t('InkNote 截图'), frame: false, resizable: false, movable: false,
        alwaysOnTop: true, skipTaskbar: true, backgroundColor: '#18251e', show: false,
        webPreferences: { preload: options.preload, session: options.session, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } });
      const captureUrl = `${options.uiUrl.replace(/#.*$/, '')}#capture`;
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.on('will-navigate', (event, url) => { if (url !== captureUrl) event.preventDefault(); });
      window.webContents.on('will-attach-webview', event => event.preventDefault());
      const ownerId = window.webContents.id;
      window.webContents.on('render-process-gone', () => { connected = false; rendererGone = true; if (!cancelling) void cancel(); });
      window.on('close', event => {
        if (allowClose) return;
        event.preventDefault();
        if (connected) window?.webContents.send('inknote:runtime:closeRequested'); else void cancel();
      });
      window.on('closed', () => { options.requestOwnerDisconnected(ownerId); });
      await window.loadURL(captureUrl); window.show(); window.focus();
      return started;
      } catch {
        if (id) await controller.cancel({ captureSessionId: id });
        close(); return fail('CAPTURE_FAILED');
      } finally { acquiring = false; }
    },
    getSession(event: IpcMainInvokeEvent) {
      if (!owner(event) || !valid()) return fail('UNAUTHORIZED_WINDOW');
      connected = true; const current = view();
      return current.ok ? { ok: true as const, value: { view: current.value,
        frameUrl: current.value.state === 'selecting' ? `app://inknote/capture/${id}?cap=${frameCap}` : null } } : current;
    },
    async confirm(event: IpcMainInvokeEvent, input: { captureSessionId: string; selection: { x: number; y: number; width: number; height: number } }) {
      if (!owner(event) || !valid() || input.captureSessionId !== id) return fail('UNAUTHORIZED_WINDOW');
      const result = await controller.confirm(input);
      if (result.ok) { assets.add(result.value.asset.assetId); frameCap = null; }
      return result;
    },
    cancel(event: IpcMainInvokeEvent, input: { captureSessionId: string }) {
      return owner(event) && input.captureSessionId === id ? cancel() : Promise.resolve(fail('UNAUTHORIZED_WINDOW'));
    },
    async finish(event: IpcMainInvokeEvent, input: { captureSessionId: string; expectedEditSeq: number; action: 'basket' | 'draft'; outputAssetId?: string }): Promise<Result<CaptureCompleted>> {
      if (!owner(event) || !valid() || input.captureSessionId !== id) return fail('UNAUTHORIZED_WINDOW');
      if (finishing || cancelling) return fail('CAPTURE_BUSY'); finishing = true;
      try {
        const current = view(); if (!current.ok || !current.value.material) return fail('CAPTURE_NOT_READY');
        const materialId = current.value.material.materialId;
        const found = await options.request('materials.get', { materialId }, event.sender.id) as Result<MaterialSnapshot>;
        if (!found.ok) return found;
        if (found.value.editSeq !== input.expectedEditSeq) return fail('STALE_MATERIAL');
        let draftId: string | undefined;
        if (input.action === 'basket') {
          const listed = await options.request('basket.list', {}, event.sender.id) as Result<{ basketRevision: number }>;
          if (!listed.ok) return listed;
          const updated = await options.request('basket.update', { action: 'include', materialIds: [materialId], expectedBasketRevision: listed.value.basketRevision }, event.sender.id) as Result<unknown>;
          if (!updated.ok) return updated;
        } else {
          if (!input.outputAssetId) return fail('OUTPUT_REQUIRED');
          if (!seedId) {
            const seed = await options.request('materials.prepareDraft', { orderedMaterialIds: [materialId], expectedEditSeqs: [found.value.editSeq],
              selectedAssetIds: [input.outputAssetId], trackUsageOnly: true }, event.sender.id) as Result<{ seedId: string }>;
            if (!seed.ok) return seed; seedId = seed.value.seedId;
          }
          const draft = await options.request('drafts.open', { intent: 'create', seedId }, event.sender.id) as Result<DraftSnapshot>;
          if (!draft.ok) return draft; draftId = draft.value.id;
        }
        const complete: CaptureCompleted = { materialId, action: input.action, ...(draftId ? { draftId } : {}) };
        await controller.release({ captureSessionId: id! }); close(); options.completed(complete);
        if (draftId) options.focusWorkbench();
        return { ok: true, value: complete };
      } finally { finishing = false; if (id && (rendererGone || !valid()) && !cancelling) await cancel(); }
    },
    resource(url: URL): Response | null {
      if (!url.pathname.startsWith('/capture/')) return null;
      if (!valid() || !window || url.pathname !== `/capture/${id}` || !frameCap || url.searchParams.get('cap') !== frameCap) return new Response('', { status: 403 });
      const bytes = controller.frame({ captureSessionId: id! });
      return bytes ? new Response(new Uint8Array(bytes), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } }) : new Response('', { status: 404 });
    },
  };
}
