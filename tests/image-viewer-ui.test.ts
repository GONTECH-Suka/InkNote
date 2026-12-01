// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { generationFixture, value } from './support/generation-fixture';
import { createEditorPreferences } from '../src/main/preferences';
import { MarkdownContent } from '../src/renderer/src/MarkdownContent';

test('a note image opens a keyboard accessible local viewer with zoom and its linked original', async () => {
  const f = await generationFixture(), host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    const cropId = randomUUID();
    value(await f.api.materials.updateAnnotations({ materialId: f.image.materialId, expectedEditSeq: 0, source: {}, annotations: { schemaVersion: 1, items: [], crops: [{ cropId, rect: { x: 0, y: 0, width: 1, height: 1 } }] } }));
    const output = value(await f.api.images.prepareOutput({ spec: { materialId: f.image.materialId, editSeq: 1, range: { cropId }, includeAnnotations: true } }));
    if (output.kind !== 'ready') throw Error('plain crop expected');
    window.inknote = { ...f.api, preferences: createEditorPreferences(join(f.folder, '.preferences')), runtime: {
      getState: async () => ({ state: 'ready', libraryEpoch: 'test' }), chooseLibrary: async () => { throw Error('unused'); },
      onStateChanged: () => () => {}, onCloseRequested: () => () => {}, confirmClose: async () => {}, copyText: async () => {}, importClipboard: async () => { throw Error('unused'); },
      getAssetUrl: async id => { value(await f.library.readAsset({ assetId: id })); return { ok: true, value: { url: `app://inknote/assets/${id}?cap=test` } }; },
    } };
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const wait = async (check: () => boolean) => { for (let i = 0; i < 200; i++) { await act(async () => { await delay(10); }); if (check()) return; } throw Error(document.body.textContent!); };
    const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.getAttribute('aria-label') === name || b.textContent === name)!;
    await act(async () => root.render(createElement(MarkdownContent, { markdown: `![截图](../assets/${output.asset.assetId}.png)` })));
    await wait(() => Boolean(host.querySelector('img')));
    const image = host.querySelector<HTMLImageElement>('img')!;
    expect(image.tabIndex).toBe(0);
    await act(async () => { image.focus(); image.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await wait(() => Boolean(document.querySelector('[aria-label="图片查看"] img')));
    expect(document.querySelector('[aria-label="图片查看"] img')?.getAttribute('src')).toContain(output.asset.assetId);
    await act(async () => button('放大图片').click());
    expect(document.querySelector('[aria-label="缩放比例"]')?.textContent).toBe('125%');
    await act(async () => button('查看原图').click());
    await wait(() => document.querySelector('[aria-label="图片查看"] img')?.getAttribute('src')?.includes(f.image.asset.assetId) === true);
    await act(async () => document.querySelector('dialog')!.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true })));
    expect(document.querySelector('[aria-label="图片查看"]')).toBeNull();
    expect(document.activeElement).toBe(image);
    await act(async () => root.render(createElement(MarkdownContent, { markdown: '![外部图片](https://example.invalid/image.png)' })));
    expect(host.querySelector('img')).toBeNull(); expect(host.textContent).toContain('外部或未知图片已禁用');
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); await f.close(); }
});
