// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { compositionPage } from './support/composition-page';

test('the original insert action cancels placement without an extra status row and keeps the selected blocks', async () => {
  const p = await compositionPage('# AI 标题\n\n## 章节\n\n准备采用的段落');
  try {
    const original = p.editor.state.doc.toString();
    await p.select('准备采用的段落'); await p.click('选择插入位置');
    expect(p.host.textContent).not.toContain('有内容待放置');
    expect(p.host.textContent).not.toContain('取消本次放置');
    expect(p.host.querySelector('.candidate-actions button.primary')?.textContent).toBe('取消插入');
    await p.click('插入位置 2');
    expect(p.host.querySelector('[aria-label="插入预览"]')?.textContent).toContain('准备采用的段落');
    expect(p.host.querySelector('[aria-label="插入预览"] button')?.textContent).toBe('确认插入');
    await p.click('取消插入');
    expect(p.host.querySelector('[aria-label="插入预览"]')).toBeNull();
    expect(p.host.querySelector('.insertion-target')).toBeNull();
    expect(p.editor.state.doc.toString()).toBe(original);
    expect(p.host.querySelector<HTMLInputElement>('[aria-label="选择内容：准备采用的段落"]')!.checked).toBe(true);
    expect(p.button('选择插入位置').textContent).toContain('1 块');
    await p.click('选择插入位置'); await p.click('插入位置 2'); await p.click('确认插入');
    await p.settle(() => p.editor.state.doc.toString().includes('准备采用的段落'));
    expect(p.button('选择插入位置').textContent).toContain('1 块');
    expect(p.editor.state.doc.toString().match(/准备采用的段落/g)).toHaveLength(1);
  } finally { await p.close(); }
});

test('selecting a whole chapter includes and locks its descendants while other chapters remain selectable', async () => {
  const p = await compositionPage('# AI 标题\n\n## 第一章\n\n第一章说明\n\n### 子章节\n\n- 条目甲\n- 条目乙\n\n## 第二章\n\n独立段落');
  try {
    const input = (label: string) => p.host.querySelector<HTMLInputElement>(`[aria-label="选择内容：${label}"]`)!;
    await p.select('第一章');
    for (const label of ['第一章说明', '子章节', '列表', '条目甲', '条目乙']) {
      expect(input(label).checked).toBe(true); expect(input(label).disabled).toBe(true);
    }
    await p.select('条目甲');
    expect(p.button('选择插入位置').textContent).toContain('1 块');
    expect(input('独立段落').disabled).toBe(false); await p.select('独立段落');
    expect(p.button('选择插入位置').textContent).toContain('2 块');
    await p.click('选择插入位置'); await p.click('插入位置 2'); await p.click('确认插入');
    await p.settle(() => p.editor.state.doc.toString().includes('独立段落'));
    expect(p.editor.state.doc.toString().match(/第一章说明/g)).toHaveLength(1);
    expect(p.editor.state.doc.toString().match(/条目甲/g)).toHaveLength(1);
  } finally { await p.close(); }
});

test('choosing a parent merges smaller selections and deselecting it releases them without restoring stale choices', async () => {
  const p = await compositionPage('# AI 标题\n\n## 第一章\n\n### 子章节\n\n说明段落\n\n- 条目甲\n- 条目乙\n\n## 第二章\n\n独立段落');
  try {
    const input = (label: string) => p.host.querySelector<HTMLInputElement>(`[aria-label="选择内容：${label}"]`)!;
    await p.select('说明段落'); await p.select('条目甲'); await p.select('独立段落');
    expect(p.button('选择插入位置').textContent).toContain('3 块');
    await p.select('子章节'); expect(p.button('选择插入位置').textContent).toContain('2 块');
    await p.select('第一章'); expect(p.button('选择插入位置').textContent).toContain('2 块');
    expect(input('子章节').disabled).toBe(true); expect(input('独立段落').checked).toBe(true);
    await p.select('第一章'); expect(p.button('选择插入位置').textContent).toContain('1 块');
    for (const label of ['子章节', '说明段落', '列表', '条目甲', '条目乙']) {
      expect(input(label).disabled).toBe(false); expect(input(label).checked).toBe(false);
    }
    await p.select('列表');
    expect(input('条目甲').disabled).toBe(true); expect(input('条目乙').checked).toBe(true);
    await p.select('列表'); await p.select('条目甲');
    expect(input('列表').checked).toBe(false); expect(p.button('选择插入位置').textContent).toContain('2 块');
  } finally { await p.close(); }
});

test('a single list item can still be selected and deselected independently of its equal-range parent', async () => {
  const p = await compositionPage('# AI 标题\n\n## 章节\n\n- 唯一项目');
  try {
    const list = p.host.querySelector<HTMLInputElement>('[aria-label="选择内容：列表"]')!;
    const item = p.host.querySelector<HTMLInputElement>('[aria-label="选择内容：唯一项目"]')!;
    await p.select('唯一项目'); expect(item.checked).toBe(true); expect(item.disabled).toBe(false); expect(list.checked).toBe(false);
    await p.select('唯一项目'); expect(p.button('替换整篇笔记')).toBeDefined();
    await p.select('列表'); expect(item.disabled).toBe(true); expect(item.checked).toBe(true);
    await p.select('列表'); expect(item.disabled).toBe(false); expect(item.checked).toBe(false);
    await p.select('唯一项目'); await p.click('选择插入位置'); await p.click('插入位置 2'); await p.click('确认插入');
    await p.settle(() => p.editor.state.doc.toString().includes('唯一项目'));
    expect(p.editor.state.doc.toString().match(/唯一项目/g)).toHaveLength(1);
  } finally { await p.close(); }
});
