// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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
test('typing and saving Markdown update text without replacing or reloading an unchanged preview image', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-preview-stable-')); const library = await openLibrary({ selectedRoot: folder }); const api = library.connect('window');
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  let assetRequests = 0;
  try {
    const image = value(await library.importCaptured({ importId: randomUUID(), bytes: await sharp({ create: { width: 2, height: 2, channels: 3, background: '#ffffff' } }).png().toBuffer() }));
    const file = value(await api.drafts.open({ intent: 'create' })), editor = value(await api.drafts.acquireEditor({ draftId: file.id }));
    const initial = `# 有图的笔记\n\n![截图](../assets/${image.asset.assetId}.png)\n\n正在输入`;
    value(await api.drafts.save({ draftId: file.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: initial, attachmentAssetIds: [] } }));
    value(await api.notes.save({ draftId: file.id, expectedEditSeq: 1 })); value(await api.drafts.close({ draftId: file.id, leaseId: editor.leaseId, action: 'retain' }));
    window.inknote = { ...api, preferences: createEditorPreferences(join(folder, '.preferences')), runtime: {
      getState: async () => ({ state: 'ready', libraryEpoch: 'test' }), chooseLibrary: async () => { throw Error('unused'); },
      onStateChanged: () => () => {}, onCloseRequested: () => () => {}, copyText: async () => {}, confirmClose: async () => {}, importClipboard: async () => { throw Error('unused'); },
      getAssetUrl: async assetId => {
        const asset = value(await library.inspectAsset({ assetId })); assetRequests++;
        return asset.availability === 'ready' ? { ok: true, value: { url: `app://inknote/assets/${assetId}?cap=${assetRequests}` } } :
          { ok: false, error: { code: 'IMAGE_NOT_READY', messageKey: 'IMAGE_NOT_READY', actions: [] } };
      },
    } };
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Range.prototype.getClientRects = () => [] as unknown as DOMRectList; Range.prototype.getBoundingClientRect = () => new DOMRect();
    const { App } = await import('../src/renderer/src/App');
    async function settle(check: () => boolean) { for (let i = 0; i < 200; i++) { await act(async () => { await delay(5); }); if (check()) return; } throw Error(`preview did not settle: ${host.textContent}`); }
    await act(async () => root.render(createElement(App))); await settle(() => {const note=host.querySelector<HTMLButtonElement>('.list-item');return Boolean(note&&!note.disabled);});
    await act(async () => host.querySelector<HTMLButtonElement>('.list-item')!.click()); await settle(() => Boolean(host.querySelector('.preview img')));
    const original = host.querySelector<HTMLImageElement>('.preview img')!, url = original.src, initialRequests = assetRequests;
    const view = EditorView.findFromDOM(host.querySelector('.cm-content')!)!;
    for (const character of '连续修改这段正文') await act(async () => view.dispatch({ changes: { from: view.state.doc.length, insert: character } }));
    await settle(() => Boolean(host.querySelector('.preview img')));
    expect(host.querySelector('.preview article')?.textContent).toContain('连续修改这段正文');
    expect(host.querySelector('.preview img')).toBe(original);
    expect(original.src).toBe(url); expect(assetRequests).toBe(initialRequests);
    await act(async () => view.dispatch({ changes: { from: 0, insert: '在图片前补充一段说明。\n\n' } }));
    await settle(() => Boolean(host.querySelector('.preview img')));
    expect(host.querySelector('.preview img')).toBe(original); expect(assetRequests).toBe(initialRequests);
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true })));
    await settle(() => host.querySelector('.document-meta')?.textContent?.includes('已保存') === true);
    expect(host.querySelector('.preview img')).toBe(original); expect(assetRequests).toBe(initialRequests);
    const nextBytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#0000ff' } }).png().toBuffer();
    const next = value(await library.importCaptured({ importId: randomUUID(), bytes: nextBytes }));
    await act(async () => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: `![新图片](../assets/${next.asset.assetId}.png)\n\n更新后的文字` } }));
    await settle(() => host.querySelector<HTMLImageElement>('.preview img')?.src.includes(next.asset.assetId) === true);
    expect(assetRequests).toBe(initialRequests + 1);
    const nextImage = host.querySelector('.preview img');
    await act(async () => view.dispatch({ changes: { from: 0, insert: '![外部图](https://example.invalid/blocked.png)\n\n' } }));
    expect(host.querySelectorAll('.preview img')).toHaveLength(1);
    expect(host.querySelector('.preview img')).toBe(nextImage);
    expect(host.querySelector('.preview article')?.textContent).toContain('外部或未知图片已禁用');
    expect(assetRequests).toBe(initialRequests + 1);
    await rm(join(folder, 'assets', 'screenshots', `${next.asset.assetId}.png`));
    await act(async () => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '暂时移除图片引用' } }));
    await act(async () => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: `![缺失图片](../assets/${next.asset.assetId}.png)` } }));
    await settle(() => host.querySelector('.preview article')?.textContent?.includes('图片缺失或不可读') === true);
    await writeFile(join(folder, 'assets', 'screenshots', `${next.asset.assetId}.png`), nextBytes);
    await act(async () => Array.from(host.querySelectorAll<HTMLButtonElement>('.preview button')).find(button => button.textContent === '重新读取')!.click());
    await settle(() => Boolean(host.querySelector('.preview img')));
    expect(host.querySelector<HTMLImageElement>('.preview img')!.src).toContain(next.asset.assetId);
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); library.close(); await rm(folder, { recursive: true, force: true }); }
});
