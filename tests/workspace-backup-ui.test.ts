// @vitest-environment jsdom
import { act } from 'react';
import { expect, test } from 'vitest';
import { workbenchPage } from './support/workbench-page';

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
    await page.click('工作区数据'); await page.click('备份当前工作区');
    await page.wait(() => called && page.host.textContent!.includes('工作区备份已保存。'));
    expect(bodyAtBackup).toBe('First');
    expect(page.host.querySelector('[aria-label="工作区数据"]')?.textContent).toContain('工作区备份已保存。');
    await page.click('完成'); expect(page.editor().state.doc.toString()).toContain('备份前未保存的正文');
  } finally { await page.close(); }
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

test('a workspace identity error appears once when the picker reports both a runtime update and a failed result', async () => {
  const page = await workbenchPage();
  const errorCode = 'WORKSPACE_IDENTITY_MISSING', message = '缺少工作区标识。请选择完整工作区，或导入备份。';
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
    await page.click('关闭工作区提示');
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
