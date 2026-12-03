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

function value<T>(result: Result<T>): T { if (!result.ok) throw new Error(result.error.code); return result.value; }
test('releasing a screen selection opens tools at the same position without leaving the frozen desktop', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-capture-ui-'));
  const library = await openLibrary({ selectedRoot: folder }); const api = library.connect('capture-window');
  const bytes = await sharp({ create: { width: 8, height: 6, channels: 3, background: '#ffffff' } }).png().toBuffer();
  const capture = createCapture({ freeze: async () => ({ bytes, width: 8, height: 6, display: {
    id: '42', bounds: { x: -1280, y: 0, width: 1280, height: 720 }, scaleFactor: 1.5, rotation: 0,
  }, source: {} }), restore: async () => {}, isDisplayCurrent: () => true,
    publish: input => library.importCaptured({ ...input, bytes: Buffer.from(input.bytes) }) });
  const session = value(await capture.begin({ trigger: 'workbench' }));
  const restoreCanvas = installBrowserCanvas();
  window.inknoteCapture = { begin: async () => ({ ok: true, value: session }),
    getSession: async () => ({ ok: true, value: { view: value(capture.get({ captureSessionId: session.captureSessionId })), frameUrl: 'app://inknote/capture/test' } }),
    confirm: input => capture.confirm(input), cancel: input => capture.cancel(input),
    finish: async input => {
      const material = value(capture.get(input)).material!;
      const snapshot = value(await api.materials.get({ materialId: material.materialId }));
      expect(input.expectedEditSeq).toBe(snapshot.editSeq);
      const basket = value(await api.basket.list({}));
      value(await api.basket.update({ action: 'include', materialIds: [material.materialId], expectedBasketRevision: basket.basketRevision }));
      value(await capture.cancel(input));
      return { ok: true, value: { materialId: material.materialId, action: input.action } };
    }, onCompleted: () => () => {},
  };
  window.inknote = { ...api, preferences: createEditorPreferences(join(folder, '.preferences')), runtime: {
    getState: async () => ({ state: 'ready', libraryEpoch: 'test' }), chooseLibrary: async () => { throw new Error('unused'); },
    onStateChanged: () => () => {}, onCloseRequested: () => () => {}, copyText: async () => {}, confirmClose: async () => {},
    importClipboard: async () => { throw new Error('unused'); },
    getAssetUrl: async input => {
      const asset = value(await library.readAsset({ assetId: input }));
      return { ok: true, value: { url: `data:image/png;base64,${Buffer.from(asset.bytes).toString('base64')}` } };
    },
  } };
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    const { CaptureApp } = await import('../src/renderer/src/CaptureApp');
    async function settle(check: () => boolean) {
      for (let i = 0; i < 200; i++) { await act(async () => { await delay(5); }); if (check()) return; }
      throw new Error(`capture UI did not settle: ${host.textContent}`);
    }
    await act(async () => root.render(createElement(CaptureApp)));
    await settle(() => Boolean(host.querySelector('img[alt="冻结屏幕"]')));
    const image = host.querySelector('img[alt="冻结屏幕"]')!;
    image.getBoundingClientRect = () => new DOMRect(20, 10, 400, 300);
    await act(async () => image.dispatchEvent(new Event('load')));
    const selection = host.querySelector('[aria-label="截图选区"]')!;
    await act(async () => selection.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 70, clientY: 60 })));
    await act(async () => selection.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 220, clientY: 160 })));
    await act(async () => selection.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 220, clientY: 160 })));
    await settle(() => Boolean(host.querySelector('[aria-label="截图原位标注"]')));
    expect(host.querySelector('img[alt="冻结屏幕"]')).toBe(image);
    const canvas = host.querySelector<HTMLElement>('[aria-label="截图原位标注"]')!;
    // The 8×6 source is fitted to the 1024×768 viewport; crop (1,1,3,2) stays in place.
    expect(canvas.style.left).toBe('128px'); expect(canvas.style.top).toBe('128px');
    expect(canvas.style.width).toBe('384px'); expect(canvas.style.height).toBe('256px');
    const button = (text: string) => Array.from(host.querySelectorAll('button')).find(button => button.textContent === text)!;
    const rename = () => host.querySelector<HTMLButtonElement>('[aria-label="重命名截图"]')!;
    expect(rename()).not.toBeNull();
    await act(async () => rename().click());
    const fillName = async (name: string) => act(async () => {
      const input = host.querySelector<HTMLInputElement>('[aria-label="截图名称"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, name);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await fillName('  '); await act(async () => button('保存名称').click());
    expect(host.querySelector('.confirm-dialog [role="alert"]')?.textContent).toContain('名称');
    await act(async () => button('取消').click());
    await act(async () => rename().click()); await fillName('课程重点截图');
    await act(async () => button('保存名称').click());
    await settle(() => !host.querySelector('.confirm-dialog') && rename().textContent!.includes('课程重点截图'));
    expect(value(await api.materials.get({ materialId: value(capture.get({ captureSessionId: session.captureSessionId })).material!.materialId })).name).toBe('课程重点截图');
    expect(button('画笔')?.getAttribute('aria-pressed')).toBe('true');
    expect(button('裁剪范围')).toBeUndefined();
    expect(button('批注')).toBeUndefined();
    expect(button('重做')).toBeUndefined();
    expect(button('删除标注')).toBeUndefined();
    await act(async () => button('移动').click());
    expect(host.querySelector('[aria-label="线宽"]')).toBeNull();
    await act(async () => button('更多').click());
    await act(async () => button('裁剪范围').click());
    expect(host.textContent).toContain('拖动框选笔记使用的图片范围，原图会保留。');
    expect(host.textContent).not.toContain('标注截图');
    expect(button('写笔记')?.title).toBe('将截图放入编辑器，按当前保存方式保存笔记');
    expect(button('存入素材篮')?.title).toBe('保存截图和标注，稍后在素材篮中整理');
    expect(button('建立离线笔记')).toBeUndefined();
    expect(button('保留并关闭')).toBeUndefined();
    expect(host.querySelector('[aria-label="笔记中的图片"]')).toBeNull();
    const material = value(capture.get({ captureSessionId: session.captureSessionId })).material!;
    expect(material.asset).toMatchObject({ width: 3, height: 2, availability: 'ready' });
    expect(value(await api.materials.get({ materialId: material.materialId }))).toMatchObject({ inBasket: false, width: 3, height: 2 });
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(value(capture.get({ captureSessionId: session.captureSessionId })).state).toBe('editing');
    await settle(() => Boolean(host.querySelector('.konvajs-content')));
    const content = host.querySelector<HTMLElement>('.konvajs-content')!;
    content.getBoundingClientRect = () => new DOMRect(128, 128, 384, 256);
    Object.defineProperties(content, { clientWidth: { value: 384 }, clientHeight: { value: 256 } });
    const pen = button('画笔');
    await act(async () => pen.click());
    expect(pen.getAttribute('aria-pressed')).toBe('true');
    await act(async () => content.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 256, clientY: 256, buttons: 1 })));
    await act(async () => content.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 384, clientY: 256, buttons: 1 })));
    await act(async () => content.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 384, clientY: 256 })));
    await act(async () => button('撤销').click());
    expect(button('重做')).toBeDefined();
    await act(async () => button('重做').click());
    await act(async () => button('提问').click());
    expect(host.querySelector('[aria-label="标注颜色"]')).toBeNull();
    await act(async () => content.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 128, clientY: 128, buttons: 1 })));
    await act(async () => content.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 384, clientY: 256, buttons: 1 })));
    await act(async () => content.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 384, clientY: 256 })));
    const question = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="问题（所选区域）"]')!;
    expect(question).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(question, '这里为什么这样设计？');
      question.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button('存入素材篮').click());
    await settle(() => host.textContent?.includes('标注已保存') === true);
    const saved = value(await api.materials.get({ materialId: material.materialId }));
    expect(saved).toMatchObject({ inBasket: true, annotations: { items: [
      { kind: 'pen', points: [1, 1, 2, 1] }, { kind: 'question', text: '这里为什么这样设计？', rect: { x: 0, y: 0, width: 2, height: 1 } },
    ] } });
  } finally {
    await act(async () => root.unmount()); host.remove(); delete window.inknoteCapture;
    restoreCanvas(); vi.unstubAllGlobals(); library.close(); await rm(folder, { recursive: true, force: true });
  }
});
