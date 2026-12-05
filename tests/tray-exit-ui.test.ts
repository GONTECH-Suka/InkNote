// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act } from 'react';
import { workbenchPage } from './support/workbench-page';
const desktop = (showWindow: () => Promise<void>) => {
  const state = { trayAvailable: true, screenshotShortcutRegistered: true };
  return { showWindow, getState: async () => state, retryScreenshotShortcut: async () => state, onStateChanged: () => () => {} };
};

test('a clean exit keeps the current document on screen until the native window closes', async () => {
  let finish = () => {};
  const closing = new Promise<void>(resolve => { finish = resolve; });
  const confirmed = vi.fn(() => closing);
  const showWindow = vi.fn(async () => {});
  const page = await workbenchPage({ confirmClose: confirmed, desktop: desktop(showWindow) });
  try {
    await page.open('First');
    const editor = page.host.querySelector('.cm-content');
    await page.requestQuit(); await page.wait(() => confirmed.mock.calls.length === 1);
    expect(page.host.querySelector('.cm-content')).toBe(editor);
    expect(page.editor().state.doc.toString()).toBe('# First');
    expect(page.host.querySelector('.empty-workspace')).toBeNull();
    expect(page.host.querySelector('[role=alertdialog]')).toBeNull();
    expect(showWindow).not.toHaveBeenCalled();
  } finally { finish(); await page.close(); }
});

test('an exit with unsaved changes reveals the save prompt and cancellation keeps the document open', async () => {
  const showWindow = vi.fn(async () => {}), confirmed = vi.fn(async () => {});
  const page = await workbenchPage({ confirmClose: confirmed, desktop: desktop(showWindow) });
  try {
    await page.open('First');
    await act(async () => page.editor().dispatch({ changes: { from: page.editor().state.doc.length, insert: '\n\n尚未保存' } }));
    await page.requestQuit(); await page.wait(() => Boolean(page.host.querySelector('[role=alertdialog]')));
    expect(showWindow).toHaveBeenCalledOnce(); expect(confirmed).not.toHaveBeenCalled();
    expect(page.host.querySelector('[role=alertdialog]')?.textContent).toContain('是否保存更改');
    await page.click('取消');
    expect(page.editor().state.doc.toString()).toBe('# First\n\n尚未保存');
    expect(page.host.querySelector('[role=alertdialog]')).toBeNull();
    expect(confirmed).not.toHaveBeenCalled();
    await page.requestQuit(); await page.wait(() => Boolean(page.host.querySelector('[role=alertdialog]')));
    await page.click('确认'); await page.wait(() => confirmed.mock.calls.length === 1);
    expect(page.host.querySelector('.cm-content')?.textContent).toContain('尚未保存');
    expect(page.host.querySelector('.empty-workspace')).toBeNull();
    const notes = await page.api.notes.search({ query: 'First' }); if (!notes.ok) throw Error(notes.error.code);
    expect(await page.api.notes.read({ noteId: notes.value.items[0].id })).toMatchObject({ ok: true, value: { bodyMarkdown: '# First\n\n尚未保存' } });
  } finally { await page.close(); }
});

test('a rejected native exit restores an actionable window instead of leaving closed editor sessions on screen', async () => {
  const showWindow = vi.fn(async () => {}), confirmed = vi.fn(async () => false);
  const page = await workbenchPage({ confirmClose: confirmed, desktop: desktop(showWindow) });
  try {
    await page.open('First');
    await page.requestQuit(); await page.wait(() => confirmed.mock.calls.length === 1);
    expect(showWindow).toHaveBeenCalledOnce();
    expect(page.host.querySelector('[role=alert]')?.textContent).toContain('截图');
    expect(page.host.querySelector('.cm-content')).toBeNull();
    await page.open('First'); expect(page.editor().state.doc.toString()).toBe('# First');
  } finally { await page.close(); }
});

test('automatic saving completes a background exit without revealing the window or clearing the page', async () => {
  const showWindow = vi.fn(async () => {}), confirmed = vi.fn(async () => {});
  const page = await workbenchPage({ confirmClose: confirmed, desktop: desktop(showWindow) });
  try {
    await page.open('First'); await page.click('设置');
    await page.wait(() => Boolean(page.host.querySelector('[aria-label="保存方式"]')));
    await act(async () => {
      const select = page.host.querySelector<HTMLSelectElement>('[aria-label="保存方式"]')!;
      select.value = 'auto'; select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.click('完成');
    await act(async () => page.editor().dispatch({ changes: { from: page.editor().state.doc.length, insert: '\n\n退出前自动保存' } }));
    await page.requestQuit(); await page.wait(() => confirmed.mock.calls.length === 1);
    expect(showWindow).not.toHaveBeenCalled(); expect(page.host.querySelector('[role=alertdialog]')).toBeNull();
    expect(page.editor().state.doc.toString()).toContain('退出前自动保存');
    const notes = await page.api.notes.search({ query: 'First' }); if (!notes.ok) throw Error(notes.error.code);
    expect(await page.api.notes.read({ noteId: notes.value.items[0].id })).toMatchObject({ ok: true, value: { bodyMarkdown: '# First\n\n退出前自动保存' } });
  } finally { await page.close(); }
});
