// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { Sidebar } from '../src/renderer/src/Sidebar';
test('the activity rail keeps search and capture available when the note list is collapsed', async () => {
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    await act(async () => root.render(createElement(Sidebar, { notes: [], unsavedNoteIds: [], query: '', onQuery() {}, mode: 'manual', busy: false, captureDisabled: false, basketOpen: false, onNew() {}, onCapture() {}, onNotes() {}, onBasket() {}, onOpen() {}, onDelete() {}, onDeleteSelected() {}, onSettings() {} })));
    expect(host.textContent).not.toContain('本地工作区'); expect(host.querySelector('[aria-label="从剪贴板加入图片"]')).toBeNull();
    expect(host.querySelector('.activity-bar [aria-label="搜索笔记"]')).not.toBeNull();
    expect(host.querySelector('.activity-bar [aria-label="截取屏幕区域"]')).not.toBeNull();
    expect(host.querySelector('input[aria-label="搜索笔记"]')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="收起侧栏"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="搜索笔记"]')!.click());
    expect(document.activeElement).toBe(host.querySelector('input[aria-label="搜索笔记"]'));
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="搜索笔记"]')!.click());
    expect(host.querySelector('.sidebar-panel')?.hasAttribute('hidden')).toBe(true);
    expect(host.querySelector('input[aria-label="搜索笔记"]')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="笔记"]')!.click());
    expect(host.querySelector('.sidebar-panel')?.hasAttribute('hidden')).toBe(false);
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="笔记"]')!.click());
    expect(host.querySelector('.sidebar-panel')?.hasAttribute('hidden')).toBe(true);
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
