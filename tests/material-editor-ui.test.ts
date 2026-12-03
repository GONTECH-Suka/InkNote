// @vitest-environment jsdom
import { act, createElement, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';
import { generationFixture, value } from './support/generation-fixture';
import { installBrowserCanvas } from './support/browser-canvas';
import type { MaterialEditorHandle } from '../src/renderer/src/MaterialEditor';

test('blank whole-image entries stay local and cannot accumulate, while filled questions and comments save', async () => {
  const f = await generationFixture(), host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host), editor = createRef<MaterialEditorHandle>(), restoreCanvas = installBrowserCanvas();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    window.inknote = { ...f.api, runtime: { getAssetUrl: async id => ({ ok: true, value: { url: `data:image/png;base64,${Buffer.from(value(await f.library.readAsset({ assetId: id })).bytes).toString('base64')}` } }) } } as typeof window.inknote;
    const { MaterialEditor } = await import('../src/renderer/src/MaterialEditor');
    const material = value(await f.api.materials.get({ materialId: f.image.materialId }));
    await act(async () => root.render(createElement(MaterialEditor, { material: { ...material, source: { appName: '不展示的来源' } }, readOnly: false, ref: editor, onSaved() {} })));
    const button = (name: string) => Array.from(host.querySelectorAll('button')).find(node => node.textContent === name)!;
    const click = async (name: string) => { await act(async () => button(name).click()); };
    const fill = async (text: string) => { await act(async () => { const input = host.querySelector('textarea')!; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })); }); };
    expect(host.textContent).not.toContain('图片与标注 ·');
    expect(host.querySelector('.material-annotation-toolbar [aria-label="标注保存状态"]')?.textContent).toBe('已保存');
    expect(host.querySelector('.annotation-text-composer')).toBeNull();
    await click('问题与批注');await act(async()=>button('区域提问').focus());await click('区域提问');
    expect(document.activeElement).toBe(button('问题与批注'));
    await click('问题与批注');await click('添加整图问题'); await act(async () => { await editor.current!.flush(); await delay(10); });
    expect(host.querySelector('.annotation-text-composer .actions')).toBeNull();
    expect(value(await f.api.materials.get({ materialId: material.id })).annotations.items).toEqual([]);
    expect(host.querySelector('[aria-label="标注保存状态"]')?.textContent).toBe('待填写');
    await click('问题与批注');await click('添加整图批注'); expect(host.querySelectorAll('[aria-label="切换问题或批注"] option')).toHaveLength(1);
    const input = host.querySelector('textarea')!, hint = host.querySelector('[role=alert]')!;
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe(hint.id);
    expect(hint.closest('.material-text')).toBe(input.closest('.material-text'));
    expect(button('删除这条问题').closest('.material-text-heading')).not.toBeNull();
    await fill('   '); await act(async () => editor.current!.flush());
    expect(value(await f.api.materials.get({ materialId: material.id })).annotations.items).toEqual([]);
    await fill('需要解释的内容');await click('问题与批注'); await click('添加整图批注'); await fill('我的批注'); await act(async () => editor.current!.flush());
    expect(value(await f.api.materials.get({ materialId: material.id })).annotations.items).toEqual([
      expect.objectContaining({ kind: 'question', text: '需要解释的内容' }), expect.objectContaining({ kind: 'comment', text: '我的批注' }),
    ]);
    expect(host.querySelector('[aria-label="标注保存状态"]')?.textContent).toBe('已保存');
    expect(host.textContent).not.toContain('来源：');
    await click('删除这条批注'); await act(async () => editor.current!.flush());
    expect(value(await f.api.materials.get({ materialId: material.id })).annotations.items).toEqual([expect.objectContaining({ kind: 'question', text: '需要解释的内容' })]);
    await click('删除这条问题');await act(async()=>editor.current!.flush());
    expect(host.querySelector('.annotation-text-composer')).toBeNull();
    expect(value(await f.api.materials.get({materialId:material.id})).annotations.items).toEqual([]);
  } finally { await act(async () => root.unmount()); restoreCanvas(); vi.unstubAllGlobals(); host.remove(); await f.close(); }
});
