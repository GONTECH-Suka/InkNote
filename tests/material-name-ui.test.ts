// @vitest-environment jsdom
import { act } from 'react';
import { expect, test } from 'vitest';
import { workbenchPage } from './support/workbench-page';
import { installBrowserCanvas } from './support/browser-canvas';
import type { Result } from '../src/shared/contracts';
const value = <T,>(result: Result<T>): T => { if (!result.ok) throw Error(result.error.code); return result.value; };

test('a material can be renamed with blank validation and cancellation while keeping its selection and image', async () => {
  const restore = installBrowserCanvas(), p = await workbenchPage({ images: true });
  const fill = async (text: string) => act(async () => {
    const input = p.host.querySelector<HTMLInputElement>('input[aria-label="素材名称"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  try {
    const before = value(await p.api.basket.list({ usage: 'all' })).items[0];
    await p.click('打开素材篮'); await p.wait(() => Boolean(p.button('图片素材 1')));
    await p.click('批量选择');
    await act(async () => p.host.querySelector<HTMLInputElement>('input[aria-label="选择素材 2"]')!.click());
    await p.click('图片素材 1'); await p.wait(() => Boolean(p.button('问题与批注')));
    expect(p.button('重命名素材')).toBeDefined();
    await act(async () => p.host.querySelector<HTMLButtonElement>(`[data-material-id="${before.id}"] button[aria-label="重命名素材"]`)!.click()); await fill('   '); await p.click('保存名称');
    expect(p.host.querySelector('.confirm-dialog [role="alert"]')?.textContent).toContain('名称');
    expect(value(await p.api.materials.get({ materialId: before.id })).name).toBe('图片素材 1');
    await p.click('取消');
    await act(async () => p.host.querySelector<HTMLButtonElement>(`[data-material-id="${before.id}"] button[aria-label="重命名素材"]`)!.click()); await fill('  高数课 · 极限图解  '); await p.click('保存名称');
    await p.wait(() => !p.host.querySelector('.confirm-dialog') && Boolean(p.button('高数课 · 极限图解')));
    expect(p.host.querySelector('.basket-heading h1')?.textContent).toBe('高数课 · 极限图解');
    expect(p.host.querySelector<HTMLInputElement>('input[aria-label="选择素材 2"]')!.checked).toBe(true);
    expect(value(await p.api.materials.get({ materialId: before.id }))).toMatchObject({ name: '高数课 · 极限图解', originalAssetId: before.originalAssetId, editSeq: before.editSeq });
    await p.click('高数课 · 极限图解'); await p.wait(() => Boolean(p.button('问题与批注')));
    expect(p.host.querySelector('.basket-heading h1')?.textContent).toBe('高数课 · 极限图解');
    await p.click('笔记'); await p.click('打开素材篮');
    await p.wait(() => Boolean(p.button('高数课 · 极限图解')));
  } finally { await p.close(); restore(); }
});
