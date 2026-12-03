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

test('all notes and matching search results remain reachable beyond the first page', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-note-list-')); const library = await openLibrary({ selectedRoot: folder }); const api = library.connect('window');
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    for (let i = 0; i < 61; i++) {
      const file = value(await api.drafts.open({ intent: 'create' })), editor = value(await api.drafts.acquireEditor({ draftId: file.id }));
      value(await api.drafts.save({ draftId: file.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: `# 批量笔记 ${i}\n\n共同关键词`, attachmentAssetIds: [] } }));
      value(await api.notes.save({ draftId: file.id, expectedEditSeq: 1 })); value(await api.drafts.close({ draftId: file.id, leaseId: editor.leaseId, action: 'retain' }));
    }
    window.inknote = { ...api, preferences: createEditorPreferences(join(folder, '.preferences')), runtime: {
      getState: async () => ({ state: 'ready', libraryEpoch: 'test' }), chooseLibrary: async () => { throw Error('unused'); }, onStateChanged: () => () => {},
      onCloseRequested: () => () => {}, copyText: async () => {}, confirmClose: async () => {}, importClipboard: async () => { throw Error('unused'); }, getAssetUrl: async () => { throw Error('unused'); },
    } };
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const { App } = await import('../src/renderer/src/App');
    const more = () => Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(node => node.textContent === '加载更多笔记');
    async function settle(check: () => boolean) { for (let i = 0; i < 150; i++) { await act(async () => { await delay(5); }); if (check()) return; } throw Error(`UI did not settle: ${host.textContent}`); }
    async function allPages() {
      await settle(() => host.querySelectorAll('.list-item').length >= 50);
      expect(more(), 'first page must offer access to older notes').toBeDefined();
      await settle(() => Boolean(more()) && !more()!.disabled);
      await act(async () => more()!.click()); await settle(() => host.querySelectorAll('.list-item').length === 61);
      expect(more()).toBeUndefined();
      expect(new Set(Array.from(host.querySelectorAll('.list-item strong')).map(node => node.textContent)).size).toBe(61);
    }
    await act(async () => root.render(createElement(App))); await allPages();
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="搜索笔记"]')!.click());
    await act(async () => {
      const input = host.querySelector<HTMLInputElement>('input[aria-label="搜索笔记"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '共同关键词'); input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle(() => host.querySelectorAll('.list-item').length === 50); await allPages();
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); library.close(); await rm(folder, { recursive: true, force: true }); }
},15000); // The fixture writes 61 real Markdown files before exercising pagination.
