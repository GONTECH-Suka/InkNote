// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act } from 'react';
import { workbenchPage } from './support/workbench-page';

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
