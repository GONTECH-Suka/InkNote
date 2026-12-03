// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';
import { openLibrary } from '../src/service/library';
import { createEditorPreferences } from '../src/main/preferences';
import type { Result } from '../src/shared/contracts';
function value<T>(result: Result<T>): T { if (!result.ok) throw Error(result.error.code); return result.value; }
test('switching open files does not save them, exit saves all only after confirmation, and deletion remains explicit', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-files-quit-')); const library = await openLibrary({ selectedRoot: folder }); const api = library.connect('window');
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  let requestQuit = () => {}; let closed = 0;
  try {
    window.inknote = { ...api, preferences: createEditorPreferences(join(folder, '.preferences')), runtime: {
      getState: async () => ({ state: 'ready', libraryEpoch: 'test' }), chooseLibrary: async () => { throw Error('unused'); }, onStateChanged: () => () => {},
      onCloseRequested: callback => { requestQuit = callback; return () => {}; }, copyText: async () => {}, confirmClose: async () => { closed++; },
      importClipboard: async () => { throw Error('unused'); }, getAssetUrl: async () => { throw Error('unused'); },
    } };
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Range.prototype.getClientRects = () => [] as unknown as DOMRectList; Range.prototype.getBoundingClientRect = () => new DOMRect();
    const { App } = await import('../src/renderer/src/App');
    const button = (name: string) => Array.from(host.querySelectorAll('button')).find(node => node.textContent === name)!;
    async function click(name: string) { await act(async () => button(name).click()); }
    async function settle(check: () => boolean) { for (let i = 0; i < 200; i++) { await act(async () => { await delay(5); }); if (check()) return; } throw Error(`UI did not settle: ${host.textContent}`); }
    async function type(text: string) { await act(async () => { const view = EditorView.findFromDOM(host.querySelector('.cm-content')!)!; view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }); }); }
    await act(async () => root.render(createElement(App))); await settle(() => !button('新建笔记').disabled);
    await click('新建笔记'); await settle(() => Boolean(host.querySelector('.cm-content'))); await type('# 第一篇\n\n未保存甲');
    await click('新建笔记'); await settle(() => host.querySelectorAll('[role=tab]').length === 2); await type('# 第二篇\n\n未保存乙');
    expect(value(await api.notes.search({ query: '' })).items).toEqual([]);
    const first = Array.from(host.querySelectorAll<HTMLButtonElement>('[role=tab]')).find(node => node.textContent?.startsWith('第一篇'))!;
    await act(async () => first.click()); expect(host.querySelector('.cm-content')?.textContent).toContain('未保存甲');
    await act(async () => requestQuit()); await settle(() => Boolean(host.querySelector('[role=alertdialog]')));
    expect(closed).toBe(0); await click('取消'); expect(host.querySelectorAll('[role=tab]')).toHaveLength(2);
    await act(async () => requestQuit()); await settle(() => Boolean(host.querySelector('[role=alertdialog]')));
    const save = Array.from(host.querySelectorAll<HTMLButtonElement>('[role=alertdialog] button')).find(node => node.textContent === '保存')!;
    await act(async () => save.click()); await settle(() => closed === 1);
    expect(value(await api.notes.search({ query: '' })).items.map(note => note.title).sort()).toEqual(['第一篇', '第二篇'].sort());
    expect(host.querySelectorAll('[role=tab]')).toHaveLength(2);
    expect(host.querySelector('.cm-content')?.textContent).toContain('未保存甲');
    await act(async () => root.render(null)); await act(async () => root.render(createElement(App)));
    await settle(() => host.querySelectorAll('.list-item').length === 2 && Array.from(host.querySelectorAll<HTMLButtonElement>('.list-item')).every(button => !button.disabled));
    const noteButton = Array.from(host.querySelectorAll<HTMLButtonElement>('.list-item')).find(node => node.querySelector('strong')?.textContent === '第一篇')!;
    await act(async () => noteButton.click()); await settle(() => Boolean(host.querySelector('.cm-content')));
    await click('更多'); await click('删除笔记'); await settle(() => Boolean(host.querySelector('[role=alertdialog]')));
    await click('取消'); expect(value(await api.notes.search({ query: '' })).items).toHaveLength(2);
    await click('更多'); await click('删除笔记'); await settle(() => Boolean(host.querySelector('[role=alertdialog]')));
    await click('确认删除'); await settle(() => !host.querySelector('[role=alertdialog]'));
    expect(value(await api.notes.search({ query: '' })).items.map(note => note.title)).toEqual(['第二篇']);
    expect(host.textContent).not.toContain('草稿');
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); library.close(); await rm(folder, { recursive: true, force: true }); }
});
