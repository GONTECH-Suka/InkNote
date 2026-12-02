// @vitest-environment jsdom
import { act } from 'react';
import { expect, test } from 'vitest';
import { workbenchPage } from './support/workbench-page';

test('repeated sidebar and tab navigation keeps exactly one image picker and one more menu for the active note', async () => {
  const page = await workbenchPage({ images: true });
  try {
    for (let index = 0; index < 20; index++) {
      const title = index % 2 ? 'Second' : 'First';
      if (index < 10) await page.open(title);
      else {
        const tab = [...page.host.querySelectorAll<HTMLButtonElement>('[role=tab]')].find(node => node.textContent === title)!;
        await act(async () => tab.click());
        await page.wait(() => page.editor().state.doc.toString().startsWith(`# ${title}`));
      }
      expect(page.host.querySelectorAll('.writing-toolbar [aria-label="图片位置"]'), `only one image picker after switch ${index + 1}`).toHaveLength(1);
      expect(page.host.querySelectorAll('.writing-toolbar [aria-label="更多"]')).toHaveLength(1);
    }
  } finally { await page.close(); }
});

test('image actions have a plain label, reset on note changes and show only the active note images', async () => {
  const page = await workbenchPage({ images: true });
  const picker = () => page.host.querySelector<HTMLDetailsElement>('.writing-toolbar [aria-label="图片位置"]')!;
  try {
    await page.open('First');
    expect(picker().querySelector('summary')?.textContent).toBe('图片');
    await act(async () => picker().querySelector('summary')!.click());
    await page.wait(() => Boolean(picker().querySelector('img')));
    const firstImage = picker().querySelector('img')!.src;
    await page.open('Second'); expect(picker().open).toBe(false);
    await act(async () => picker().querySelector('summary')!.click());
    await page.wait(() => Boolean(picker().querySelector('img')));
    expect(picker().querySelector('img')!.src).not.toBe(firstImage);
    const source = page.editor().state.doc.toString();
    await page.click('从列表移动图片 1'); await page.click('取消移动图片 1');
    expect(page.editor().state.doc.toString()).toBe(source);
    await page.click('更多'); expect(page.host.querySelector('[role=menu]')).not.toBeNull();
    await page.open('First'); expect(page.host.querySelector('[role=menu]')).toBeNull(); expect(picker().open).toBe(false);
    await page.click('新建笔记'); await page.wait(() => page.editor().state.doc.length === 0);
    expect(picker()).toBeNull();
    await page.open('First'); expect(page.host.querySelectorAll('.writing-toolbar [aria-label="图片位置"]')).toHaveLength(1);
    await page.click('关闭First'); await page.wait(() => page.editor().state.doc.length === 0);
    expect(picker()).toBeNull();
    await page.open('Second');
    expect(page.host.querySelectorAll('.writing-toolbar [aria-label="图片位置"]')).toHaveLength(1);
    await page.click('关闭Second'); await page.wait(() => page.editor().state.doc.length === 0);
    expect(picker()).toBeNull(); expect(page.host.querySelectorAll('.writing-toolbar [aria-label="更多"]')).toHaveLength(1);
  } finally { await page.close(); }
});
