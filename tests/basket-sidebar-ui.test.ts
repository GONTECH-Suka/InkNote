// @vitest-environment jsdom
import { act } from 'react';
import { expect, test } from 'vitest';
import { workbenchPage } from './support/workbench-page';
import { installBrowserCanvas } from './support/browser-canvas';

test('materials replace the note directory in the shared sidebar while the editor keeps the full workspace', async () => {
  const restore = installBrowserCanvas(), p = await workbenchPage({ images: true });
  try {
    await p.open('First');
    await act(async () => p.editor().dispatch({ changes: { from: p.editor().state.doc.length, insert: '\n\n保留这段未保存的笔记' } }));
    await p.click('收起侧栏');
    await p.click('打开素材篮'); await p.wait(() => Boolean(p.button('图片素材 2')));
    const sidebar = p.host.querySelector('.workspace-sidebar')!;
    expect(sidebar.querySelector('.material-list')).not.toBeNull();
    expect(sidebar.classList.contains('collapsed')).toBe(false);
    expect(sidebar.querySelector('[aria-label="笔记列表"]')).toBeNull();
    expect(p.host.querySelector('.workspace .material-list')).toBeNull();
    expect(sidebar.querySelector('[aria-label="筛选素材"]')).not.toBeNull();
    await p.click('图片素材 2'); await p.wait(() => Boolean(p.button('问题与批注')));
    await p.click('收起侧栏'); expect(sidebar.classList.contains('collapsed')).toBe(true);
    await p.click('打开素材篮');
    expect(sidebar.classList.contains('collapsed')).toBe(false);
    expect(p.host.querySelector('.material-editor')).not.toBeNull();
    await p.click('笔记'); await p.wait(() => !p.host.querySelector('.basket-overlay'));
    expect(sidebar.querySelector('[aria-label="笔记列表"]')).not.toBeNull();
    expect(sidebar.querySelector('.material-list')).toBeNull();
    expect(p.editor().state.doc.toString()).toContain('保留这段未保存的笔记');
    await p.click('搜索笔记');
    await act(async () => {
      const input = p.host.querySelector<HTMLInputElement>('input[aria-label="搜索笔记"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'First');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await p.click('打开素材篮'); await p.wait(() => Boolean(p.button('图片素材 1')));
    await p.click('搜索笔记'); await p.wait(() => !p.host.querySelector('.basket-overlay'));
    const search = p.host.querySelector<HTMLInputElement>('input[aria-label="搜索笔记"]')!;
    expect(search.value).toBe('First');
    expect(document.activeElement).toBe(search);
  } finally { await p.close(); restore(); }
});
