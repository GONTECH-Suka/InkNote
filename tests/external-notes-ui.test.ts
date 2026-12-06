// @vitest-environment jsdom
import { act } from 'react';
import { expect, test } from 'vitest';
import { EditorView } from '@codemirror/view';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { workbenchPage } from './support/workbench-page';

test('an external image appears in preview and the user can link one missing image to a file in assets', async () => {
  const page = await workbenchPage();
  try {
    const bytes = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#135792' } }).png().toBuffer();
    const image = join(page.folder, 'assets', 'Imported.png');
    await writeFile(image, bytes);
    const path = join(page.folder, 'notes', (await readdir(join(page.folder, 'notes'))).find(name => name.startsWith('First--'))!);
    await writeFile(path, '# First\n\n![External](../assets/Imported.png)\n\n![Missing](old/diagram.png)');
    await act(async () => { const result = await page.library.reconcileNotes(); if (!result.ok) throw Error(result.error.code); });
    window.inknote.runtime.chooseWorkspaceImage = async () => ({ ok: true, value: { relativePath: 'assets/Imported.png' } });
    await page.open('First');
    await page.click('预览');
    await page.wait(() => Boolean(page.host.querySelector('img[alt="External"]')));
    await rm(image);
    await act(async () => { await page.library.reconcileNotes(); });
    await page.wait(() => !page.host.querySelector('img[alt="External"]'));
    await writeFile(image, bytes);
    await act(async () => { await page.library.reconcileNotes(); });
    await page.wait(() => Boolean(page.host.querySelector('img[alt="External"]')));
    await page.click('关联图片');
    await page.wait(() => Boolean(page.host.querySelector('img[alt="Missing"]')));
    await page.click('保存');
    await page.wait(() => page.host.querySelector('.document-meta')?.textContent?.includes('已保存') === true);
    expect(await readFile(path, 'utf8')).toBe('# First\n\n![External](../assets/Imported.png)\n\n![Missing](../assets/Imported.png)');
  } finally { await page.close(); }
}, 15_000);
test('retrying after a lost conflict-copy response opens the existing copy', async () => {
  const page = await workbenchPage();
  try {
    await page.open('First');
    const body = '# Local copy';
    await act(async () => page.editor().dispatch({ changes: { from: 0, to: page.editor().state.doc.length, insert: body } }));
    const path = join(page.folder, 'notes', (await readdir(join(page.folder, 'notes'))).find(name => name.startsWith('First--'))!);
    await writeFile(path, '# Edited externally');
    await act(async () => window.dispatchEvent(new Event('focus')));
    await page.click('查看差异');
    const resolve = window.inknote.notes.resolveExternalChange, attempts: string[] = [];
    window.inknote.notes.resolveExternalChange = async input => {
      const result = await resolve(input);
      attempts.push(input.resolutionId);
      return result.ok && attempts.length === 1 ? { ok: false, error: { code: 'COMMAND_RESULT_UNKNOWN', messageKey: '', actions: [] } } : result;
    };
    await page.click('另存为新笔记');
    await page.click('另存为新笔记');
    await page.wait(() => !page.host.querySelector('[aria-label="处理外部修改"]'));
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toBe(attempts[0]);
    expect((await readdir(join(page.folder, 'notes'))).filter(name => name.startsWith('Local copy--'))).toHaveLength(1);
    expect(await readFile(path, 'utf8')).toBe('# Edited externally');
  } finally { await page.close(); }
});
test('an open comparison automatically shows the latest external text without losing the edited merge', async () => {
  const page = await workbenchPage();
  try {
    await page.open('First');
    await act(async () => page.editor().dispatch({ changes: { from: page.editor().state.doc.length, insert: '\n\nLocal input' } }));
    const path = join(page.folder, 'notes', (await readdir(join(page.folder, 'notes'))).find(name => name.startsWith('First--'))!);
    await writeFile(path, '# First\n\nExternal version one');
    await act(async () => window.dispatchEvent(new Event('focus')));
    await page.wait(() => Boolean(page.button('查看差异')));
    await page.click('查看差异');
    const dialog = page.host.querySelector('[aria-label="处理外部修改"]')!;
    const local = EditorView.findFromDOM(dialog.querySelector('[aria-label="软件内修改"]')!)!;
    await act(async () => local.dispatch({ changes: { from: local.state.doc.length, insert: '\n\nKeep my merge edits' } }));
    await writeFile(path, '# First\n\nExternal version two');
    await act(async () => window.dispatchEvent(new Event('focus')));
    await page.wait(() => dialog.querySelector('[aria-label="外部修改（只读）"]')?.textContent?.includes('External version two') === true);
    expect(local.state.doc.toString()).toBe('# First\n\nLocal input\n\nKeep my merge edits');
    expect(page.button('更新对比')).toBeUndefined();
    await page.click('保存合并结果');
    await page.wait(() => !page.host.querySelector('[aria-label="处理外部修改"]'));
    expect(await readFile(path, 'utf8')).toBe('# First\n\nLocal input\n\nKeep my merge edits');
  } finally { await page.close(); }
}, 15_000);
test('comparison shows editable software changes on the left and read-only external changes on the right', async () => {
  const page = await workbenchPage();
  try {
    await page.open('First');
    await act(async () => page.editor().dispatch({ changes: { from: page.editor().state.doc.length, insert: '\n\nSoftware changes' } }));
    const path = join(page.folder, 'notes', (await readdir(join(page.folder, 'notes'))).find(name => name.startsWith('First--'))!);
    await writeFile(path, '# First\n\nExternal changes');
    await act(async () => window.dispatchEvent(new Event('focus')));
    await page.wait(() => Boolean(page.button('查看差异')));
    await page.click('查看差异');
    const dialog = page.host.querySelector('[aria-label="处理外部修改"]')!;
    const panes = [...dialog.querySelectorAll<HTMLElement>('.cm-content')];
    expect(panes.map(node => node.getAttribute('aria-label'))).toEqual(['软件内修改', '外部修改（只读）']);
    expect(panes[0].getAttribute('contenteditable')).toBe('true');
    expect(panes[1].getAttribute('contenteditable')).toBe('false');
    expect(panes[0].textContent).toContain('Software changes');
    expect(panes[1].textContent).toContain('External changes');
    expect(dialog.querySelector('[role="status"]')?.textContent).toBe('1 处差异');
    await page.wait(() => Boolean(page.button('采用外部这一段')));
    await act(async () => page.button('采用外部这一段').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    expect(panes[0].textContent).toContain('External changes');
    expect(panes[1].textContent).toContain('External changes');
    expect(dialog.querySelector('[role="status"]')?.textContent).toBe('内容一致');
    expect(page.button('上一处').disabled).toBe(true);
    expect(page.button('下一处').disabled).toBe(true);
    expect(await readFile(path, 'utf8')).toBe('# First\n\nExternal changes');
  } finally { await page.close(); }
});
test('an externally edited clean note refreshes while dirty local input is kept and blocks automatic overwriting', async () => {
  const page = await workbenchPage();
  try {
    await page.open('First');
    const path = join(page.folder, 'notes', (await readdir(join(page.folder, 'notes'))).find(name => name.startsWith('First--'))!);
    await writeFile(path, '# First\n\nAgent edit');
    await act(async () => window.dispatchEvent(new Event('focus')));
    await page.wait(() => page.editor().state.doc.toString().includes('Agent edit'));
    await act(async () => page.editor().dispatch({ changes: { from: page.editor().state.doc.length, insert: '\n\nLocal input' } }));
    await writeFile(path, '# First\n\nAnother agent edit');
    await act(async () => window.dispatchEvent(new Event('focus')));
    await page.wait(() => page.host.textContent!.includes('文件已在外部修改'));
    expect(page.editor().state.doc.toString()).toContain('Local input');
    const pending = await page.api.drafts.list({ filter: 'resumable' }); if (!pending.ok) throw Error(pending.error.code);
    const stored = await page.api.drafts.get({ draftId: pending.value.items[0].id }); if (!stored.ok) throw Error(stored.error.code);
    expect(stored.value.bodyMarkdown).toContain('Local input');
    expect(page.button('查看差异')).toBeTruthy();
    await page.click('保存');
    await page.wait(() => Boolean(page.host.querySelector('[aria-label="处理外部修改"]')));
    expect(page.host.querySelector('[aria-label="处理外部修改"]')?.textContent).toContain('外部修改');
    await page.click('采用外部修改'); await page.click('确认采用');
    await page.wait(() => page.editor().state.doc.toString().includes('Another agent edit'));
    expect(page.editor().state.doc.toString()).not.toContain('Local input');
    await page.click('更多');
    await page.wait(() => page.host.textContent!.includes('恢复副本'));
  } finally { await page.close(); }
});
test('typing while an external-change check is pending prevents the late result from replacing the input', async () => {
  const page = await workbenchPage(); let release = () => {}, entered = () => {};
  const pending = new Promise<void>(done => { release = done; }), checking = new Promise<void>(done => { entered = done; });
  try {
    await page.open('First');
    const inspect = window.inknote.notes.getExternalState;
    window.inknote.notes.getExternalState = async input => { const result = await inspect(input); if (result.ok && result.value.kind === 'changed') { entered(); await pending; } return result; };
    const path = join(page.folder, 'notes', (await readdir(join(page.folder, 'notes'))).find(name => name.startsWith('First--'))!);
    await writeFile(path, '# First\n\nLate external content');
    await act(async () => window.dispatchEvent(new Event('focus')));
    await checking;
    await act(async () => page.editor().dispatch({ changes: { from: page.editor().state.doc.length, insert: '\n\nKeep this typing' } }));
    await act(async () => { release(); });
    await page.wait(() => page.host.textContent!.includes('文件已在外部修改'));
    expect(page.editor().state.doc.toString()).toContain('Keep this typing');
  } finally { release(); await page.close(); }
});
test('matching local and external contents are acknowledged without an unnecessary conflict', async () => {
  const page = await workbenchPage();
  try {
    await page.open('First');
    const text = '# First\n\nIdentical change';
    await act(async () => page.editor().dispatch({ changes: { from: 0, to: page.editor().state.doc.length, insert: text } }));
    const path = join(page.folder, 'notes', (await readdir(join(page.folder, 'notes'))).find(name => name.startsWith('First--'))!);
    await writeFile(path, text); await act(async () => window.dispatchEvent(new Event('focus')));
    await page.wait(() => page.host.querySelector('.document-meta')?.textContent?.includes('已保存') === true);
    expect(page.host.textContent).not.toContain('文件已在外部修改');
  } finally { await page.close(); }
});
test('switching can retain a conflicted note and cancelling the folder dialog keeps both versions intact', async () => {
  const page = await workbenchPage(); let picked = false;
  window.inknote.runtime.chooseLibrary = async () => { picked = true; return { ok: false, error: { code: 'CANCELLED', messageKey: '', actions: [] } }; };
  try {
    await page.open('First');
    await act(async () => page.editor().dispatch({ changes: { from: 0, to: page.editor().state.doc.length, insert: '# First\n\nRetain local' } }));
    const path = join(page.folder, 'notes', (await readdir(join(page.folder, 'notes'))).find(name => name.startsWith('First--'))!);
    await writeFile(path, '# First\n\nKeep agent'); await act(async () => window.dispatchEvent(new Event('focus')));
    await page.wait(() => page.host.textContent!.includes('文件已在外部修改'));
    await page.click('更换工作区');
    expect(page.button('保留修改并选择文件夹')).toBeTruthy();
    await page.click('保留修改并选择文件夹'); await page.wait(() => picked && !page.host.querySelector('[role=alertdialog]'));
    expect(page.editor().state.doc.toString()).toContain('Retain local');
  } finally { await page.close(); }
});
