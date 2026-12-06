import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { expect, test, vi } from 'vitest';
import type { IpcMainInvokeEvent, Session } from 'electron';
import { openLibrary } from '../src/service/library';

const desktop = vi.hoisted(() => ({ bytes: Buffer.alloc(0), windows: [] as unknown[] }));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  class Window extends EventEmitter {
    static getFocusedWindow() { return null; }
    static getAllWindows() { return []; }
    webContents = Object.assign(new EventEmitter(), { id: 12, mainFrame: {}, setWindowOpenHandler() {}, send() {} });
    bounds: { x: number; y: number; width: number; height: number }; topmost: boolean;
    constructor(options: { x: number; y: number; width: number; height: number; alwaysOnTop: boolean }) {
      super(); this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height };
      this.topmost = options.alwaysOnTop; desktop.windows.push(this);
    }
    getBounds() { return this.bounds; }
    setBounds(bounds: Partial<typeof this.bounds>) { Object.assign(this.bounds, bounds); }
    center() { this.bounds.x = 0; this.bounds.y = 0; }
    setAlwaysOnTop(value: boolean) { this.topmost = value; }
    isAlwaysOnTop() { return this.topmost; }
    loadURL() { return Promise.resolve(); }
    show() {} focus() {} isDestroyed() { return false; }
    close() { this.emit('closed'); }
  }
  const display = { id: 42, bounds: { x: -1280, y: 40, width: 1280, height: 720 }, scaleFactor: 1.5, rotation: 0 };
  return { BrowserWindow: Window, screen: { getCursorScreenPoint: () => ({ x: -200, y: 50 }),
    getDisplayNearestPoint: () => display, getAllDisplays: () => [display] },
  desktopCapturer: { getSources: async () => [{ display_id: '42', thumbnail: { isEmpty: () => false, toPNG: () => desktop.bytes } }] } };
});
vi.mock('get-windows', () => ({ activeWindow: async () => undefined }));
import { createCaptureWindow } from '../src/main/capture-window';

test.each(['ready', 'unavailable', 'saved', 'crashed'])('capture closes without retaining cancelled material and keeps explicitly saved material: %s', async stateAfterCapture => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-overlay-')); const library = await openLibrary({ selectedRoot: folder });
  desktop.bytes = await sharp({ create: { width: 8, height: 6, channels: 3, background: '#ffffff' } }).png().toBuffer();
  desktop.windows = [];
  let runtimeState = 'ready';
  let requested!: () => void, respond!: (result: unknown) => void;
  const materialRequested = new Promise<void>(resolve => { requested = resolve; });
  const materialResult = new Promise<unknown>(resolve => { respond = resolve; });
  const completed = vi.fn();
  const manager = createCaptureWindow({ session: {} as Session, preload: 'test-preload', uiUrl: 'app://inknote/ui/index.html',
    runtime: () => ({ state: runtimeState, libraryEpoch: runtimeState === 'ready' ? 'test' : null }), request: async (command, payload) => {
      if (command === 'discardCaptured') return library.discardCaptured(payload as {materialId: string});
      if (command === 'materials.get') {
        if (stateAfterCapture === 'crashed') { requested(); return materialResult; }
        return library.connect('capture').materials.get(payload as {materialId: string});
      }
      if (command === 'basket.list') return library.connect('capture').basket.list({});
      if (command === 'basket.update') return library.connect('capture').basket.update(payload as Parameters<ReturnType<typeof library.connect>['basket']['update']>[0]);
      if (command !== 'importCaptured') throw new Error(`unexpected ${command}`);
      const input = payload as Parameters<typeof library.importCaptured>[0];
      return library.importCaptured({ ...input, bytes: Buffer.from(input.bytes) });
    }, completed, focusWorkbench() {}, requestOwnerDisconnected() {},
  });
  let id: string | undefined; let event: IpcMainInvokeEvent | undefined;
  try {
    const started = await manager.begin(); if (!started.ok) throw new Error(started.error.code); id = started.value.captureSessionId;
    const overlay = desktop.windows[0] as EventEmitter & { webContents: EventEmitter & { mainFrame: object }; getBounds(): object; isAlwaysOnTop(): boolean };
    event = { sender: overlay.webContents, senderFrame: overlay.webContents.mainFrame } as IpcMainInvokeEvent;
    const captured = await manager.confirm(event, { captureSessionId: id, selection: { x: 1, y: 1, width: 3, height: 2 } });
    expect(captured.ok).toBe(true); if (!captured.ok) throw Error(captured.error.code);
    expect(manager.allowCommand('images.inspect', { assetId: captured.value.asset.assetId })).toBe(true);
    expect(manager.allowCommand('materials.rename', { materialId: captured.value.materialId, expectedName: '旧名称', name: '课堂截图' })).toBe(true);
    expect(manager.allowCommand('materials.rename', { materialId: '00000000-0000-4000-8000-000000000000', expectedName: '旧名称', name: '其他截图' })).toBe(false);
    expect(manager.allowCommand('images.inspect', { assetId: '00000000-0000-4000-8000-000000000000' })).toBe(false);
    expect(overlay.getBounds()).toEqual({ x: -1280, y: 40, width: 1280, height: 720 });
    expect(overlay.isAlwaysOnTop()).toBe(true);
    if (stateAfterCapture === 'saved') expect(await manager.finish(event, { captureSessionId: id, expectedEditSeq: 0, action: 'basket' })).toMatchObject({ ok: true });
    else if (stateAfterCapture === 'crashed') {
      const finishing = manager.finish(event, { captureSessionId: id, expectedEditSeq: 0, action: 'basket' });
      await materialRequested;
      overlay.webContents.emit('render-process-gone');
      respond({ ok: false, error: { code: 'STORAGE_UNAVAILABLE' } });
      expect(await finishing).toMatchObject({ ok: false });
    } else { runtimeState = stateAfterCapture; expect((await manager.cancel(event, { captureSessionId: id })).ok).toBe(true); }
    expect(manager.isActive()).toBe(false);
    if (stateAfterCapture === 'unavailable') {
      library.close(); const restarted = await openLibrary({ selectedRoot: folder });
      try { expect((await restarted.readAsset({ assetId: captured.value.asset.assetId })).ok).toBe(false); }
      finally { restarted.close(); }
      expect(completed).not.toHaveBeenCalled();
      return;
    }
    expect((await library.readAsset({ assetId: captured.value.asset.assetId })).ok).toBe(stateAfterCapture === 'saved');
    if (stateAfterCapture !== 'saved') {
      expect((await library.connect('verify').materials.search({}))).toMatchObject({ ok: true, value: { items: [] } });
      expect(completed).not.toHaveBeenCalled();
    } else expect(completed).toHaveBeenCalledWith(expect.objectContaining({ action: 'basket' }));
    id = undefined;
  } finally {
    if (id && event) await manager.cancel(event, { captureSessionId: id });
    library.close(); await rm(folder, { recursive: true, force: true });
  }
});
