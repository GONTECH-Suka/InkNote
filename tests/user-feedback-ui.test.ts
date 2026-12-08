// @vitest-environment jsdom
import { act } from 'react';
import { expect, test } from 'vitest';
import { workbenchPage } from './support/workbench-page';
import { installBrowserCanvas } from './support/browser-canvas';

test('pasting an empty clipboard explains what to do without exposing a service error code', async () => {
  const p = await workbenchPage();
  try {
    window.inknote.runtime.importClipboard = async () => ({ ok: false, error: { code: 'CLIPBOARD_IMAGE_EMPTY', messageKey: 'CLIPBOARD_IMAGE_EMPTY', actions: [] } });
    await p.click('打开素材篮'); await p.click('粘贴图片');
    await p.wait(() => Boolean(p.host.querySelector('.basket-overlay .inline-notice[role="status"]')));
    expect(p.host.querySelector('.basket-overlay .inline-notice[role="status"]')!.textContent).toContain('剪贴板没有图片，请先复制图片');
    expect(p.host.querySelector('.basket-overlay .inline-notice[role="status"]')!.getAttribute('aria-label')).toBe('提示');
    expect(p.host.querySelector('[role="alert"]')).toBeNull();
    expect(p.host.textContent).not.toContain('CLIPBOARD_IMAGE_EMPTY');
    expect(p.button('粘贴图片').disabled).toBe(false);
  } finally { await p.close(); }
});

test.each(['service error', 'rejected request'])('note search keeps technical failures out of the sidebar: %s', async kind => {
  const p = await workbenchPage(), search = window.inknote.notes.search;
  const raw = kind === 'service error' ? 'FUTURE_NOTE_SEARCH_ERROR' : 'SQLITE_ERROR: SELECT body FROM notes at D:\\private\\notes.db';
  try {
    window.inknote.notes.search = async () => {
      if (kind === 'rejected request') throw Error(raw);
      return { ok: false, error: { code: raw, messageKey: raw, actions: [] } };
    };
    await p.click('搜索笔记');
    await act(async () => {
      const input = p.host.querySelector<HTMLInputElement>('input[aria-label="搜索笔记"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '关键词');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await p.wait(() => Boolean(p.host.querySelector('.error-popup[open]')));
    expect(p.host.querySelector('.error-popup')!.textContent).not.toContain(raw);
    expect(p.host.querySelector('.error-popup')!.textContent).toContain('请稍后重试');
    await p.click('知道了');
    window.inknote.notes.search = search;
    await p.click('清空筛选'); await p.wait(() => !p.host.querySelector('.error-popup'));
    expect(p.host.querySelectorAll('.list-item')).toHaveLength(2);
  } finally { window.inknote.notes.search = search; await p.close(); }
});

test('unknown model configuration errors use a friendly fallback', async () => {
  const p = await workbenchPage();
  const raw = 'NEW_PROVIDER_CONFIGURATION_FAILURE';
  const unused = async (): Promise<never> => { throw Error('unused'); };
  try {
    window.inknote.model = { getConfiguration: async () => ({ ok: false, error: { code: raw, messageKey: raw, actions: [] } }), configure: unused, test: unused, getTest: unused, cancelTest: unused };
    await p.click('设置'); await p.click('模型服务');
    await p.wait(() => Boolean(p.host.querySelector('.settings-dialog .error-popup[open]')));
    const message = p.host.querySelector('.settings-dialog .error-popup [role="alert"]')!.textContent!;
    expect(message).not.toContain(raw);
    expect(message).toContain('请稍后重试或检查模型设置');
  } finally { await p.close(); }
});

test('annotation save failures explain the problem and keep the unsaved question', async () => {
  const restore = installBrowserCanvas(), p = await workbenchPage({ images: true });
  try {
    window.inknote.materials.updateAnnotations = async () => ({ ok: false, error: { code: 'STORAGE_UNAVAILABLE', messageKey: 'STORAGE_UNAVAILABLE', actions: [] } });
    await p.click('打开素材篮'); await p.click('图片素材 1');
    await p.click('问题与批注'); await p.click('添加整图问题');
    await act(async () => {
      const input = p.host.querySelector<HTMLTextAreaElement>('textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '保存失败也不能丢失的问题');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await p.wait(() => Boolean(p.host.querySelector('.material-editor [role="alert"]')));
    const message = p.host.querySelector('.material-editor [role="alert"]')!.textContent!;
    expect(message).not.toContain('STORAGE_UNAVAILABLE');
    expect(message).toContain('检查磁盘后重试');
    expect(p.host.querySelector('textarea')!.value).toBe('保存失败也不能丢失的问题');
    expect(p.host.querySelector('[aria-label="标注保存状态"]')?.textContent).toBe('未保存');
    expect(p.button('重试保存标注')).toBeDefined();
  } finally { await p.close(); restore(); }
});

test.each(['unrecognized result', 'native exception', 'localized native exception'])('workspace failures hide technical details: %s', async kind => {
  const p = await workbenchPage();
  const raw = kind === 'unrecognized result' ? 'FUTURE_WORKSPACE_FAILURE' : kind === 'native exception' ? 'SQLITE_CORRUPT at D:\\private\\notes.db; request token=secret' : '读取 D:\\用户\\私密目录\\notes.db 失败：数据库损坏';
  try {
    window.inknote.runtime.chooseLibrary = async () => {
      if (kind !== 'unrecognized result') throw Error(raw);
      return { ok: false, error: { code: raw, messageKey: raw, actions: [] } };
    };
    await p.click('更换工作区'); await p.click('保存并选择文件夹');
    await p.wait(() => Boolean(p.host.querySelector('.confirm-dialog [role="alert"]')));
    const message = p.host.querySelector('.confirm-dialog [role="alert"]')!.textContent!;
    expect(message).not.toContain(raw);
    expect(message).toContain('操作未能完成，请稍后重试');
    expect(p.button('保存并选择文件夹').disabled).toBe(false);
  } finally { await p.close(); }
});
