// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';
import { openLibrary } from '../src/service/library';
import { createEditorPreferences } from '../src/main/preferences';
import type { RuntimeState } from '../src/shared/bridge';
import type { Result } from '../src/shared/contracts';
import type { FolderImportPreview } from '../src/shared/folder-import';
const value = <T,>(r: Result<T>): T => { if (!r.ok) throw Error(r.error.code); return r.value; };
test('switching saves edits, preserves the current workspace on cancel or failure, and resets the view only on success', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-workspaces-'));
  await Promise.all(['库A', '库B'].map(name => mkdir(join(folder, name))));
  const source = join(folder, '笔记来源'); await mkdir(source); await writeFile(join(source, 'part.md'), '# 来源笔记');
  const a = await openLibrary({ selectedRoot: join(folder, '库A') }), b = await openLibrary({ selectedRoot: join(folder, '库B') });
  const aa = a.connect('window'), bb = b.connect('window'); let active = aa, selected = 'cancel', calls = 0;
  let state: RuntimeState = { state: 'noLibrary', libraryEpoch: null };
  const listeners = new Set<(state: RuntimeState) => void>();
  let finishChoosing: (result: Result<FolderImportPreview>) => void;
  async function seed(api: typeof aa, title: string) {
    const file = value(await api.drafts.open({ intent: 'create' })), lease = value(await api.drafts.acquireEditor({ draftId: file.id }));
    value(await api.drafts.save({ draftId: file.id, leaseId: lease.leaseId, editSeq: 1, content: { bodyMarkdown: `# ${title}`, attachmentAssetIds: [] } }));
    value(await api.notes.save({ draftId: file.id, expectedEditSeq: 1 })); value(await api.drafts.close({ draftId: file.id, leaseId: lease.leaseId, action: 'retain' }));
  }
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    await seed(aa, '原工作区'); await seed(bb, '第二工作区');
    const modules = Object.fromEntries(Object.entries(aa).map(([name, methods]) => [name, Object.fromEntries(Object.keys(methods).map(method => [method, (input: unknown) => (active[name as keyof typeof active] as Record<string, (input: unknown) => unknown>)[method](input)]))])) as typeof aa;
    window.inknote = { ...modules, preferences: createEditorPreferences(join(folder, '.settings')), runtime: {
      getState: async () => state, onStateChanged: (callback: (state: RuntimeState) => void) => { listeners.add(callback); return () => listeners.delete(callback); },
      chooseLibrary: async () => {
        if (state.state === 'noLibrary') {
          state = { state: 'ready', libraryEpoch: 'a', libraryPath: join(folder, '库A') };
          return { ok: true, value: state };
        }
        calls++; if (selected !== 'success') return { ok: false, error: { code: selected === 'cancel' ? 'CANCELLED' : 'LIBRARY_OPEN_FAILED', messageKey: '', actions: [] } };
        active = bb; state = { state: 'ready', libraryEpoch: 'b', libraryPath: join(folder, '库B'), workspaceChanged: true }; for (const listener of listeners) listener(state); return { ok: true, value: state }; },
      chooseImportFolder: () => new Promise(resolve => { finishChoosing = resolve; }),
      confirmFolderImport: input => a.folderImport.confirm('window', input),
      cancelFolderImport: id => a.folderImport.cancel('window', id),
      onCloseRequested: () => () => {}, confirmClose: async () => {},
      copyText: async () => {}, importClipboard: async () => { throw Error('unused'); }, getAssetUrl: async () => { throw Error('unused'); },
    } } as typeof window.inknote;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Range.prototype.getClientRects = () => [] as unknown as DOMRectList; Range.prototype.getBoundingClientRect = () => new DOMRect();
    vi.resetModules(); const { App } = await import('../src/renderer/src/App');
    const button = (name: string) => Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(node => node.getAttribute('aria-label') === name || node.textContent === name)!;
    const settle = async (check: () => boolean) => { for (let i = 0; i < 250; i++) { await act(async () => { await delay(10); }); if (check()) return; } throw Error(`UI did not settle: ${host.textContent}`); };
    const click = async (name: string) => {
      if (name === '更换工作区' && !button(name)) { await settle(() => Boolean(button('工作区'))); await act(async () => button('工作区').click()); }
      await settle(() => Boolean(button(name)) && !button(name).disabled); await act(async () => button(name).click());
    };
    await act(async () => root.render(createElement(App)));
    await settle(() => Boolean(button('选择工作区')));
    expect(host.querySelectorAll('.workspace-header .app-brand')).toHaveLength(1);
    expect(host.querySelector('.welcome')?.textContent).not.toContain('InkNote');
    await click('选择工作区');
    await click('工作区');
    expect(button('更换工作区').getAttribute('role')).toBe('menuitem');
    expect(button('导入笔记文件夹').getAttribute('role')).toBe('menuitem');
    await act(async () => button('更换工作区').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await settle(() => { const note=host.querySelector<HTMLButtonElement>('.list-item'); return Boolean(note&&!note.disabled); });
    await act(async () => host.querySelector<HTMLButtonElement>('.list-item')!.click()); await settle(() => Boolean(host.querySelector('.cm-content')));
    await act(async () => { const editor = EditorView.findFromDOM(host.querySelector('.cm-content')!)!; editor.dispatch({ changes: { from: editor.state.doc.length, insert: '\n\n切换前的新输入' } }); });
    await click('工作区'); await click('导入笔记文件夹');
    expect(host.querySelector('.folder-import-dialog')).toBeNull();
    await act(async () => finishChoosing({ ok: false, error: { code: 'CANCELLED', messageKey: 'CANCELLED', actions: [] } }));
    expect(host.querySelector('.folder-import-dialog')).toBeNull();
    await click('工作区'); await click('导入笔记文件夹');
    await act(async () => finishChoosing(await a.folderImport.prepare('window', source)));
    await settle(() => host.querySelector('.folder-import-dialog')?.textContent?.includes('笔记来源') === true);
    const preview = host.querySelector('.folder-import-dialog')!;
    expect(preview.textContent).not.toMatch(/库A \/ notes|0 处需检查|选择笔记来源文件夹/);
    expect(preview.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked).toBe(false);
    expect(preview.textContent).toContain('创建笔记集');
    expect(value(await aa.notes.search({ query: '来源笔记' })).items).toEqual([]);
    await click('确认导入'); await settle(() => host.querySelector('.folder-import-report')?.textContent?.includes('已导入 1 篇笔记和 0 张图片') === true);
    await click('关闭');
    expect(host.querySelector('.cm-content')?.textContent).toContain('切换前的新输入');
    expect(value(await aa.notes.search({ query: '来源笔记' })).items).toHaveLength(1);
    await click('更换工作区'); await click('取消'); expect(calls).toBe(0);
    await click('更换工作区'); await click('保存并选择文件夹'); await settle(() => calls === 1 && !host.querySelector('[role=alertdialog]'));
    expect(host.querySelector('.cm-content')?.textContent).toContain('切换前的新输入'); expect(value(await aa.notes.search({ query: '切换前的新输入' })).items).toHaveLength(1);
    selected = 'failure'; await click('更换工作区'); await click('保存并选择文件夹'); await settle(() => calls === 2 && Boolean(host.querySelector('[role=alert]')));
    expect(host.querySelector('.cm-content')?.textContent).toContain('切换前的新输入');
    selected = 'success'; await click('保存并选择文件夹'); await settle(() => host.querySelector('.list-item')?.textContent?.includes('第二工作区') === true);
    expect(host.querySelector('.workspace-header .app-brand')).not.toBeNull();
    expect(host.querySelector('.workspace-header')?.textContent).not.toMatch(/库A|库B/);
    expect(host.querySelector('.file-tabs')).toBeNull(); expect(host.textContent).not.toContain('编辑连接已改变');
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); a.close(); b.close(); await rm(folder, { recursive: true, force: true }); }
});
