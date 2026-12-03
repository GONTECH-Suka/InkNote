// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { expect, test, vi } from 'vitest';
import { openLibrary } from '../src/service/library';
import { createEditorPreferences } from '../src/main/preferences';
import { installBrowserCanvas } from './support/browser-canvas';
import type { Result } from '../src/shared/contracts';
import type { CaptureCompleted } from '../src/shared/capture';
function value<T>(result: Result<T>): T { if (!result.ok) throw Error(result.error.code); return result.value; }

test('leaving the basket for a new note or an existing note saves the latest material question', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-navigation-')); const library = await openLibrary({ selectedRoot: folder }); const api = library.connect('window');
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  const restoreCanvas = installBrowserCanvas();
  let completeCapture: (event: CaptureCompleted) => void = () => {};
  try {
    const image = value(await library.importCaptured({ importId: randomUUID(), bytes: await sharp({ create: { width: 20, height: 20, channels: 3, background: '#fff' } }).png().toBuffer() }));
    const imported = value(await api.materials.get({ materialId: image.materialId })); value(await api.materials.rename({ materialId: imported.id, expectedName: imported.name, name: '图片素材 1' }));
    const file = value(await api.drafts.open({ intent: 'create' })), editor = value(await api.drafts.acquireEditor({ draftId: file.id }));
    value(await api.drafts.save({ draftId: file.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: '# 已有笔记', attachmentAssetIds: [] } }));
    value(await api.notes.save({ draftId: file.id, expectedEditSeq: 1 })); value(await api.drafts.close({ draftId: file.id, leaseId: editor.leaseId, action: 'retain' }));
    window.inknote = { ...api, preferences: createEditorPreferences(join(folder, '.preferences')), runtime: {
      getState: async () => ({ state: 'ready', libraryEpoch: 'test' }), chooseLibrary: async () => { throw Error('unused'); }, onStateChanged: () => () => {},
      onCloseRequested: () => () => {}, copyText: async () => {}, confirmClose: async () => {}, importClipboard: async () => { throw Error('unused'); },
      getAssetUrl: async id => ({ ok: true, value: { url: `data:image/png;base64,${Buffer.from(value(await library.readAsset({ assetId: id })).bytes).toString('base64')}` } }),
    } };
    window.inknoteCapture = {
      begin: async () => { throw Error('unused'); }, getSession: async () => { throw Error('unused'); }, confirm: async () => { throw Error('unused'); },
      cancel: async () => { throw Error('unused'); }, finish: async () => { throw Error('unused'); },
      onCompleted: callback => { completeCapture = callback; return () => {}; },
    };
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Range.prototype.getClientRects = () => [] as unknown as DOMRectList; Range.prototype.getBoundingClientRect = () => new DOMRect();
    const { App } = await import('../src/renderer/src/App');
    const button = (name: string) => Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(node => node.getAttribute('aria-label') === name || node.textContent === name)!;
    async function settle(check: () => boolean) { for (let i = 0; i < 150; i++) { await act(async () => { await delay(5); }); if (check()) return; } throw Error(`UI did not settle: ${host.textContent}`); }
    await act(async () => root.render(createElement(App))); await settle(() => Boolean(button('打开素材篮')) && !button('打开素材篮').disabled);
    await act(async () => button('打开素材篮').click()); await settle(() => Boolean(button('图片素材 1')));
    await act(async () => button('图片素材 1').click()); await settle(() => Boolean(button('问题与批注')));
    await act(async()=>button('问题与批注').click());
    await act(async () => button('添加整图问题').click());
    await act(async () => {
      const input = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="问题（整张图片）"]')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '切换页面也不能丢失这个问题');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button('笔记').click()); await settle(() => !host.querySelector('.basket-overlay'));
    await act(async () => button('新建笔记').click()); await settle(() => Boolean(host.querySelector('.cm-content')));
    expect(value(await api.materials.get({ materialId: image.materialId })).annotations.items).toEqual([expect.objectContaining({ kind: 'question', text: '切换页面也不能丢失这个问题' })]);
    await act(async () => button('打开素材篮').click()); await settle(() => Boolean(button('图片素材 1')));
    await act(async () => button('图片素材 1').click()); await settle(() => Boolean(host.querySelector('textarea')));
    await act(async () => {
      const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '打开已有笔记也必须保留');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button('笔记').click()); await settle(() => !host.querySelector('.basket-overlay'));
    await act(async () => host.querySelector<HTMLButtonElement>('.list-item')!.click()); await settle(() => !button('新建笔记').disabled);
    expect(value(await api.materials.get({ materialId: image.materialId })).annotations.items).toEqual([expect.objectContaining({ text: '打开已有笔记也必须保留' })]);
    await act(async () => button('打开素材篮').click()); await settle(() => Boolean(button('图片素材 1')));
    await act(async () => button('图片素材 1').click()); await settle(() => Boolean(host.querySelector('textarea')));
    await act(async () => {
      const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '切换文件标签也必须保留');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => host.querySelector<HTMLButtonElement>('[role=tab]')!.click()); await settle(() => !host.querySelector('.basket-overlay'));
    expect(value(await api.materials.get({ materialId: image.materialId })).annotations.items).toEqual([expect.objectContaining({ text: '切换文件标签也必须保留' })]);
    await act(async () => button('打开素材篮').click()); await settle(() => Boolean(button('图片素材 1')));
    await act(async () => button('图片素材 1').click()); await settle(() => Boolean(host.querySelector('textarea')));
    await act(async () => {
      const input = host.querySelector<HTMLTextAreaElement>('textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '截图完成跳转也必须保留');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const captured = value(await api.drafts.open({ intent: 'create' }));
    await act(async () => completeCapture({ action: 'draft', materialId: image.materialId, draftId: captured.id })); await settle(() => !host.querySelector('.basket-overlay'));
    expect(value(await api.materials.get({ materialId: image.materialId })).annotations.items).toEqual([expect.objectContaining({ text: '截图完成跳转也必须保留' })]);
    await act(async () => completeCapture({ action: 'basket', materialId: image.materialId }));
    await settle(() => Boolean(button('问题与批注')) && !button('删除素材').disabled);
    await act(async () => button('删除素材').click()); await act(async () => button('确认删除').click());
    await settle(() => host.querySelectorAll('.material-card').length === 0 && !host.querySelector('[role=alertdialog]'));
    expect(host.textContent).not.toContain('MATERIAL_NOT_FOUND');
    // Sidebar navigation used to retain the screenshot focus across basket remounts.
    await act(async () => button('笔记').click()); await settle(() => !host.querySelector('.basket-overlay'));
    await act(async () => button('新建笔记').click()); await settle(() => !button('新建笔记').disabled);
    await act(async () => button('打开素材篮').click()); await settle(() => Boolean(host.querySelector('.basket-overlay')));
    await act(async () => { await delay(30); });
    expect(host.textContent).not.toContain('MATERIAL_NOT_FOUND');
    await act(async () => completeCapture({ action: 'basket', materialId: image.materialId }));
    await settle(() => host.textContent!.includes('这张素材已不存在'));
    expect(host.textContent).not.toContain('MATERIAL_NOT_FOUND');
    const dismiss = host.querySelector<HTMLButtonElement>('button[aria-label="关闭错误提示"]');
    expect(dismiss).not.toBeNull();
    await act(async () => dismiss!.click());
    await settle(() => !host.textContent!.includes('这张素材已不存在'));
    expect(host.textContent).not.toContain('MATERIAL_NOT_FOUND');
  } finally { await act(async () => root.unmount()); host.remove(); delete window.inknoteCapture; restoreCanvas(); vi.unstubAllGlobals(); library.close(); await rm(folder, { recursive: true, force: true }); }
});
