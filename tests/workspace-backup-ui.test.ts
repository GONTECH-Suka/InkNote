// @vitest-environment jsdom
import { act } from 'react';
import { expect, test, vi } from 'vitest';
import { EditorView } from '@codemirror/view';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { workbenchPage } from './support/workbench-page';

const disconnected = { state: 'unavailable', libraryEpoch: null, errorCode: 'WORKSPACE_DISCONNECTED' } as const;

test('disconnecting before the merge autosaves keeps the new merge text available to copy', async () => {
  const page = await workbenchPage();
  try {
    await page.open('First');
    const notes = join(page.folder, 'notes');
    const file = join(notes, (await readdir(notes)).find(name => name.startsWith('First--'))!);
    await act(async () => page.editor().dispatch({ changes: { from: 0, to: page.editor().state.doc.length, insert: '# Local' } }));
    await writeFile(file, '# Externally edited');
    await page.click('查看差异');
    const merge = EditorView.findFromDOM(page.host.querySelector<HTMLElement>('[aria-label="软件内修改"]')!)!;
    const suffix = '\n\nOnly in the merge editor';
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => merge.dispatch({ changes: { from: merge.state.doc.length, insert: suffix } }));
    await page.state(disconnected);
    vi.useRealTimers();
    await page.click('知道了');
    await page.click('复制当前笔记');
    expect(page.button('复制合并内容')).toBeDefined();
    await page.click('复制合并内容');
    expect(page.copied).toEqual(['# Local', '# Local' + suffix]);
  } finally { vi.useRealTimers(); await page.close(); }
});

test('disconnecting during a material action leaves the workspace picker and open tabs available', async () => {
  const page = await workbenchPage();
  let finish!: (result: Awaited<ReturnType<typeof window.inknote.runtime.importClipboard>>) => void;
  const pending = new Promise<Awaited<ReturnType<typeof window.inknote.runtime.importClipboard>>>(resolve => { finish = resolve; });
  let entered = false;
  window.inknote.runtime.importClipboard = () => { entered = true; return pending; };
  try {
    await page.open('First');
    await page.click('打开素材篮');
    await page.click('粘贴图片');
    await page.wait(() => entered);
    await page.state(disconnected);
    await page.click('知道了');
    expect(page.button('工作区').disabled).toBe(false);
    expect(page.button('关闭First').disabled).toBe(false);
    await act(async () => finish({ ok: false, error: { code: 'WORKSPACE_DISCONNECTED', actions: [], messageKey: 'WORKSPACE_DISCONNECTED' } }));
    expect(page.button('工作区').disabled).toBe(false);
  } finally { await page.close(); }
});

test('backing up from settings saves manual edits first, keeps the note open and reports success beside the backup action', async () => {
  const page = await workbenchPage(); let bodyAtBackup = '', called = false;
  window.inknote.runtime.backupLibrary = async () => {
    called = true;
    const result = await page.api.notes.search({ query: '备份前未保存的正文' });
    if (result.ok) bodyAtBackup = result.value.items[0]?.title ?? '';
    return { ok: true, value: { destination: 'D:\\backup.inknote' } };
  };
  window.inknote.runtime.importLibrary = async () => ({ ok: false, error: { code: 'CANCELLED', messageKey: 'CANCELLED', actions: [] } });
  try {
    await page.open('First');
    await act(async () => page.editor().dispatch({ changes: { from: page.editor().state.doc.length, insert: '\n\n备份前未保存的正文' } }));
    await page.click('设置');
    const navigation = page.host.querySelector('[aria-label="设置分类"]')!;
    expect([...navigation.querySelectorAll('button')].map(button => button.textContent)).toEqual(['通用', '工作区数据', '模型服务']);
    expect(page.host.querySelector('[aria-label="通用设置"]')?.textContent).not.toContain('备份当前工作区');
    await page.click('工作区数据');
    const workspace = page.host.querySelector<HTMLElement>('[aria-label="工作区数据"]')!;
    expect(workspace.hidden).toBe(false);
    expect(workspace.textContent).toContain('备份当前工作区');
    expect(workspace.textContent).toContain('导入工作区');
    expect(page.host.querySelector('.settings-breadcrumb')?.textContent).toContain('工作区数据');
    expect(page.host.querySelector('.settings-footer')?.textContent).not.toContain('模型配置');
    await page.click('通用'); expect(workspace.hidden).toBe(true);
    await page.click('工作区数据');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await page.click('备份当前工作区');
    await page.wait(() => called && page.host.textContent!.includes('工作区备份已保存'));
    expect(bodyAtBackup).toBe('First');
    expect(page.host.querySelector('[aria-label="工作区数据"]')?.textContent).toContain('工作区备份已保存');
    expect(workspace.querySelector('[role=status] button[aria-label="关闭提示"]')).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(4999); });
    expect(workspace.textContent).toContain('工作区备份已保存');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    await act(async () => { await vi.advanceTimersByTimeAsync(240); });
    expect(workspace.textContent).not.toContain('工作区备份已保存');
    await page.click('完成'); expect(page.editor().state.doc.toString()).toContain('备份前未保存的正文');
  } finally { vi.useRealTimers(); await page.close(); }
});

test('a missing workspace path shows a dismissible error and opening its new location restores the existing note list', async () => {
  const page = await workbenchPage();
  window.inknote.runtime.chooseLibrary = async () => ({ ok: true, value: { state: 'ready', libraryEpoch: 'one' } });
  try {
    await page.state({ state: 'unavailable', libraryEpoch: null, errorCode: 'ENOENT' });
    const dialog = page.host.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain('找不到工作区');
    expect(dialog?.textContent).toContain('工作区信息已保留');
    await page.click('知道了'); expect(page.host.querySelector('[role="alertdialog"]')).toBeNull();
    await page.click('更换工作区'); await page.open('First');
    expect(page.editor().state.doc.toString()).toBe('# First');
  } finally { await page.close(); }
});

test('losing an open workspace shows one warning and keeps unsaved text available until the user switches', async () => {
  const page = await workbenchPage();
  let picks = 0;
  window.inknote.runtime.chooseLibrary = async () => {
    picks++;
    if (picks === 1) return { ok: false, error: { code: 'CANCELLED', messageKey: 'CANCELLED', actions: [] } };
    const next = { state: 'ready', libraryEpoch: 'two' } as const;
    window.inknote.runtime.getState = async () => next;
    return { ok: true, value: next };
  };
  try {
    await page.open('First');
    const text = '# First\n\nKeep this edit';
    await act(async () => page.editor().dispatch({ changes: { from: 0, to: page.editor().state.doc.length, insert: text } }));
    await page.state({ state: 'unavailable', libraryEpoch: null, errorCode: 'WORKSPACE_DISCONNECTED' });
    expect([...page.host.querySelectorAll('[role="alert"]')].map(node => node.textContent)).toEqual(['工作区已断开，请重新选择工作区']);
    expect(page.button('保存').disabled).toBe(true);
    await page.click('知道了');
    await page.click('复制当前笔记');
    expect(page.copied).toEqual([text]);
    await page.click('更换工作区');
    await page.click('取消');
    expect(picks).toBe(0);
    expect(page.editor().state.doc.toString()).toBe(text);
    await page.click('更换工作区'); await page.click('选择工作区');
    await page.wait(() => !page.button('工作区').disabled);
    expect(page.editor().state.doc.toString()).toBe(text);
    await page.click('更换工作区'); await page.click('选择工作区');
    await page.open('Second');
    expect(page.editor().state.doc.toString()).toBe('# Second');
  } finally { await page.close(); }
});

test('a workspace identity error appears once when the picker reports both a runtime update and a failed result', async () => {
  const page = await workbenchPage();
  const errorCode = 'WORKSPACE_IDENTITY_MISSING', message = '缺少工作区标识，请选择完整工作区或导入备份';
  const unavailable = { state: 'unavailable', libraryEpoch: null, errorCode } as const;
  window.inknote.runtime.chooseLibrary = async () => {
    await page.state(unavailable);
    return { ok: false, error: { code: errorCode, messageKey: errorCode, actions: [] } };
  };
  try {
    await page.state(unavailable);
    await page.click('更换工作区');
    await page.wait(() => !page.button('更换工作区').disabled);
    expect([...page.host.querySelectorAll('[role="alert"]')].map(node => node.querySelector('span')?.textContent ?? node.textContent)).toEqual([message]);
    await page.click('关闭错误提示');
    expect(page.host.querySelector('[role="alert"]')).toBeNull();
    await page.click('更换工作区');
    await page.wait(() => Boolean(page.host.querySelector('[role="alert"]')));
    expect(page.host.querySelectorAll('[role="alert"]')).toHaveLength(1);
  } finally { await page.close(); }
});

test('a failed workspace switch puts the error in the confirmation dialog and leaves the active note open', async () => {
  const page = await workbenchPage();
  window.inknote.runtime.chooseLibrary = async () => ({ ok: false, error: {
    code: 'WORKSPACE_IDENTITY_MISSING', messageKey: 'WORKSPACE_IDENTITY_MISSING', actions: [],
  } });
  try {
    await page.open('First');
    await page.click('更换工作区');
    await page.click('保存并选择文件夹');
    await page.wait(() => Boolean(page.host.querySelector('[role="alertdialog"] [role="alert"]')));
    expect(page.host.querySelectorAll('[role="alert"]')).toHaveLength(1);
    await page.click('取消');
    expect(page.editor().state.doc.toString()).toBe('# First');
  } finally { await page.close(); }
});
