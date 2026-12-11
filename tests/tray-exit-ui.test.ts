// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act } from 'react';
import { workbenchPage } from './support/workbench-page';
const desktop = (showWindow: () => Promise<void>) => {
  const state = { trayAvailable: true, screenshotShortcutRegistered: true };
  return { showWindow, setModalWindowControls: async () => {}, getState: async () => state, retryScreenshotShortcut: async () => state, onStateChanged: () => () => {} };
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

test('the quit prompt can keep editing or save before quitting', async () => {
  const showWindow = vi.fn(async () => {}), confirmed = vi.fn(async () => {});
  const page = await workbenchPage({ confirmClose: confirmed, desktop: desktop(showWindow) });
  try {
    await page.open('First');
    await act(async () => page.editor().dispatch({ changes: { from: page.editor().state.doc.length, insert: '\n\n尚未保存' } }));
    await page.requestQuit(); await page.wait(() => Boolean(page.host.querySelector('[role=alertdialog]')));
    expect(showWindow).toHaveBeenCalledOnce(); expect(confirmed).not.toHaveBeenCalled();
    expect(page.host.querySelector('[role=alertdialog]')?.textContent).toContain('退出前保存更改');
    await page.click('继续编辑');
    expect(page.editor().state.doc.toString()).toBe('# First\n\n尚未保存');
    expect(page.host.querySelector('[role=alertdialog]')).toBeNull();
    expect(confirmed).not.toHaveBeenCalled();
    await page.requestQuit(); await page.wait(() => Boolean(page.host.querySelector('[role=alertdialog]')));
    await page.click('保存并退出'); await page.wait(() => confirmed.mock.calls.length === 1);
    expect(page.host.querySelector('.cm-content')?.textContent).toContain('尚未保存');
    expect(page.host.querySelector('.empty-workspace')).toBeNull();
    const notes = await page.api.notes.search({ query: 'First' }); if (!notes.ok) throw Error(notes.error.code);
    expect(await page.api.notes.read({ noteId: notes.value.items[0].id })).toMatchObject({ ok: true, value: { bodyMarkdown: '# First\n\n尚未保存' } });
  } finally { await page.close(); }
});

test('declining to save on exit quits and leaves the last saved note intact', async () => {
  const confirmed = vi.fn(async () => {});
  const reserveClose = vi.fn(async () => true), releaseClose = vi.fn(async () => {});
  const page = await workbenchPage({ reserveClose, releaseClose, confirmClose: confirmed });
  try {
    await page.open('First');
    const notes = await page.api.notes.search({ query: 'First' });
    if (!notes.ok) throw Error(notes.error.code);
    const noteId = notes.value.items[0].id;
    const drafts = await page.api.drafts.list({ filter: 'resumable' });
    if (!drafts.ok) throw Error(drafts.error.code);
    const draft = drafts.value.items.find(item => item.targetNoteId === noteId)!;
    const editor = await page.api.drafts.acquireEditor({ draftId: draft.id });
    if (!editor.ok) throw Error(editor.error.code);
    const staged = await page.api.drafts.save({ draftId: draft.id, leaseId: editor.value.leaseId, editSeq: editor.value.draft.editSeq + 1,
      content: { bodyMarkdown: '# First\n\n尚未保存', attachmentAssetIds: [] } });
    expect(staged.ok).toBe(true);
    await act(async () => page.editor().dispatch({ changes: { from: page.editor().state.doc.length, insert: '\n\n尚未保存' } }));
    await page.click('新建笔记');
    await act(async () => page.editor().dispatch({ changes: { from: 0, insert: '# 没有保存的新笔记' } }));
    await page.requestQuit();
    await page.click('不保存并退出');
    await page.wait(() => confirmed.mock.calls.length === 1);
    expect(confirmed).toHaveBeenCalledOnce();
    expect(reserveClose).toHaveBeenCalledBefore(confirmed);
    expect(confirmed).toHaveBeenCalledBefore(releaseClose);
    expect(await page.api.notes.read({ noteId })).toMatchObject({ ok: true, value: { bodyMarkdown: '# First' } });
    expect(await page.api.notes.search({ query: '没有保存的新笔记' })).toMatchObject({ ok: true, value: { items: [] } });
    expect(await page.api.drafts.list({ filter: 'resumable' })).toMatchObject({ ok: true, value: { items: [] } });
  } finally { await page.close(); }
});

test('discard and quit works after the service loses its editing leases', async () => {
  const confirmClose = vi.fn(async () => true);
  const releaseClose = vi.fn(async () => {});
  const page = await workbenchPage({ confirmClose, reserveClose: async () => true, releaseClose });
  try {
    await page.open('First');
    await act(async () => page.editor().dispatch({ changes: { from: page.editor().state.doc.length, insert: '\n\nUnsaved changes' } }));
    page.library.disconnect('window');
    await page.state({ state: 'unavailable', libraryEpoch: null, errorCode: 'SERVICE_EXITED' });
    await page.state({ state: 'ready', libraryEpoch: 'reopened' });
    await page.requestQuit(); await page.click('不保存并退出');
    await page.wait(() => releaseClose.mock.calls.length === 1);
    expect(confirmClose).toHaveBeenCalledOnce();
  } finally { await page.close(); }
});

test('a capture that blocks quitting leaves the unsaved draft and editor intact', async () => {
  const reserveClose = vi.fn(async () => false), confirmClose = vi.fn(async () => false);
  const page = await workbenchPage({ reserveClose, releaseClose: async () => {}, confirmClose });
  try {
    await page.open('First');
    const editor = page.editor();
    await act(async () => editor.dispatch({ changes: { from: editor.state.doc.length, insert: '\n\n保留未保存的内容' } }));
    await page.requestQuit();
    await page.click('不保存并退出');
    await page.wait(() => page.host.querySelector('[role=alert]')?.textContent?.includes('截图尚未结束') === true);
    expect(reserveClose).toHaveBeenCalledOnce();
    expect(confirmClose).not.toHaveBeenCalled();
    expect(page.editor().state.doc.toString()).toBe('# First\n\n保留未保存的内容');
    expect(await page.api.drafts.list({ filter: 'resumable' })).toMatchObject({ ok: true, value: { items: [expect.any(Object)] } });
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
