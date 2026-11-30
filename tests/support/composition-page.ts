import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { setTimeout as delay } from 'node:timers/promises';
import { vi } from 'vitest';
import { generationFixture, respond, value } from './generation-fixture';
import { createModelTransport } from '../../src/service/model/transport';
import { createEditorPreferences } from '../../src/main/preferences';
import { join } from 'node:path';
import type { ServerResponse } from 'node:http';

export async function compositionPage(sourceMarkdown: string, options: { handle?(response: ServerResponse, reply: () => void): void; extraAttachment?: boolean } = {}) {
  const f = await generationFixture({ modelTransport: createModelTransport({ allowBrowser: true }), handle(_body, _req, res) {
    const reply = () => respond(res, JSON.stringify({ title: '建议标题', sourceMarkdown, suggestedQuestions: [], analysisMarkdown: '', imageReports: [{ imageId: 'image_1', state: 'readable', warning: '' }] }));
    if (options.handle) options.handle(res, reply); else reply();
  } });
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  const p = value(await f.prepare()), job = value(await f.api.generation.start({ previewId: p.previewId })); await f.wait(job.jobId);
  let extraAssetId: string | undefined;
  if (options.extraAttachment) {
    const bytes = value(await f.library.readAsset({ assetId: f.image.asset.assetId })).bytes;
    const extra = value(await f.library.importCaptured({ importId: crypto.randomUUID(), bytes: Buffer.from(bytes) })); extraAssetId = extra.asset.assetId;
    const file = value(await f.api.drafts.get({ draftId: f.file.id }));
    value(await f.api.drafts.save({ draftId: file.id, leaseId: f.editor.leaseId, editSeq: file.editSeq + 1, content: { bodyMarkdown: file.bodyMarkdown, attachmentAssetIds: [...file.attachmentAssetIds, extraAssetId] } }));
  }
  const preferences = createEditorPreferences(join(f.folder, '.settings'));
  window.inknote = { ...f.api, preferences, model: {
    getConfiguration: async () => ({ ok: true, value: await f.modelRuntime.getConfiguration() }), configure: async () => { throw Error('unused'); },
    test: input => f.api.generation.test(input), getTest: input => f.api.generation.get(input), cancelTest: input => f.api.generation.cancel(input),
  }, runtime: { getState: async () => ({ state: 'ready', libraryEpoch: 'test' }), chooseLibrary: async () => { throw Error('unused'); }, onStateChanged: () => () => {}, onCloseRequested: () => () => {}, copyText: async () => {}, confirmClose: async () => {}, importClipboard: async () => { throw Error('unused'); },
    getAssetUrl: async id => ({ ok: true, value: { url: `data:image/png;base64,${Buffer.from(value(await f.library.readAsset({ assetId: id })).bytes).toString('base64')}` } }),
  } };
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Range.prototype.getClientRects = () => [] as unknown as DOMRectList; Range.prototype.getBoundingClientRect = () => new DOMRect();
  vi.resetModules(); const { App } = await import('../../src/renderer/src/App');
  const button = (name: string) => Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(node => node.textContent === name || node.getAttribute('aria-label') === name)!;
  const settle = async (check: () => boolean) => { for (let i = 0; i < 300; i++) { await act(async () => { await delay(10); }); if (check()) return; } throw Error(`UI did not settle: ${host.textContent}`); };
  const click = async (name: string) => {
    if (!button(name) && ['追加到笔记', '替换整篇笔记'].includes(name)) await act(async () => button('更多采用方式').click());
    if (!button(name) && name === '放弃候选') await act(async () => button('候选操作').click());
    await settle(() => Boolean(button(name)) && !button(name).disabled);
    await act(async () => {
      for (let parent = button(name).parentElement; parent; parent = parent.parentElement) if (parent instanceof HTMLDetailsElement && !parent.open) parent.querySelector('summary')!.click();
      button(name).click();
    });
  };
  await act(async () => root.render(createElement(App))); await settle(() => Boolean(host.querySelector('.cm-content')));
  const editor = EditorView.findFromDOM(host.querySelector('.cm-content')!)!;
  await click('AI 整理'); await settle(() => Boolean(host.querySelector('[aria-label="候选内容大纲"]')));
  return { f, host, editor, job, button, click, settle, extraAssetId,
    async select(label: string) { const input = Array.from(host.querySelectorAll<HTMLInputElement>('input[type=checkbox]')).find(node => node.getAttribute('aria-label') === `选择内容：${label}`); if (!input) throw Error(`Missing block: ${label}`); await act(async () => input.click()); },
    async close() { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); await f.close(); },
  };
}
