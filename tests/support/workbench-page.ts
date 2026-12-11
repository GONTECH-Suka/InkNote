import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { vi } from 'vitest';
import sharp from 'sharp';
import { openLibrary } from '../../src/service/library';
import { createEditorPreferences } from '../../src/main/preferences';
import type { Result } from '../../src/shared/contracts';
import type { RuntimeState } from '../../src/shared/bridge';
import type { DesktopBridge } from '../../src/shared/desktop';
import type { CaptureBridge } from '../../src/shared/capture';
import type { ModelRuntime } from '../../src/shared/model';
import type { createModelTransport } from '../../src/service/model/transport';
const value = <T,>(result: Result<T>): T => { if (!result.ok) throw Error(result.error.code); return result.value; };

export async function workbenchPage(options: { desktop?: DesktopBridge; reserveClose?(): Promise<boolean>; releaseClose?(): Promise<void>;
  confirmClose?(): Promise<boolean | void>; images?: boolean;capture?:CaptureBridge;
  model?: { runtime: ModelRuntime; transport: ReturnType<typeof createModelTransport> } } = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-workbench-'));
  const library = await openLibrary({ selectedRoot: folder, modelRuntime: options.model?.runtime, modelTransport: options.model?.transport }), api = library.connect('window');
  for (const title of ['First', 'Second']) {
    const image = options.images ? value(await library.importCaptured({ importId: crypto.randomUUID(), bytes: await sharp({ create: { width: 4, height: 3, channels: 3, background: title === 'First' ? '#ff0000' : '#0000ff' } }).png().toBuffer() })) : undefined;
    if (image) { const material = value(await api.materials.get({ materialId: image.materialId })); value(await api.materials.rename({ materialId: material.id, expectedName: material.name, name: title === 'First' ? '图片素材 1' : '图片素材 2' })); }
    const file = value(await api.drafts.open({ intent: 'create' })), editor = value(await api.drafts.acquireEditor({ draftId: file.id }));
    value(await api.drafts.save({ draftId: file.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: `# ${title}${image ? `\n\n![${title}](../assets/${image.asset.assetId}.png)` : ''}`, attachmentAssetIds: [] } }));
    value(await api.notes.save({ draftId: file.id, expectedEditSeq: 1 })); value(await api.drafts.close({ draftId: file.id, leaseId: editor.leaseId, action: 'retain' }));
  }
  let listener: (state: RuntimeState) => void = () => {};
  const previousCapture=window.inknoteCapture;window.inknoteCapture=options.capture;
  const copied: string[] = [];
  let quitRequest = () => {};
  window.inknote = { ...api, desktop: options.desktop, preferences: createEditorPreferences(join(folder, '.preferences')),
    ...(options.model ? { model: { getConfiguration: async () => ({ ok: true as const, value: await options.model!.runtime.getConfiguration() }),
      configure: async () => { throw Error('unused'); }, test: api.generation.test, getTest: api.generation.get, cancelTest: api.generation.cancel } } : {}), runtime: {
    getState: async () => ({ state: 'ready', libraryEpoch: 'one' }), onStateChanged: callback => { listener = callback; return () => {}; },
    onNotesChanged: callback => library.onNotesChanged(callback),
    reserveClose: options.reserveClose, releaseClose: options.releaseClose,
    onCloseRequested: callback => { quitRequest = callback; return () => {}; }, confirmClose: options.confirmClose ?? (async () => {}), copyText: async text => { copied.push(text); },
    chooseLibrary: async () => { throw Error('unused'); }, importClipboard: async () => { throw Error('unused'); },
    getAssetUrl: async assetId => ({ ok: true, value: { url: `data:image/png;base64,${Buffer.from(value(await library.readAsset({ assetId })).bytes).toString('base64')}` } }),
    getGenerationImageUrl: async input => { const image = value(await library.readPreviewImage('window', input)); return { ok: true, value: { url: `data:${image.mime};base64,${Buffer.from(image.bytes).toString('base64')}` } }; },
  } };
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Range.prototype.getClientRects = () => [] as unknown as DOMRectList; Range.prototype.getBoundingClientRect = () => new DOMRect();
  vi.resetModules(); const { App } = await import('../../src/renderer/src/App');
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  const wait = async (check: () => boolean) => { for (let n = 0; n < 300; n++) { await act(async () => { await delay(10); }); if (check()) return; } throw Error(`UI did not settle: ${host.textContent}`); };
  const button = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.getAttribute('aria-label') === name || b.textContent === name)!;
  const click = async (name: string) => {
    if (name === '更换工作区' && !button(name) && button('工作区')) await act(async () => button('工作区').click());
    await wait(() => Boolean(button(name)) && !button(name).disabled);
    await act(async () => button(name).click());
  };
  const editor = () => EditorView.findFromDOM(host.querySelector('.cm-content')!)!;
  await act(async () => root.render(createElement(App)));
  await wait(() => [...host.querySelectorAll<HTMLButtonElement>('.list-item')].some(b => !b.disabled));
  return { host, api, folder, library, copied, button, click, wait, editor,
    async importImage(materialCollectionId?: string) { return value(await library.importCaptured({ importId: crypto.randomUUID(), materialCollectionId, bytes: await sharp({ create: { width: 8, height: 6, channels: 3, background: '#ffffff' } }).png().toBuffer() })); },
    async requestQuit() { await act(async () => quitRequest()); },
    async open(title: string) {
      await wait(() => [...host.querySelectorAll<HTMLButtonElement>('.list-item')].some(b => b.title === title && !b.disabled));
      await act(async () => [...host.querySelectorAll<HTMLButtonElement>('.list-item')].find(b => b.title === title)!.click());
      await wait(() => host.querySelector('.cm-content')?.textContent?.includes(title) === true && !button('新建笔记').disabled);
    },
    async state(next: RuntimeState) { await act(async () => listener(next)); },
    async close() { await act(async () => root.unmount()); host.remove();window.inknoteCapture=previousCapture; vi.unstubAllGlobals(); library.close(); await rm(folder, { recursive: true, force: true }); },
  };
}
