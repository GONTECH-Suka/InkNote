// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { generationFixture, value } from './support/generation-fixture';
import { disk } from '../src/service/storage/files';
import { createModelTransport } from '../src/service/model/transport';
import { createEditorPreferences } from '../src/main/preferences';
import { GenerationDialog } from '../src/renderer/src/GenerationDialog';

test('a pending candidate appears automatically after saving the note completes local persistence without another model request', async () => {
  let blocked = true;
  const f = await generationFixture({ modelTransport: createModelTransport({ allowBrowser: true }), fileSystem: { ...disk, async writeAtomic(path, bytes) {
    if (blocked && path.includes('generation-results')) throw Error('disk blocked'); await disk.writeAtomic(path, bytes);
  } } });
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    const preview = value(await f.prepare()), job = value(await f.api.generation.start({ previewId: preview.previewId }));
    expect((await f.wait(job.jobId)).state).toBe('persistencePending');
    window.inknote = { ...f.api, preferences: createEditorPreferences(join(f.folder, '.preferences')), model: {
      getConfiguration: async () => ({ ok: true, value: await f.modelRuntime.getConfiguration() }), configure: async () => { throw Error('unused'); },
      test: input => f.api.generation.test(input), getTest: input => f.api.generation.get(input), cancelTest: input => f.api.generation.cancel(input),
    }, runtime: { getState: async () => ({ state: 'ready', libraryEpoch: 'test' }), chooseLibrary: async () => { throw Error('unused'); },
      onStateChanged: () => () => {}, onCloseRequested: () => () => {}, confirmClose: async () => {}, copyText: async () => {}, importClipboard: async () => { throw Error('unused'); },
      getAssetUrl: async id => ({ ok: true, value: { url: `data:image/png;base64,${Buffer.from(value(await f.library.readAsset({ assetId: id })).bytes).toString('base64')}` } }),
    } };
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const wait = async (check: () => boolean) => { for (let i = 0; i < 200; i++) { await act(async () => { await delay(10); }); if (check()) return; } throw Error(`UI did not settle: ${host.textContent}`); };
    await act(async () => root.render(createElement(GenerationDialog, { draftId: f.file.id, expectedDraftSeq: 1, initialMarkdown: '# 原始记录', currentMarkdown: '# 原始记录',
      onClose() {}, onAppend() {}, onInsert() {}, onReplace() {}, onTitle() {}, onSettings() {}, onCancelPlacement() {}, onPrepare: async () => ({ seq: 1, markdown: '# 原始记录' }), adoptionVersion: 0, lastAdoption: null, editingDisabled: false, onBeforeAction: action => action(),
    })));
    await wait(() => host.textContent?.includes('结果尚未保存在本地') === true);
    blocked = false; value(await f.api.notes.save({ draftId: f.file.id, expectedEditSeq: 1 }));
    await wait(() => Boolean(host.querySelector('[aria-label="AI 候选完整预览"]')));
    expect(host.textContent).toContain('图片要点'); expect(host.textContent).not.toContain('结果尚未保存在本地');
    expect(f.requests).toHaveLength(1);
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); await f.close(); }
});
