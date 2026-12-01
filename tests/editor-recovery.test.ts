// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';
import { openLibrary } from '../src/service/library';
import { disk } from '../src/service/storage/files';
import { createEditorPreferences } from '../src/main/preferences';

test('retrying an aborted save preserves newly typed text before the autosave delay expires', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-page-retry-'));
  let blocked = true;
  const library = await openLibrary({ selectedRoot: folder, fileSystem: { ...disk, async writeAtomic(path, bytes) {
    if (blocked && path.includes('.staging')) throw new Error('disk full');
    await disk.writeAtomic(path, bytes);
  } } });
  const api = library.connect('window');
  window.inknote = { ...api, preferences: createEditorPreferences(join(folder, '.preferences')), runtime: {
    getState: async () => ({ state: 'ready', libraryEpoch: 'test' }),
    chooseLibrary: async () => ({ ok: true, value: { state: 'ready', libraryEpoch: 'test' } }),
    onStateChanged: () => () => {}, onCloseRequested: () => () => {},
    copyText: async () => {}, confirmClose: async () => {},
    importClipboard: async () => ({ ok: false, error: { code: 'UNUSED', messageKey: 'UNUSED', actions: [] } }),
    getAssetUrl: async () => ({ ok: false, error: { code: 'UNUSED', messageKey: 'UNUSED', actions: [] } }),
  } };
  // jsdom has no layout engine; editor text events still run through real CodeMirror.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const { App } = await import('../src/renderer/src/App');
  const button = (text: string) => Array.from(host.querySelectorAll('button')).find(node => node.getAttribute('aria-label') === text || node.textContent === text)!;
  async function waitFor(check: () => boolean) {
    for (let attempt = 0; attempt < 200; attempt++) { await act(async () => { await delay(5); }); if (check()) return; }
    throw new Error(`UI did not settle: ${host.textContent}`);
  }
  async function click(text: string) { await waitFor(() => Boolean(button(text)) && !button(text).disabled); await act(async () => button(text).click()); }
  function type(text: string) {
    const view = EditorView.findFromDOM(host.querySelector('.cm-editor')!)!;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  }
  try {
    await act(async () => root.render(createElement(App)));
    await waitFor(() => Boolean(button('新建笔记')));
    await click('新建笔记');
    await waitFor(() => Boolean(host.querySelector('.cm-editor')));
    await act(async () => type('# 保存前的正文'));
    await click('保存');
    await waitFor(() => Boolean(button('重试保存')));
    await act(async () => type('# 刚输入的新正文，不应丢失'));
    blocked = false;
    await click('重试保存');
    await waitFor(() => Boolean(host.querySelector('[role="alert"]')) || host.querySelector('.document-meta')?.textContent?.includes('已保存') === true);
    expect(host.querySelector('.cm-content')?.textContent).toContain('刚输入的新正文，不应丢失');
    await click('保存');
    await waitFor(() => host.querySelector('.document-meta')?.textContent?.includes('已保存') === true);
    const notes = await api.notes.search({ query: '' });
    if (!notes.ok) throw new Error(notes.error.code);
    const note = await api.notes.read({ noteId: notes.value.items[0].id });
    expect(note).toMatchObject({ ok: true, value: { bodyMarkdown: '# 刚输入的新正文，不应丢失' } });
  } finally {
    await act(async () => root.unmount()); host.remove();
    vi.useRealTimers(); vi.unstubAllGlobals(); library.close(); await rm(folder, { recursive: true, force: true });
  }
});
