// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';
import { openLibrary } from '../src/service/library';
import { createEditorPreferences } from '../src/main/preferences';
import type { Result } from '../src/shared/contracts';
function value<T>(result: Result<T>): T { if (!result.ok) throw Error(result.error.code); return result.value; }
test('legacy unsaved content is restored as open files across all pages without publishing it', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-restored-files-')); const library = await openLibrary({ selectedRoot: folder }); const api = library.connect('window');
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    vi.useFakeTimers({ toFake: ['Date'] });
    for (let index = 0; index < 201; index++) {
      vi.setSystemTime(new Date(1_600_000_000_000 + index));
      const file = value(await api.drafts.open({ intent: 'create' })), editor = value(await api.drafts.acquireEditor({ draftId: file.id }));
      value(await api.drafts.save({ draftId: file.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: index === 0 ? '# 最早的内容' : `# 未保存内容 ${index}`, attachmentAssetIds: [] } }));
      value(await api.drafts.close({ draftId: file.id, leaseId: editor.leaseId, action: 'retain' }));
    }
    vi.useRealTimers(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList; Range.prototype.getBoundingClientRect = () => new DOMRect();
    window.inknote = { ...api, preferences: createEditorPreferences(join(folder, '.preferences')), runtime: {
      getState: async () => ({ state: 'ready', libraryEpoch: 'test' }), chooseLibrary: async () => { throw Error('unused'); },
      onStateChanged: () => () => {}, onCloseRequested: () => () => {}, copyText: async () => {}, confirmClose: async () => {},
      importClipboard: async () => { throw Error('unused'); }, getAssetUrl: async () => { throw Error('unused'); },
    } };
    const { App } = await import('../src/renderer/src/App'); await act(async () => root.render(createElement(App)));
    for (let i = 0; i < 400; i++) { await act(async () => { await delay(10); }); if (host.querySelectorAll('[role="tab"]').length === 201) break; }
    expect(host.querySelectorAll('[role="tab"]')).toHaveLength(201);
    const oldest = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(button => button.textContent?.startsWith('最早的内容'))!;
    await act(async () => oldest.click());
    expect(host.querySelector('.cm-content')?.textContent).toContain('最早的内容');
    expect(value(await api.notes.search({ query: '' })).items).toEqual([]);
    expect(host.textContent).not.toContain('草稿');
  } finally { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); library.close(); await rm(folder, { recursive: true, force: true }); }
}, 15000);
