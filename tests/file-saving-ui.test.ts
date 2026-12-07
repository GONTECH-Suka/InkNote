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
import { disk } from '../src/service/storage/files';
function value<T>(result: Result<T>): T { if (!result.ok) throw Error(result.error.code); return result.value; }

test('notes edit directly: manual Ctrl+S, persisted automatic saving, and confirm or cancel on closing a dirty file', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-file-ui-'));
  let pauseWrite = false, releaseWrite = () => {}, writeStarted = () => {};
  const library = await openLibrary({ selectedRoot: folder, fileSystem: { ...disk, async writeAtomic(path, bytes) {
    if (pauseWrite && !path.includes('.staging')) { pauseWrite = false; writeStarted(); await new Promise<void>(resolve => { releaseWrite = resolve; }); }
    await disk.writeAtomic(path, bytes);
  } } });
  const api = library.connect('window'), preferences = createEditorPreferences(join(folder, '.preferences'));
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    const record = value(await api.drafts.open({ intent: 'create' })); const editor = value(await api.drafts.acquireEditor({ draftId: record.id }));
    value(await api.drafts.save({ draftId: record.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: '# 文件笔记\n\n原正文', attachmentAssetIds: [] } }));
    const saved = value(await api.notes.save({ draftId: record.id, expectedEditSeq: 1 }));
    value(await api.drafts.close({ draftId: record.id, leaseId: editor.leaseId, action: 'retain' }));
    window.inknote = { ...api, preferences, runtime: { getState: async () => ({ state: 'ready', libraryEpoch: 'test' }), chooseLibrary: async () => { throw Error('unused'); },
      onStateChanged: () => () => {}, onCloseRequested: () => () => {}, copyText: async () => {}, confirmClose: async () => {},
      importClipboard: async () => { throw Error('unused'); }, getAssetUrl: async () => ({ ok: false, error: { code: 'TEST_NO_BROWSER_RESOURCE', messageKey: 'TEST_NO_BROWSER_RESOURCE', actions: [] } }) } };
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Range.prototype.getClientRects = () => [] as unknown as DOMRectList; Range.prototype.getBoundingClientRect = () => new DOMRect();
    const { App } = await import('../src/renderer/src/App');
    const button = (name: string) => Array.from(host.querySelectorAll('button')).find(node => node.getAttribute('aria-label') === name || node.textContent === name)!;
    async function click(name: string) { expect(button(name), name).toBeDefined(); await act(async () => button(name).click()); }
    async function settle(check: () => boolean) { for (let i = 0; i < 240; i++) { await act(async () => { await delay(10); }); if (check()) return; } throw Error(`UI did not settle: ${host.textContent}`); }
    async function type(body: string) { await act(async () => { const view = EditorView.findFromDOM(host.querySelector('.cm-content')!)!; view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: body } }); }); }
    async function selectMode(mode: string) {
      await click('设置'); const select = host.querySelector<HTMLSelectElement>('[aria-label="保存方式"]')!;
      await act(async () => { select.value = mode; select.dispatchEvent(new Event('change', { bubbles: true })); });
      await settle(() => !button('完成').disabled); await click('完成');
    }
    await act(async () => root.render(createElement(App))); await settle(() => { const note=host.querySelector<HTMLButtonElement>('.list-item');return Boolean(note&&!note.disabled); });
    await act(async () => host.querySelector<HTMLButtonElement>('.list-item')!.click());
    await settle(() => Boolean(host.querySelector('.cm-content')));
    expect(host.textContent).not.toContain('草稿');
    const markdown = '# 文件笔记\n\n- **手动的新正文**\n\n普通文本里的 # 和 -';
    await type(markdown);
    const editorContent = host.querySelector('.cm-content')!;
    await settle(() => Boolean(editorContent.querySelector('.cm-md-strong')));
    expect(editorContent.querySelector('.cm-md-heading:not(.cm-md-marker)')?.textContent).toContain('文件笔记');
    expect(editorContent.querySelector('.cm-md-strong:not(.cm-md-marker)')?.textContent).toContain('手动的新正文');
    expect([...editorContent.querySelectorAll('.cm-md-marker')].map(node => node.textContent)).toEqual(['#', '-', '**', '**']);
    expect(editorContent.querySelector('.cm-line:last-child')?.querySelector('.cm-md-marker')).toBeNull();
    await act(async () => { await delay(1200); });
    expect(value(await api.notes.read({ noteId: saved.noteId! })).bodyMarkdown).toContain('原正文');
    expect(host.querySelector('.document-meta')?.textContent).toContain('未保存');
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true })));
    await settle(() => host.querySelector('.document-meta')?.textContent?.includes('已保存') === true);
    expect(host.querySelector('.cm-content')).not.toBeNull();
    expect(value(await api.notes.read({ noteId: saved.noteId! })).bodyMarkdown).toBe(markdown);
    await selectMode('auto'); await type('# 文件笔记\n\n自动的新正文');
    await settle(() => host.querySelector('.document-meta')?.textContent?.includes('已保存') === true);
    expect(value(await api.notes.read({ noteId: saved.noteId! })).bodyMarkdown).toContain('自动的新正文');
    expect(value(await createEditorPreferences(join(folder, '.preferences')).get()).saveMode).toBe('auto');
    const started = new Promise<void>(resolve => { writeStarted = resolve; }); pauseWrite = true;
    await type('# 文件笔记\n\n慢保存的第一段'); await act(async () => { await started; });
    expect(host.querySelector('.cm-content')?.getAttribute('contenteditable')).toBe('true');
    await type('# 文件笔记\n\n保存期间继续输入的第二段'); await act(async () => { await delay(1200); releaseWrite(); });
    await settle(() => host.querySelector('.document-meta')?.textContent?.includes('已保存') === true);
    expect(value(await api.notes.read({ noteId: saved.noteId! })).bodyMarkdown).toContain('保存期间继续输入的第二段');
    expect(button('从剪贴板加入图片')).toBeUndefined();
    await selectMode('manual'); await type('# 文件笔记\n\n关闭前要保存的新内容');
    const close = host.querySelector<HTMLButtonElement>('button[aria-label="关闭文件笔记"]')!;
    await act(async () => close.click());
    const prompt = host.querySelector('[role="alertdialog"]')!;
    expect(prompt.textContent).toBe('是否保存更改？取消确认');
    await click('取消'); expect(host.querySelector('.cm-content')?.textContent).toContain('关闭前要保存的新内容');
    expect(value(await api.notes.read({ noteId: saved.noteId! })).bodyMarkdown).toContain('保存期间继续输入的第二段');
    await act(async () => close.click()); await click('确认'); await settle(() => !host.querySelector('.cm-content'));
    expect(value(await api.notes.read({ noteId: saved.noteId! })).bodyMarkdown).toContain('关闭前要保存的新内容');
  } finally { releaseWrite(); await act(async () => root.unmount()); await preferences.get(); host.remove(); vi.unstubAllGlobals(); library.close(); await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
}, 15000);
