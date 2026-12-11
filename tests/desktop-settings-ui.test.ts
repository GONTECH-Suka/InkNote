// @vitest-environment jsdom
import { act } from 'react';
import { expect, test, vi } from 'vitest';
import type { DesktopState } from '../src/shared/desktop';
import { workbenchPage } from './support/workbench-page';

test('shortcut failure is visible in the header and settings, and retry clears it without losing edits', async () => {
  let registered = false, listener: (state: DesktopState) => void = () => {};
  const state = (): DesktopState => ({ trayAvailable: true, screenshotShortcutRegistered: registered });
  const setModalWindowControls = vi.fn(async () => {});
  const page = await workbenchPage({ desktop: {
    showWindow: async () => {},
    setModalWindowControls,
    getState: async () => state(), onStateChanged: callback => { listener = callback; return () => {}; },
    retryScreenshotShortcut: async () => { const next = state(); listener(next); return next; },
  } });
  try {
    await page.open('First');
    await act(async () => page.editor().dispatch({ changes: { from: page.editor().state.doc.length, insert: '\n\n未保存的输入' } }));
    expect(page.button('截图快捷键未启用')).toBeDefined();
    await page.click('截图快捷键未启用');
    expect(setModalWindowControls.mock.calls).toEqual([[true]]);
    const settings = page.host.querySelector('[aria-label="通用设置"]')!;
    expect(settings.textContent).toContain('Ctrl + Alt + I');
    expect(settings.textContent).toContain('快捷键可能被占用');
    expect(settings.textContent).toContain('托盘');
    await page.click('重新尝试');
    expect(page.button('截图快捷键未启用')).toBeDefined();
    registered = true; await page.click('重新尝试');
    await page.wait(() => !page.button('截图快捷键未启用'));
    expect(settings.textContent).toContain('已启用');
    await page.click('完成'); expect(page.editor().state.doc.toString()).toContain('未保存的输入');
    expect(setModalWindowControls.mock.calls).toEqual([[true], [false]]);
  } finally { await page.close(); }
});
