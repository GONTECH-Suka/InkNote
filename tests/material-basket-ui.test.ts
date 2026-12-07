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
import type { Result } from '../src/shared/contracts';
function value<T>(result: Result<T>): T { if (!result.ok) throw Error(result.error.code); return result.value; }

test('basket shows reference usage, protects used selections, and confirms unused deletion', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-basket-ui-')); const library = await openLibrary({ selectedRoot: folder }); const api = library.connect('window');
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer();
    const used = value(await library.importCaptured({ importId: randomUUID(), bytes }));
    value(await library.importCaptured({ importId: randomUUID(), bytes }));
    const file = value(await api.drafts.open({ intent: 'create' })), editor = value(await api.drafts.acquireEditor({ draftId: file.id }));
    value(await api.drafts.save({ draftId: file.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: '# 图片笔记', attachmentAssetIds: [used.asset.assetId] } }));
    const saved = value(await api.notes.save({ draftId: file.id, expectedEditSeq: 1 }));
    window.inknote = { ...api, preferences: createEditorPreferences(join(folder, '.preferences')), runtime: {
      getState: async () => ({ state: 'ready', libraryEpoch: 'test' }), chooseLibrary: async () => { throw Error('unused'); }, onStateChanged: () => () => {},
      onCloseRequested: () => () => {}, copyText: async () => {}, confirmClose: async () => {},
      importClipboard: async () => { throw Error('unused'); }, getAssetUrl: async id => ({ ok: true, value: { url: `data:image/png;base64,${Buffer.from(value(await library.readAsset({ assetId: id })).bytes).toString('base64')}` } }),
    } };
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const { MaterialBasket } = await import('../src/renderer/src/MaterialBasket');
    const button = (name: string, scope: ParentNode = host) => Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find(node => node.textContent === name || node.getAttribute('aria-label') === name)!;
    async function settle(check: () => boolean) { for (let i = 0; i < 100; i++) { await act(async () => { await delay(5); }); if (check()) return; } throw Error(`UI did not settle: ${host.textContent}`); }
    await act(async () => root.render(createElement(MaterialBasket, { async onUse() {} })));
    await settle(() => host.querySelectorAll('.material-card').length === 2);
    const guide = host.querySelector<HTMLDetailsElement>('.basket-guide')!, summary = guide.querySelector('summary')!;
    await act(async () => summary.click()); expect(guide.open).toBe(true);
    await act(async () => guide.querySelector('p')!.dispatchEvent(new Event('pointerdown', { bubbles: true }))); expect(guide.open).toBe(true);
    await act(async () => host.querySelector('[aria-label="筛选素材"]')!.dispatchEvent(new Event('pointerdown', { bubbles: true }))); expect(guide.open).toBe(false);
    await act(async () => { summary.click(); summary.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(guide.open).toBe(false); expect(document.activeElement).toBe(summary);
    await settle(() => host.querySelectorAll('.material-thumbnail img').length === 2);
    expect(button('写入笔记')).toBeUndefined();
    await act(async () => button('筛选素材').click());
    expect(Array.from(host.querySelectorAll('.material-status-segments span')).map(node => node.textContent)).toEqual(['全部', '未使用', '已使用']);
    await act(async () => button('取消').click());
    const usedCard = Array.from(host.querySelectorAll('.material-card')).find(node => node.querySelector('.material-usage')?.textContent === '已使用')!;
    const unusedCard = Array.from(host.querySelectorAll('.material-card')).find(node => node.querySelector('.material-usage')?.textContent === '未使用')!;
    expect(button('删除素材', usedCard).disabled).toBe(true);
    expect(host.querySelector('.material-list input[type=checkbox]')).toBeNull();
    await act(async () => button('批量选择').click());
    expect(button('批量选择').getAttribute('aria-pressed')).toBe('true');
    await act(async () => host.querySelector<HTMLInputElement>('.select-page input')!.click());
    expect(button('写入笔记').disabled).toBe(false);
    expect(button('删除所选').disabled).toBe(true);
    await act(async () => button('取消选择').click());
    expect(button('写入笔记')).toBeUndefined();
    expect(host.querySelector('.material-list input[type=checkbox]')).toBeNull();
    expect(document.activeElement).toBe(button('批量选择'));
    await act(async () => button('批量选择').click());
    expect(host.querySelector<HTMLInputElement>('.select-page input')!.checked).toBe(false);
    await act(async () => host.querySelector<HTMLInputElement>('.select-page input')!.click());
    await act(async () => button('删除素材', unusedCard).click());
    await act(async () => button('取消').click());
    expect(value(await api.basket.list({ usage: 'all' })).items).toHaveLength(2);
    await act(async () => button('删除素材', unusedCard).click());
    await act(async () => button('确认删除').click());
    await settle(() => !host.querySelector('[role=alertdialog]') && host.querySelectorAll('.material-card').length === 1);
    expect(value(await api.basket.list({ usage: 'all' })).items.map(item => item.id)).toEqual([used.materialId]);
    const success = host.querySelector('[role=status]')!;
    expect(success.textContent).toContain('已删除素材及未引用图片');
    expect(success.querySelector('button[aria-label="关闭提示"]')).not.toBeNull();
    expect(success.querySelector('button')!.textContent).toBe('');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => success.querySelector<HTMLButtonElement>('button')!.click());
    expect(host.querySelector('[role=status]')).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(host.querySelector('[role=status]')).toBeNull();
    vi.useRealTimers();
    const note = value(await api.notes.read({ noteId: saved.noteId! }));
    value(await api.notes.remove({ noteId: note.id, expectedUpdatedAt: note.updatedAt }));
    await act(async () => button('刷新').click()); await settle(() => !button('删除素材').disabled);
    expect(host.querySelector('.material-usage')?.textContent).toBe('未使用');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => button('删除素材').click());
    await act(async () => button('确认删除').click());
    await settle(() => host.querySelectorAll('.material-card').length === 0);
    expect(host.querySelector('[role=status]')).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(host.querySelector('[role=status]')).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(host.querySelector('[role=status]')).toBeNull();
  } finally { vi.useRealTimers(); await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); library.close(); await rm(folder, { recursive: true, force: true }); }
});
