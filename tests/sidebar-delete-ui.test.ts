// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act } from 'react';
import { readFile, writeFile } from 'node:fs/promises';
import { workbenchPage } from './support/workbench-page';

test('opt-in batch selection is independent of the open note and protects files changed after confirmation', async () => {
  const p = await workbenchPage();
  try {
    expect(p.host.querySelector('.sidebar-note-list input[type=checkbox]')).toBeNull();
    await p.click('批量选择');
    expect(p.button('批量选择').getAttribute('aria-pressed')).toBe('true');
    const first = p.host.querySelector<HTMLInputElement>('[aria-label="选择笔记：First"]')!;
    const selectAll = p.host.querySelector<HTMLInputElement>('[aria-label="选择当前列表全部笔记"]')!;
    expect(p.button('删除所选')).toBeUndefined();
    await act(async () => first.click());
    expect(selectAll.indeterminate).toBe(true);
    expect(p.host.querySelector('.cm-content')).toBeNull();
    await p.open('Second');
    expect(first.checked).toBe(true);
    expect(p.host.querySelector<HTMLInputElement>('[aria-label="选择笔记：Second"]')?.checked).toBe(false);
    expect(p.button('删除所选').closest('main .basket-footer')).not.toBeNull();
    await act(async () => selectAll.click());
    await p.click('删除所选');
    await p.wait(() => Boolean(p.host.querySelector('[role=alertdialog]')));
    expect(p.host.querySelector('[role=alertdialog] h2')?.textContent).toBe('永久删除选中的 2 篇笔记？');
    await p.click('取消');
    expect(selectAll.checked).toBe(true);
    expect(p.host.querySelectorAll('.list-item')).toHaveLength(2);

    await p.click('删除所选');
    await p.wait(() => Boolean(p.host.querySelector('[role=alertdialog]')));
    const notes = await p.api.notes.search({ query: 'Second' });
    if (!notes.ok) throw Error(notes.error.code);
    const location = await p.library.locateNoteFile({ noteId: notes.value.items[0].id });
    if (!location.ok) throw Error(location.error.code);
    await writeFile(location.value.path, '# Second\n\n外部变更');
    await p.click('确认删除');
    await p.wait(() => !p.host.querySelector('[role=alertdialog]') && p.host.querySelectorAll('.list-item').length === 1);
    expect(p.host.textContent).toContain('已删除 1 篇笔记，另有 1 篇未删除');
    expect(p.host.querySelector<HTMLInputElement>('[aria-label="选择笔记：Second"]')?.checked).toBe(true);
    expect(p.host.querySelectorAll('[role=tab]')).toHaveLength(1);
    expect(await readFile(location.value.path, 'utf8')).toContain('外部变更');
    await p.click('关闭提示');
    await p.wait(() => !p.host.textContent!.includes('另有 1 篇未删除'));
    await p.click('取消选择');
    expect(p.button('删除所选')).toBeUndefined();
    expect(p.host.querySelector('.sidebar-note-list input[type=checkbox]')).toBeNull();
    expect(document.activeElement).toBe(p.button('批量选择'));
    await p.click('批量选择');
    expect(p.host.querySelector<HTMLInputElement>('[aria-label="选择笔记：Second"]')?.checked).toBe(false);
    await p.click('批量选择');
    expect(p.host.querySelector('.sidebar-note-list input[type=checkbox]')).toBeNull();
  } finally { await p.close(); }
});

test('sidebar delete confirms an unopened note without opening it or switching the current file', async () => {
  const p = await workbenchPage();
  try {
    await p.open('First');
    expect(p.button('删除笔记：Second')).toBeDefined();
    await p.click('删除笔记：Second');
    await p.wait(() => Boolean(p.host.querySelector('[role=alertdialog]')));
    expect(p.host.querySelector('[role=alertdialog]')).not.toBeNull();
    expect(p.host.querySelectorAll('[role=tab]')).toHaveLength(1); expect(p.editor().state.doc.toString()).toBe('# First');
    await p.click('取消'); expect(p.host.querySelectorAll('.list-item')).toHaveLength(2);
    await p.click('删除笔记：Second'); await p.click('确认删除');
    await p.wait(() => p.host.querySelectorAll('.list-item').length === 1 && !p.host.querySelector('[role=alertdialog]'));
    expect(p.editor().state.doc.toString()).toBe('# First'); expect(p.host.querySelectorAll('[role=tab]')).toHaveLength(1);
    expect(p.host.querySelector('button button')).toBeNull();
  } finally { await p.close(); }
});

test('batch deletion feedback offers a close icon and disappears automatically after five seconds', async () => {
  const p = await workbenchPage();
  try {
    await p.click('批量选择');
    await act(async () => p.host.querySelector<HTMLInputElement>('[aria-label="选择当前列表全部笔记"]')!.click());
    await p.click('删除所选');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await p.click('确认删除');
    await p.wait(() => p.host.textContent!.includes('已删除 2 篇笔记'));
    const status = () => [...p.host.querySelectorAll('[role=status]')].find(node => node.textContent?.includes('已删除 2 篇笔记'));
    expect(p.button('关闭提示')).toBeDefined();
    expect(p.button('知道了')).toBeUndefined();
    await act(async () => { await vi.advanceTimersByTimeAsync(4999); });
    expect(status()?.querySelector<HTMLButtonElement>('button')?.disabled).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(status()?.querySelector<HTMLButtonElement>('button')?.disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(240); });
    expect(status()).toBeUndefined();
  } finally { vi.useRealTimers(); await p.close(); }
});

test('sidebar deletion preserves cancelled unsaved edits and removes only the confirmed file tab', async () => {
  const p = await workbenchPage();
  try {
    await p.open('First'); await act(async () => p.editor().dispatch({ changes: { from: p.editor().state.doc.length, insert: '\n\n未保存的修改' } }));
    await p.open('Second'); await p.click('删除笔记：First'); await p.click('取消');
    expect(p.host.querySelectorAll('[role=tab]')).toHaveLength(2); expect(p.editor().state.doc.toString()).toBe('# Second');
    await p.open('First'); expect(p.editor().state.doc.toString()).toContain('未保存的修改');
    await p.open('Second'); await p.click('删除笔记：First'); await p.click('确认删除');
    await p.wait(() => p.host.querySelectorAll('[role=tab]').length === 1 && !p.host.querySelector('[role=alertdialog]'));
    expect(p.editor().state.doc.toString()).toBe('# Second');
    await p.click('删除笔记：Second'); await p.click('确认删除');
    await p.wait(() => !p.host.querySelector('.cm-content') && !p.host.querySelector('[role=alertdialog]'));
    expect(p.host.querySelectorAll('.list-item')).toHaveLength(0);
  } finally { await p.close(); }
});
