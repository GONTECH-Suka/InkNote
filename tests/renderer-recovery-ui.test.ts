// @vitest-environment jsdom
import { act } from 'react';
import { expect, test, vi } from 'vitest';
import { workbenchPage } from './support/workbench-page';

const failure = vi.hoisted(() => ({ preview: false }));
vi.mock('../src/renderer/src/CompositionPreview', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/renderer/src/CompositionPreview')>();
  return { ...actual, CompositionPreview(props: Parameters<typeof actual.CompositionPreview>[0]) {
    if (failure.preview) throw Error('Injected preview failure');
    return actual.CompositionPreview(props);
  } };
});

test('a failed note preview lets the user return to the editor with their unsaved text', async () => {
  const page = await workbenchPage();
  try {
    await page.open('First');
    const body = '# First\n\nStill editing.';
    await act(async () => {
      const editor = page.editor();
      editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: body } });
    });
    failure.preview = true;
    await page.click('笔记预览');
    expect(page.host.querySelector('.workspace-sidebar')).not.toBeNull();
    expect(page.host.querySelector('[role="alert"]')?.textContent).toContain('笔记预览暂时无法显示');
    await page.click('返回编辑');
    expect(page.editor().state.doc.toString()).toBe(body);
    failure.preview = false;
    await page.click('笔记预览');
    expect(page.host.querySelector('.composition-preview')?.textContent).toContain('Still editing.');
  } finally { failure.preview = false; await page.close(); }
});
