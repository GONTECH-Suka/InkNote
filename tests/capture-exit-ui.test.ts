// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { expect, test, vi } from 'vitest';
import { openLibrary } from '../src/service/library';
import { createCapture } from '../src/main/capture-session';
import type { Result } from '../src/shared/contracts';
import { installBrowserCanvas } from './support/browser-canvas';
import { createEditorPreferences } from '../src/main/preferences';
import { CaptureApp } from '../src/renderer/src/CaptureApp';
import { workbenchPage } from './support/workbench-page';

function value<T>(result: Result<T>): T { if (!result.ok) throw Error(result.error.code); return result.value; }

test.each(['service error', 'native exception'])('capture startup uses a friendly message for %s', async kind => {
  const p = await workbenchPage();
  const previous = window.inknoteCapture, raw = kind === 'service error' ? 'CAPTURE_SOURCE_UNAVAILABLE' : 'Native screenshot error at D:\\private\\screen.png';
  const unused = async (): Promise<never> => { throw Error('unused'); };
  window.inknoteCapture = { begin: unused, confirm: unused, cancel: unused, finish: unused, onCompleted: () => () => {}, getSession: async () => {
    if (kind === 'native exception') throw Error(raw);
    return { ok: false, error: { code: raw, messageKey: raw, actions: [] } };
  } };
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => { root.render(createElement(CaptureApp)); await delay(5); });
    expect(host.querySelector('[role="alert"]')?.textContent).not.toContain(raw);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(kind === 'service error' ? '屏幕录制权限' : '请重新截图');
  } finally { await act(async () => root.unmount()); host.remove(); window.inknoteCapture = previous; await p.close(); }
});

test.each(['escape', 'button', 'native-close', 'escape-pending'])('cancelling by %s discards the screenshot even when annotation saving would fail', async action => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-capture-exit-'));
  const library = await openLibrary({ selectedRoot: folder }), api = library.connect('capture-window');
  const bytes = await sharp({ create: { width: 8, height: 6, channels: 3, background: '#ffffff' } }).png().toBuffer();
  let releasePublish = () => {};
  const publication = new Promise<void>(resolve => { releasePublish = resolve; });
  if (action !== 'escape-pending') releasePublish();
  const capture = createCapture({ freeze: async () => ({ bytes, width: 8, height: 6, source: {}, display: {
    id: '42', bounds: { x: 0, y: 0, width: 800, height: 600 }, scaleFactor: 1, rotation: 0,
  } }), restore: async () => {}, isDisplayCurrent: () => true, discard: material => library.discardCaptured({ materialId: material.materialId }), publish: async input => { await publication; return library.importCaptured({ ...input, bytes: Buffer.from(input.bytes) }); } });
  const session = value(await capture.begin({ trigger: 'workbench' }));
  let closeRequested = () => {};
  const cancel = vi.fn(input => capture.cancel(input));
  window.inknoteCapture = { begin: async () => ({ ok: true, value: session }),
    getSession: async () => ({ ok: true, value: { view: value(capture.get({ captureSessionId: session.captureSessionId })), frameUrl: 'app://inknote/capture/test' } }),
    confirm: input => capture.confirm(input), cancel, finish: async () => { throw Error('unused'); }, onCompleted: () => () => {},
  };
  window.inknote = { ...api, preferences: createEditorPreferences(join(folder, '.preferences')), runtime: {
    getState: async () => ({ state: 'ready', libraryEpoch: 'test' }), chooseLibrary: async () => { throw Error('unused'); },
    onStateChanged: () => () => {}, onCloseRequested: callback => { closeRequested = callback; return () => {}; }, copyText: async () => {}, confirmClose: async () => {},
    importClipboard: async () => { throw Error('unused'); }, getAssetUrl: async assetId => ({ ok: true, value: { url: `data:image/png;base64,${Buffer.from(value(await library.readAsset({ assetId })).bytes).toString('base64')}` } }),
  } };
  const failedSave = vi.spyOn(window.inknote.materials, 'updateAnnotations').mockResolvedValue({ ok: false, error: { code: 'SERVICE_UNAVAILABLE', messageKey: 'SERVICE_UNAVAILABLE', actions: [] } });
  const restoreCanvas = installBrowserCanvas(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  const button = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === name || node.getAttribute('aria-label') === name)!;
  const wait = async (check: () => boolean) => { for (let index = 0; index < 200; index++) { await act(async () => { await delay(5); }); if (check()) return; } throw Error(`Capture UI did not settle: ${host.textContent}`); };
  try {
    await act(async () => root.render(createElement(CaptureApp)));
    await wait(() => Boolean(host.querySelector('img[alt="冻结屏幕"]')));
    const image = host.querySelector('img[alt="冻结屏幕"]')!; image.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
    await act(async () => image.dispatchEvent(new Event('load')));
    const selection = host.querySelector('[aria-label="截图选区"]')!;
    await act(async () => selection.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 50, clientY: 50 })));
    await act(async () => selection.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 200, clientY: 150 })));
    if (action === 'escape-pending') {
      await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      expect(cancel).toHaveBeenCalledTimes(1); releasePublish();
      await wait(() => !capture.get({ captureSessionId: session.captureSessionId }).ok);
      expect(value(await api.materials.search({})).items).toEqual([]);
      return;
    }
    await wait(() => Boolean(button('文字说明')));
    await act(async () => button('文字说明').click()); await act(async () => button('添加整图问题').click());
    const question = host.querySelector<HTMLTextAreaElement>('[aria-label="问题（整张图片）"]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(question, '这条尚未保存'); question.dispatchEvent(new Event('input', { bubbles: true })); });
    const materialId = value(capture.get({ captureSessionId: session.captureSessionId })).material!.materialId;
    await act(async () => {
      if (action === 'escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      else if (action === 'button') button('关闭截图').click();
      else closeRequested();
    });
    await wait(() => !capture.get({ captureSessionId: session.captureSessionId }).ok);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(capture.get({ captureSessionId: session.captureSessionId }).ok).toBe(false);
    expect(host.querySelector('[role=alertdialog]')).toBeNull();
    expect(await api.materials.get({ materialId })).toMatchObject({ ok: false, error: { code: 'MATERIAL_NOT_FOUND' } });
  } finally {
    releasePublish();
    await act(async () => root.unmount()); host.remove(); delete window.inknoteCapture; failedSave.mockRestore(); restoreCanvas(); vi.unstubAllGlobals(); library.close();
    await rm(folder, { recursive: true, force: true });
  }
});
