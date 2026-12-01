// @vitest-environment jsdom
import { act } from 'react';
import { expect, test } from 'vitest';
import { workbenchPage } from './support/workbench-page';

test('unavailable and restarted services keep every open file readable and copyable without permitting writes', async () => {
  const p = await workbenchPage();
  try {
    await p.open('First');
    await act(async () => p.editor().dispatch({ changes: { from: p.editor().state.doc.length, insert: '\n\n尚未保存的输入' } }));
    await p.open('Second');
    await p.state({ state: 'unavailable', libraryEpoch: null, errorCode: 'SERVICE_EXITED' });
    expect(p.host.querySelector('.cm-content')?.textContent).toContain('Second');
    expect(p.editor().state.readOnly).toBe(true);
    await p.click('First●');
    expect(p.host.querySelector('.cm-content')?.textContent).toContain('尚未保存的输入');
    await p.click('复制当前笔记'); expect(p.copied.at(-1)).toBe('# First\n\n尚未保存的输入');
    expect(p.button('保存').disabled).toBe(true);
    await p.state({ state: 'ready', libraryEpoch: 'two' });
    expect(p.editor().state.readOnly).toBe(true);
    await p.click('复制当前笔记'); expect(p.copied.at(-1)).toContain('尚未保存的输入');
  } finally { await p.close(); }
});

test('each open file retains independent undo and redo when switching tabs', async () => {
  const p = await workbenchPage();
  try {
    await p.open('First');
    await act(async () => p.editor().dispatch({ changes: { from: p.editor().state.doc.length, insert: '\n\nA 的修改' } }));
    await p.open('Second');
    await act(async () => p.editor().dispatch({ changes: { from: p.editor().state.doc.length, insert: '\n\nB 的修改' } }));
    await p.open('First'); await p.click('撤销编排');
    expect(p.editor().state.doc.toString()).toBe('# First');
    await p.click('重做编排'); expect(p.editor().state.doc.toString()).toContain('A 的修改');
    await p.open('Second'); await p.click('撤销编排');
    expect(p.editor().state.doc.toString()).toBe('# Second');
    await p.click('重做编排'); expect(p.editor().state.doc.toString()).toContain('B 的修改');
  } finally { await p.close(); }
});
