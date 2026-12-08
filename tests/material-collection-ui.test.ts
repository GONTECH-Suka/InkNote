// @vitest-environment jsdom
import { act } from 'react';
import { expect, test, vi } from 'vitest';
import { workbenchPage } from './support/workbench-page';
import { installBrowserCanvas } from './support/browser-canvas';
import type { Result } from '../src/shared/contracts';
const value = <T,>(result: Result<T>): T => { if (!result.ok) throw Error(result.error.code); return result.value; };
async function fill(host: HTMLElement, label: string, text: string) {
  await act(async () => {
    const input = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`)!;
    Object.getOwnPropertyDescriptor(input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function select(host: HTMLElement, label: string, text: string) {
  if (!host.querySelector('[aria-label="素材筛选"]')) await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="筛选素材"]')!.click());
  await act(async () => {
    if (label === '素材使用情况') host.querySelector<HTMLInputElement>(text === 'unused' ? '[aria-label="仅未使用素材"]' : text === 'used' ? '[aria-label="仅已使用素材"]' : '[aria-label="全部使用状态"]')!.click();
    else { const node = host.querySelector<HTMLSelectElement>('[aria-label="素材查看范围"]')!; node.value = text; node.dispatchEvent(new Event('change', { bubbles: true })); }
  });
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === '应用筛选')!.click());
}

test('one filter entry stages scope, status and dates until applied, and Escape restores focus without changing results', async () => {
  const p = await workbenchPage({ images: true });
  try {
    await p.click('打开素材篮'); await p.wait(() => p.host.querySelectorAll('.material-card').length === 2);
    expect(p.host.querySelector('[aria-label="素材使用情况"]')).toBeNull();
    await p.click('筛选素材');
    expect(p.host.querySelector('[role="dialog"][aria-label="素材筛选"]')).not.toBeNull();
    await act(async () => p.host.querySelector<HTMLInputElement>('[aria-label="仅未使用素材"]')!.click());
    expect(p.host.querySelectorAll('.material-card')).toHaveLength(2);
    await act(async () => p.host.querySelector('[aria-label="素材筛选"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(p.host.querySelector('[aria-label="素材筛选"]')).toBeNull();
    expect(document.activeElement).toBe(p.button('筛选素材'));
    await p.click('筛选素材');
    expect(p.host.querySelector<HTMLInputElement>('[aria-label="全部使用状态"]')!.checked).toBe(true);
    await act(async () => p.host.querySelector<HTMLInputElement>('[aria-label="仅未使用素材"]')!.click());
    await p.click('应用筛选'); await p.wait(() => p.host.querySelectorAll('.material-card').length === 0);
    expect(p.host.querySelector('[aria-label="素材筛选"]')).toBeNull();
    expect(p.host.querySelector('.material-active-filters')?.textContent).toContain('未使用');
    expect(document.activeElement).toBe(p.button('筛选素材'));
    await p.click('筛选素材');
    await act(async () => p.host.querySelector('[aria-label="搜索素材"]')!.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    expect(p.host.querySelector('[aria-label="素材筛选"]')).toBeNull();
  } finally { await p.close(); }
});

test('materials can be grouped, filtered and reopened without losing the scope or changing note groups', async () => {
  const restore = installBrowserCanvas(), p = await workbenchPage({ images: true });
  try {
    await p.click('打开素材篮');
    await p.wait(() => Boolean(p.button('素材集操作')));
    await p.click('素材集操作'); await p.click('新建素材集');
    await act(async () => {
      const input = p.host.querySelector<HTMLInputElement>('input[aria-label="素材集名称"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '数学');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await p.click('创建'); await p.wait(() => !p.host.querySelector('.confirm-dialog'));
    await p.click('图片素材 1'); await p.click('设置素材集');
    await act(async () => p.host.querySelector<HTMLInputElement>('input[aria-label="归属素材集：数学"]')!.click());
    await p.click('应用归属'); await p.wait(() => !p.host.querySelector('.confirm-dialog'));
    const groups = await p.api.materialCollections.list({}); expect(groups.ok).toBe(true); if (!groups.ok) return;
    await select(p.host, '素材查看范围', groups.value[0].id);
    await p.wait(() => Boolean(p.button('图片素材 1')) && !p.button('图片素材 2'));
    await p.click('笔记'); await p.click('打开素材篮');
    await p.wait(() => Boolean(p.button('图片素材 1')));
    expect(p.button('图片素材 2')).toBeUndefined();
    expect(p.button('清除素材集范围').title).toBe('数学');
    expect(await p.api.collections.list({})).toEqual({ ok: true, value: [] });
  } finally { await p.close(); restore(); }
});

test('batch grouping shows mixed membership and retains untouched groups, while paging clears selection and detail', async () => {
  const restore = installBrowserCanvas(), p = await workbenchPage({ images: true });
  try {
    const groups = [value(await p.api.materialCollections.create({ name: '课程' })), value(await p.api.materialCollections.create({ name: '复习' }))];
    const materials = value(await p.api.materials.search({})).items;
    value(await p.api.materialCollections.updateMemberships({ materialIds: [materials[0].id], changes: [{ collectionId: groups[0].id, included: true }] }));
    value(await p.api.materialCollections.updateMemberships({ materialIds: [materials[1].id], changes: [{ collectionId: groups[1].id, included: true }] }));
    await p.click('打开素材篮'); await p.wait(() => p.host.querySelectorAll('.material-card').length === 2);
    await p.click('批量选择');
    await act(async () => p.host.querySelector<HTMLInputElement>('.select-page input')!.click());
    await p.click('设置素材集');
    expect(p.host.querySelector<HTMLInputElement>('[aria-label="归属素材集：复习"]')!.indeterminate).toBe(true);
    await act(async () => p.host.querySelector<HTMLInputElement>('[aria-label="归属素材集：课程"]')!.click());
    await p.click('应用归属'); await p.wait(() => !p.host.querySelector('.confirm-dialog'));
    expect(value(await p.api.materials.get({ materialId: materials[1].id })).collectionIds).toEqual(expect.arrayContaining(groups.map(group => group.id)));
    expect(value(await p.api.materials.get({ materialId: materials[0].id })).collectionIds).toEqual([groups[0].id]);
    for (let n = 0; n < 29; n++) await p.importImage();
    await p.click('刷新'); await p.wait(() => Boolean(p.button('下一页')));
    await p.click('预览素材 1');
    await act(async () => p.host.querySelector<HTMLInputElement>('[aria-label="选择素材 1"]')!.click());
    await p.click('下一页'); await p.wait(() => Boolean(p.button('回到首页')) && p.host.querySelectorAll('.material-card').length === 1);
    expect(p.host.querySelector('.material-editor')).toBeNull();
    expect(p.button('取消选择')).toBeUndefined();
    await p.click('回到首页'); await p.wait(() => p.host.querySelectorAll('.material-card').length === 30);
  } finally { await p.close(); restore(); }
}, 20000);

test('workbench screenshots inherit the visible collection only while the material basket is open', async () => {
  const begin = vi.fn(async () => ({ ok: false as const, error: { code: 'CANCELLED', messageKey: 'CANCELLED', actions: [] } }));
  const unused = async (): Promise<never> => { throw Error('unused'); };
  const p = await workbenchPage({ capture: { begin, getSession: unused, confirm: unused, cancel: unused, finish: unused, onCompleted: () => () => {} } });
  try {
    const group = value(await p.api.materialCollections.create({ name: '截图目的地' }));
    await p.click('打开素材篮'); await p.wait(() => Boolean(p.button('筛选素材')) && !p.button('筛选素材').disabled);
    await select(p.host, '素材查看范围', group.id); await p.wait(() => !p.button('截取屏幕区域').disabled);
    await p.click('截取屏幕区域'); await p.wait(() => begin.mock.calls.length === 1);
    expect(begin.mock.calls[0]).toEqual([{ materialCollectionId: group.id }]);
    await p.click('笔记'); await p.click('截取屏幕区域'); await p.wait(() => begin.mock.calls.length === 2);
    expect(begin.mock.calls[1]).toEqual([{}]);
  } finally { await p.close(); }
});

test('a failed annotation save preserves filters and the editor, and retry saves before hiding the material', async () => {
  const restore = installBrowserCanvas(), p = await workbenchPage({ images: true });
  try {
    await p.click('打开素材篮'); await p.click('图片素材 1');
    await p.click('问题与批注'); await p.click('添加整图问题');
    await fill(p.host, '问题（整张图片）', '筛选之前必须保存这条问题');
    const save = window.inknote.materials.updateAnnotations;
    window.inknote.materials.updateAnnotations = async () => ({ ok: false, error: { code: 'STALE_MATERIAL', messageKey: 'STALE_MATERIAL', actions: [] } });
    await select(p.host, '素材使用情况', 'unused');
    await p.wait(() => Boolean(p.host.querySelector('[role="alert"]')));
    expect(p.button('筛选素材').title).toBe('筛选素材');
    expect((p.host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('筛选之前必须保存这条问题');
    expect(p.host.querySelector('.basket-heading h1')?.textContent).toBe('图片素材 1');
    window.inknote.materials.updateAnnotations = save;
    await select(p.host, '素材使用情况', 'unused');
    await p.wait(() => !p.button('图片素材 1') && !p.host.querySelector('textarea'));
    const material = value(await p.api.materials.search({ query: '图片素材 1' })).items[0];
    expect(material.annotations.items).toEqual([expect.objectContaining({ text: '筛选之前必须保存这条问题' })]);
  } finally { await p.close(); restore(); }
});

test('pasting into a filtered collection keeps filters, inherits the collection and offers a way to view hidden material', async () => {
  const restore = installBrowserCanvas(), p = await workbenchPage({ images: true });
  try {
    const group = value(await p.api.materialCollections.create({ name: '课程图片' }));
    await p.click('打开素材篮'); await p.wait(() => Boolean(p.button('筛选素材')) && !p.button('筛选素材').disabled);
    await select(p.host, '素材查看范围', group.id);
    await p.wait(() => !p.button('图片素材 1'));
    await fill(p.host, '搜索素材', '不可能匹配的名字');
    await p.wait(() => !p.button('筛选素材').disabled && p.host.querySelectorAll('.material-card').length === 0);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)); });
    let imported = '';
    window.inknote.runtime.importClipboard = async input => { const result = await p.importImage(input?.materialCollectionId); imported = result.materialId; return { ok: true, value: result }; };
    await p.click('粘贴图片'); await p.wait(() => Boolean(p.button('查看')));
    expect(value(await p.api.materials.get({ materialId: imported })).collectionIds).toEqual([group.id]);
    expect(p.button('清除素材集范围').title).toBe('课程图片');
    expect((p.host.querySelector('[aria-label="搜索素材"]') as HTMLInputElement).value).toBe('不可能匹配的名字');
    expect(p.host.querySelectorAll('.material-card')).toHaveLength(0);
    await p.click('查看'); await p.wait(() => p.host.querySelector('.basket-heading h1')?.textContent?.startsWith('Screenshot ') === true);
    expect(p.button('清除素材集范围')).toBeUndefined();
    expect((p.host.querySelector('[aria-label="搜索素材"]') as HTMLInputElement).value).toBe('');
    expect(p.host.querySelector('.material-card')?.getAttribute('data-material-id')).toBe(imported);
  } finally { await p.close(); restore(); }
});

test('deleting the target collection during clipboard import still reveals the saved ungrouped material', async () => {
  const restore = installBrowserCanvas(), p = await workbenchPage();
  try {
    const group = value(await p.api.materialCollections.create({ name: '采集中被删除' }));
    await p.click('打开素材篮'); await p.wait(() => Boolean(p.button('筛选素材')) && !p.button('筛选素材').disabled);
    await select(p.host, '素材查看范围', group.id); await p.wait(() => !p.button('粘贴图片').disabled);
    let id = '';
    window.inknote.runtime.importClipboard = async input => {
      value(await p.api.materialCollections.remove({ collectionId: group.id }));
      const imported = await p.importImage(input?.materialCollectionId); id = imported.materialId;
      return { ok: true, value: imported };
    };
    await p.click('粘贴图片'); await p.wait(() => p.host.querySelector('.basket-heading h1')?.textContent?.startsWith('Screenshot ') === true);
    expect(value(await p.api.materials.get({ materialId: id })).collectionIds).toEqual([]);
    expect(p.button('清除素材集范围')).toBeUndefined();
    expect(p.host.querySelector('.basket-overlay .inline-notice[role="alert"]')).toBeNull();
  } finally { await p.close(); restore(); }
});
