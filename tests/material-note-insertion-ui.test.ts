// @vitest-environment jsdom
import { act } from 'react';
import { expect, test } from 'vitest';
import { workbenchPage } from './support/workbench-page';
import { installBrowserCanvas } from './support/browser-canvas';
import { value } from './support/generation-fixture';

test('choosing a target requires confirmation and cancellation keeps the material and note unchanged', async () => {
  const restore = installBrowserCanvas(), p = await workbenchPage({ images: true });
  try {
    const material = value(await p.api.basket.list({ usage: 'all' })).items[1];
    await p.open('First'); const before = p.editor().state.doc.toString();
    await p.click('打开素材篮'); await p.click('图片素材 2');
    await p.click('写入笔记'); await p.click('加入笔记');
    await act(async () => p.button('当前笔记：First').focus());
    await p.click('当前笔记：First');
    const confirmation = p.host.querySelector('[role="alertdialog"]');
    expect(confirmation).not.toBeNull();
    expect(confirmation!.textContent).toContain('First');
    expect(confirmation!.textContent).toContain('1 项素材');
    expect(p.editor().state.doc.toString()).toBe(before);
    await p.click('取消');
    expect(p.host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(p.host.querySelector('.material-note-picker')).not.toBeNull();
    expect(document.activeElement).toBe(p.button('当前笔记：First'));
    expect(p.editor().state.doc.toString()).toBe(before);
    await p.click('当前笔记：First'); await p.click('确认加入');
    await p.wait(() => !p.host.querySelector('.basket-overlay') && p.editor().state.doc.toString().includes(material.originalAssetId));
    expect(p.editor().state.doc.toString().startsWith(before)).toBe(true);
  } finally { await p.close(); restore(); }
});

test('the previewed material can create a note without a separate checkbox selection', async () => {
  const restore = installBrowserCanvas(), p = await workbenchPage({ images: true });
  try {
    const material = value(await p.api.basket.list({ usage: 'all' })).items[0];
    await p.click('打开素材篮'); await p.click('图片素材 1');
    await p.wait(() => Boolean(p.button('问题与批注')));
    expect(p.host.querySelector<HTMLInputElement>('input[aria-label="选择素材 1"]')!.checked).toBe(false);
    expect(p.button('写入笔记')).toBeDefined();
    expect(p.button('写入新笔记')).toBeUndefined();
    expect(p.button('加入笔记')).toBeUndefined();
    await p.click('写入笔记');
    expect(p.host.querySelector('[role="menu"]')).not.toBeNull();
    await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(p.host.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(p.button('写入笔记'));
    await p.click('写入笔记');
    await p.click('写入新笔记');
    await p.wait(() => !p.host.querySelector('.basket-overlay') && Boolean(p.host.querySelector('.cm-content')));
    await p.wait(() => Boolean(p.host.querySelector('.attachments img')));
    await p.click('保存');
    await p.wait(() => p.host.querySelectorAll('.unsaved-dot').length === 0);
    const notes = value(await p.api.notes.search({ query: '截图笔记' })).items;
    expect(value(await p.api.notes.read({ noteId: notes[0].id })).bodyMarkdown).toContain(material.originalAssetId);
  } finally { await p.close(); restore(); }
});

test('navigation waits for material output so a slow image cannot write into a later screen', async () => {
  const restore = installBrowserCanvas(), p = await workbenchPage({ images: true });
  let release = () => {}; const gate = new Promise<void>(resolve => { release = resolve; });
  const prepare = window.inknote.images.prepareOutput; let preparing = false;
  try {
    await p.open('First');
    window.inknote.images.prepareOutput = async input => { preparing = true; await gate; return prepare(input); };
    await p.click('打开素材篮'); await p.click('图片素材 2');
    await p.click('写入笔记'); await p.click('加入笔记'); await p.click('当前笔记：First'); await p.click('确认加入');
    await p.wait(() => preparing);
    expect(p.button('笔记').disabled).toBe(true);
    expect(p.button('打开素材篮').disabled).toBe(true);
    release();
    await p.wait(() => !p.host.querySelector('.basket-overlay') && p.editor().state.doc.toString().includes('![素材 1]'));
    expect(p.button('笔记').disabled).toBe(false);
  } finally { release(); window.inknote.images.prepareOutput = prepare; await p.close(); restore(); }
});

test('adding materials follows automatic saving when opening an existing target', async () => {
  const restore = installBrowserCanvas(), p = await workbenchPage({ images: true });
  try {
    const material = value(await p.api.basket.list({ usage: 'all' })).items[1];
    const first = value(await p.api.notes.search({ query: 'First' })).items[0];
    await p.click('设置');
    await act(async () => { const select = p.host.querySelector<HTMLSelectElement>('[aria-label="保存方式"]')!; select.value = 'auto'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await p.click('完成');
    await p.click('打开素材篮'); await p.click('图片素材 2');
    await p.click('写入笔记'); await p.click('加入笔记'); await p.click('加入：First'); await p.click('确认加入');
    await p.wait(() => !p.host.querySelector('.basket-overlay') && Boolean(p.host.querySelector('.cm-content')) && p.editor().state.doc.toString().includes(material.originalAssetId));
    await p.wait(() => p.host.querySelector('.document-meta')?.textContent?.includes('已保存') === true && p.host.querySelectorAll('.unsaved-dot').length === 0);
    expect(value(await p.api.notes.read({ noteId: first.id })).bodyMarkdown).toContain(material.originalAssetId);
    expect(value(await p.api.notes.search({ query: '' })).items).toHaveLength(2);
  } finally { await p.close(); restore(); }
});

test('a target deleted while the picker is open leaves materials and other notes untouched', async () => {
  const restore = installBrowserCanvas(), p = await workbenchPage({ images: true });
  try {
    const first = value(await p.api.notes.search({ query: 'First' })).items[0];
    const second = value(await p.api.notes.search({ query: 'Second' })).items[0];
    const before = value(await p.api.notes.read({ noteId: second.id })).bodyMarkdown;
    await p.click('打开素材篮'); await p.click('图片素材 2');
    await p.click('写入笔记'); await p.click('加入笔记'); await p.wait(() => Boolean(p.button('加入：First')));
    value(await p.api.notes.remove({ noteId: first.id, expectedUpdatedAt: first.updatedAt }));
    await p.click('加入：First'); await p.click('确认加入');
    await p.wait(() => Boolean(p.host.querySelector('.confirm-dialog [role="alert"]')) && !p.button('确认加入').disabled);
    expect(p.host.querySelector('.basket-overlay')).not.toBeNull();
    expect(p.host.querySelector('.cm-content')).toBeNull();
    expect(value(await p.api.basket.list({ usage: 'all' })).items).toHaveLength(2);
    expect(value(await p.api.notes.read({ noteId: second.id })).bodyMarkdown).toBe(before);
    await p.click('取消'); await p.click('关闭笔记选择'); await p.click('写入笔记'); await p.click('加入笔记');
    await p.wait(() => Boolean(p.button('加入：Second')) && !p.button('加入：First'));
  } finally { await p.close(); restore(); }
});

test('the target picker searches all notes, flushes a new question and can be dismissed without changing a note', async () => {
  const restore = installBrowserCanvas(), p = await workbenchPage({ images: true });
  try {
    const first = value(await p.api.notes.search({ query: 'First' })).items[0];
    const original = value(await p.api.notes.read({ noteId: first.id })).bodyMarkdown;
    const material = value(await p.api.basket.list({ usage: 'all' })).items[1];
    await p.click('打开素材篮'); await p.click('图片素材 2');
    await p.click('问题与批注'); await p.click('添加整图问题');
    await act(async () => {
      const input = p.host.querySelector<HTMLTextAreaElement>('textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '这张图为什么这样设计？');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => p.button('写入笔记').focus());
    await p.click('写入笔记'); await p.click('加入笔记'); await p.click('关闭笔记选择');
    expect(value(await p.api.notes.read({ noteId: first.id })).bodyMarkdown).toBe(original);
    expect(document.activeElement).toBe(p.button('写入笔记'));
    await p.click('写入笔记'); await p.click('加入笔记');
    await act(async () => {
      const input = p.host.querySelector<HTMLInputElement>('input[aria-label="查找目标笔记"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'First');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await p.wait(() => Boolean(p.button('加入：First')) && !p.button('加入：Second'));
    await p.click('加入：First'); await p.click('确认加入');
    await p.wait(() => !p.host.querySelector('.basket-overlay') && Boolean(p.host.querySelector('.cm-content')) && p.editor().state.doc.toString().includes('这张图为什么这样设计？'));
    const text = p.editor().state.doc.toString();
    expect(text.startsWith(original)).toBe(true);
    expect(text.indexOf(material.originalAssetId)).toBeLessThan(text.indexOf('这张图为什么这样设计？'));
    expect(value(await p.api.materials.get({ materialId: material.id })).annotations.items).toEqual([expect.objectContaining({ text: '这张图为什么这样设计？' })]);
  } finally { await p.close(); restore(); }
});

test('checked materials override the preview and append in selection order to another open note without losing either buffer', async () => {
  const restore = installBrowserCanvas(), p = await workbenchPage({ images: true });
  try {
    const materials = value(await p.api.materials.search({ usage: 'all' })).items;
    const second = value(await p.api.notes.search({ query: 'Second' })).items[0];
    await p.open('Second');
    await act(async () => p.editor().dispatch({ changes: { from: p.editor().state.doc.length, insert: '\n\nSecond 的未保存文字' } }));
    await p.open('First');
    await act(async () => p.editor().dispatch({ changes: { from: p.editor().state.doc.length, insert: '\n\nFirst 的未保存文字' } }));
    await p.click('打开素材篮'); await p.click('图片素材 1');
    for (const number of [2, 1]) await act(async () => p.host.querySelector<HTMLInputElement>(`input[aria-label="选择素材 ${number}"]`)!.click());
    await p.click('写入笔记'); await p.click('加入笔记');
    await p.wait(() => Boolean(p.button('加入：Second')));
    await p.click('加入：Second'); await p.click('确认加入');
    await p.wait(() => !p.host.querySelector('.basket-overlay') && p.editor().state.doc.toString().includes('![素材 1]'));
    const text = p.editor().state.doc.toString(), added = text.slice(text.indexOf('Second 的未保存文字'));
    expect(added.indexOf(materials[1].originalAssetId)).toBeLessThan(added.indexOf(materials[0].originalAssetId));
    expect(value(await p.api.notes.read({ noteId: second.id })).bodyMarkdown).not.toContain('Second 的未保存文字');
    await p.open('First'); expect(p.editor().state.doc.toString()).toContain('First 的未保存文字');
    expect(p.editor().state.doc.toString()).not.toContain('![素材 1]');
  } finally { await p.close(); restore(); }
});

test('adding a previewed image to the current note preserves unsaved text, supports undo and saves to the same file', async () => {
  const restore = installBrowserCanvas(), p = await workbenchPage({ images: true });
  try {
    const first = value(await p.api.notes.search({ query: 'First' })).items[0];
    const materials = value(await p.api.basket.list({ usage: 'all' })).items;
    await p.open('First');
    await act(async () => p.editor().dispatch({ changes: { from: p.editor().state.doc.length, insert: '\n\n尚未保存的想法' } }));
    const before = p.editor().state.doc.toString();
    await p.click('打开素材篮'); await p.click('图片素材 2');
    await p.wait(() => Boolean(p.button('问题与批注')));
    expect(p.button('写入笔记')).toBeDefined();
    await p.click('写入笔记'); await p.click('加入笔记'); await p.click('当前笔记：First'); await p.click('确认加入');
    await p.wait(() => !p.host.querySelector('.basket-overlay') && p.editor().state.doc.toString().includes(materials[1].originalAssetId));
    expect(p.editor().state.doc.toString()).toContain(before);
    expect(p.editor().state.doc.toString()).not.toContain('# 截图笔记');
    expect(value(await p.api.notes.read({ noteId: first.id })).bodyMarkdown).not.toContain(materials[1].originalAssetId);
    await p.click('撤销编排'); expect(p.editor().state.doc.toString()).toBe(before);
    await p.click('重做编排'); await p.click('保存');
    await p.wait(() => p.host.querySelectorAll('.unsaved-dot').length === 0);
    const saved = value(await p.api.notes.read({ noteId: first.id }));
    expect(saved.bodyMarkdown).toContain('尚未保存的想法');
    expect(saved.bodyMarkdown).toContain(materials[1].originalAssetId);
    expect(value(await p.api.notes.search({ query: '' })).items).toHaveLength(2);
  } finally { await p.close(); restore(); }
});
