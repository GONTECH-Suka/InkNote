// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act } from 'react';
import { compositionPage } from './support/composition-page';
import { value } from './support/generation-fixture';
import type { CaptureCompleted } from '../src/shared/capture';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

test('model settings can be dismissed without closing the AI candidate or losing its selection and insertion destination', async () => {
  const p = await compositionPage('# AI 标题\n\n## 章节\n\n继续采用的段落');
  try {
    await p.select('继续采用的段落');
    const candidate = p.host.querySelector('[aria-label="AI 候选完整预览"]');
    const source = p.editor.state.doc.toString();
    for (const close of ['关闭设置', '完成', 'Escape']) {
      await p.click('候选操作'); await p.click('模型设置');
      await p.settle(() => Boolean(p.host.querySelector('dialog[aria-label="设置"]')));
      if (close === 'Escape') await act(async () => p.host.querySelector('dialog[aria-label="设置"]')!.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true })));
      else await p.click(close);
      expect(p.host.querySelector('dialog[aria-label="设置"]')).toBeNull();
      expect(p.host.querySelector('[aria-label="AI 候选完整预览"]')).toBe(candidate);
      expect(p.host.querySelector<HTMLInputElement>('[aria-label="选择内容：继续采用的段落"]')!.checked).toBe(true);
    }
    await p.click('选择插入位置'); await p.click('插入位置 2');
    const preview = p.host.querySelector('[aria-label="插入预览"]');
    await p.click('候选操作'); await p.click('模型设置');
    expect(p.host.querySelector('[role=alertdialog]')).toBeNull();
    await p.click('关闭设置');
    expect(p.host.querySelector('[aria-label="插入预览"]')).toBe(preview);
    expect(p.button('取消插入')).toBeDefined(); expect(p.editor.state.doc.toString()).toBe(source);
    expect(p.f.requests).toHaveLength(1);
  } finally { await p.close(); }
});

test('returning after a model configuration change preserves approved text and refreshes the sending preview explicitly', async () => {
  const p = await compositionPage('# AI 标题\n\n正文');
  try {
    await p.click('再次生成'); await p.settle(() => Boolean(p.button('全选')) && !p.button('全选').disabled);
    expect(p.host.querySelector<HTMLInputElement>('input[value="writing"]')!.checked).toBe(true);
    expect(p.host.querySelector<HTMLInputElement>('input[value="screenshot"]')!.disabled).toBe(true);
    await p.click('全选');
    await act(async () => {
      const input = p.host.querySelector<HTMLInputElement>('[aria-label="你想让 AI 做什么"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '保留这次要求'); input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await p.click('预览发送内容'); await p.settle(() => Boolean(p.button('发送并生成')) && !p.button('发送并生成').disabled);
    await p.click('模型设置'); p.f.changeConfiguration(); await p.click('关闭设置');
    expect(p.button('预览发送内容')).toBeDefined();
    expect(p.host.querySelector<HTMLInputElement>('[aria-label="你想让 AI 做什么"]')!.value).toBe('保留这次要求');
    expect(p.host.querySelector<HTMLInputElement>('[aria-label="选择发送内容：我的问题"]')!.checked).toBe(true);
    expect(p.f.requests).toHaveLength(1);
    await p.click('预览发送内容'); await p.click('发送并生成');
    await p.settle(() => Boolean(p.host.querySelector('[aria-label="AI 候选完整预览"]')));
    expect(p.f.requests).toHaveLength(2); expect(p.f.requests[1]).toContain('我的问题'); expect(p.f.requests[1]).toContain('保留这次要求');
  } finally { await p.close(); }
});

test('a completed system screenshot cannot silently replace a pending image placement', async () => {
  const previous = window.inknoteCapture; let completed: (event: CaptureCompleted) => void = () => {};
  window.inknoteCapture = { onCompleted: callback => { completed = callback; return () => {}; } } as typeof window.inknoteCapture;
  const p = await compositionPage('# AI 标题\n\n正文');
  try {
    await p.click('关闭'); await p.click('笔记预览');
    await p.click('插入图片 1'); await p.click('插入位置 2');
    await act(async () => completed({ materialId: p.f.image.materialId, action: 'retain' }));
    await p.settle(() => Boolean(p.host.querySelector('[role=alertdialog]')) || Boolean(p.host.querySelector('[aria-label="素材篮"]')));
    expect(p.host.querySelector('[role=alertdialog]')?.textContent).toContain('尚有内容未插入');
    await p.click('继续原操作');
    expect(p.host.querySelector('[aria-label="插入预览"]')).not.toBeNull();
    expect(p.host.querySelector('[aria-label="素材篮"]')).toBeNull();
  } finally { await p.close(); window.inknoteCapture = previous; }
});

test('leaving a pending insertion for a new file can be cancelled without losing the selection or destination', async () => {
  const p = await compositionPage('# AI 标题\n\n## 小节\n\n待放置段落');
  try {
    await p.select('待放置段落'); await p.click('选择插入位置'); await p.click('插入位置 2');
    await p.click('新建笔记');
    expect(p.host.querySelector('[role=alertdialog]')?.textContent).toContain('尚有内容未插入');
    await p.click('继续原操作');
    expect(p.host.querySelector('[aria-label="插入预览"]')?.textContent).toContain('待放置段落');
    expect(p.editor.state.doc.toString()).toContain('我的问题');
    await p.click('新建笔记'); await p.click('放弃并切换');
    await p.settle(() => !p.host.querySelector('.insertion-target'));
    expect(p.host.querySelector('.cm-content')?.textContent).not.toContain('我的问题');
    expect(p.host.querySelector('[role=alertdialog]')).toBeNull();
  } finally { await p.close(); }
});

test('a single-item list can be selected and inserted once rather than producing empty content', async () => {
  const p = await compositionPage('# 标题\n\n## 章节\n\n- 唯一项目');
  try {
    await p.select('唯一项目'); await p.click('选择插入位置'); await p.click('插入位置 2');
    expect(p.host.querySelector('[aria-label="插入预览"]')?.textContent).toContain('唯一项目');
    await p.click('确认插入');
    await p.settle(() => !p.host.querySelector<HTMLButtonElement>('.candidate-actions button.primary')!.disabled);
    expect(p.editor.state.doc.toString()).toBe('# 原始记录\n\n- 唯一项目\n\n我的问题');
  } finally { await p.close(); }
});

test('the candidate presents one main action and keeps full-document operations in a menu when selecting blocks', async () => {
  const p = await compositionPage('# AI 标题\n\n## 小节\n\n可采用的段落');
  try {
    const footer = p.host.querySelector('.candidate-actions')!;
    expect(footer.querySelector('button.primary')?.getAttribute('aria-label')).toBe('替换整篇笔记');
    expect(p.host.querySelector('[aria-label="建议标题"]')?.closest('[aria-label="AI 候选完整预览"]')).not.toBeNull();
    expect(p.host.querySelector('.candidate-title')).toBeNull();
    await p.select('可采用的段落');
    expect(footer.querySelector('button.primary')?.getAttribute('aria-label')).toBe('选择插入位置');
    expect(footer.querySelector('button.primary')?.textContent).toContain('插入所选');
    await p.click('更多采用方式');
    expect(p.host.querySelector('[role=menu]')?.textContent).toContain('追加所选到文末');
    await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(p.host.querySelector('[role=menu]')).toBeNull();
    expect(document.activeElement).toBe(p.button('更多采用方式'));
    await p.click('更多采用方式');
    await p.click('追加所选到文末'); await p.settle(() => p.editor.state.doc.toString().includes('可采用的段落'));
    expect(p.editor.state.doc.toString()).toContain('我的问题');
  } finally { await p.close(); }
});

test('the writing toolbar switches views without losing edits and offers image placement from a drawer', async () => {
  const p = await compositionPage('# AI 标题\n\n正文');
  try {
    expect(p.host.querySelector('.composition-toolbar')).toBeNull();
    expect(p.host.querySelector('.toolbar [aria-label="编辑源码"]')).not.toBeNull();
    await p.click('编辑源码');
    await act(async () => p.editor.dispatch({ changes: { from: p.editor.state.doc.length, insert: '\n\n保留输入' } }));
    await p.click('笔记预览');
    const drawer = p.host.querySelector<HTMLDetailsElement>('[aria-label="图片位置"]')!;
    expect(drawer.tagName).toBe('DETAILS'); expect(drawer.open).toBe(false);
    await act(async () => { drawer.querySelector('summary')!.click(); });
    await p.click('插入图片 1'); await p.click('插入位置 3'); await p.click('确认插入');
    await p.settle(() => p.editor.state.doc.toString().includes('![图片]'));
    await p.click('撤销编排');
    expect(p.editor.state.doc.toString()).not.toContain('![图片]');
    expect(p.editor.state.doc.toString()).toContain('保留输入');
  } finally { await p.close(); }
});

test('the image picker is available from normal split, source and preview modes without opening AI', async () => {
  const p = await compositionPage('# AI 标题\n\n正文');
  try {
    await p.click('关闭');
    const original = p.editor.state.doc.toString();
    for (const mode of ['分屏显示', '编辑源码', '笔记预览']) {
      await p.click(mode);
      const picker = p.host.querySelector<HTMLDetailsElement>('.writing-toolbar [aria-label="图片位置"]');
      expect(picker, `image picker should be available in ${mode}`).not.toBeNull();
      await act(async () => picker!.querySelector('summary')!.click());
      await p.click('插入图片 1');
      expect(p.host.querySelector('[aria-label="插入位置 1"]')).not.toBeNull();
      expect(p.button('笔记预览').getAttribute('aria-pressed')).toBe('true');
      await p.click('取消插入图片 1');
      expect(p.host.querySelector('[aria-label="插入位置 1"]')).toBeNull();
      expect(p.host.querySelector('[aria-label="AI 助手"]')).toBeNull();
      expect(p.editor.state.doc.toString()).toBe(original);
      await act(async () => picker!.open = false);
    }
  } finally { await p.close(); }
});

test('moving an image from the image list can be cancelled from the same action without changing the note', async () => {
  const p = await compositionPage('# AI 标题\n\n正文', { extraAttachment: true });
  try {
    await p.click('关闭'); await p.click('笔记预览');
    const original = p.editor.state.doc.toString();
    await p.click('插入图片 1'); await p.click('插入位置 2'); await p.click('取消插入图片 1');
    expect(p.button('插入位置 1')).toBeUndefined();
    expect(p.host.querySelector('[aria-label="插入预览"]')).toBeNull();
    expect(p.editor.state.doc.toString()).toBe(original);
    await p.click('插入图片 1'); await p.click('插入位置 2'); await p.click('确认插入');
    await p.settle(() => Boolean(p.button('从列表移动图片 1')) && !p.button('从列表移动图片 1').disabled);
    const before = p.editor.state.doc.toString();
    await p.click('从列表移动图片 1'); await p.click('插入位置 3');
    expect(p.host.querySelector('[aria-label="插入预览"]')).not.toBeNull();
    const cancel = p.host.querySelector<HTMLButtonElement>('.composition-image-list [aria-label="取消移动图片 1"]');
    expect(cancel, 'the selected image action should offer cancellation').not.toBeNull();
    await act(async () => cancel!.click());
    expect(p.host.querySelector('[aria-label="插入预览"]')).toBeNull();
    expect(p.button('插入位置 1')).toBeUndefined();
    expect(p.host.querySelector('[role=alertdialog]')).toBeNull();
    expect(p.button('从列表移动图片 1')).toBeDefined();
    expect(p.editor.state.doc.toString()).toBe(before);
    await p.click('移动图片 1'); await p.click('插入图片 1');
    expect(p.host.querySelector('[role=alertdialog]')?.textContent).toContain('尚有内容未插入');
    await p.click('继续原操作'); await p.click('取消移动图片 1');
    expect(p.button('插入位置 1')).toBeUndefined();
    expect(p.editor.state.doc.toString()).toBe(before);
  } finally { await p.close(); }
});

test('an older AI candidate calls out a synchronized external edit before replacing the note', async () => {
  const p = await compositionPage('# Candidate\n\nBased on the original');
  try {
    await p.click('保存');
    await p.settle(() => p.host.querySelector('.document-meta')?.textContent?.includes('已保存') === true);
    const notes = join(p.f.folder, 'notes');
    const file = join(notes, (await readdir(notes))[0]);
    await writeFile(file, '# External version');
    await act(async () => window.dispatchEvent(new Event('focus')));
    await p.settle(() => p.editor.state.doc.toString() === '# External version');
    await p.click('替换整篇笔记');
    await p.settle(() => Boolean(p.button('确认替换') && !p.button('确认替换').disabled));
    expect(p.host.querySelector('[role=alertdialog]')?.textContent).toContain('笔记在生成后已有修改');
    await p.click('取消');
    expect(p.editor.state.doc.toString()).toBe('# External version');

    await p.click('替换整篇笔记');
    await writeFile(file, '# Another external edit');
    await p.click('确认替换');
    await p.settle(() => p.host.textContent?.includes('笔记已变化，请核对后重新发起整篇替换') === true);
    expect(p.editor.state.doc.toString()).not.toContain('Based on the original');
    expect(await readFile(file, 'utf8')).toBe('# Another external edit');
  } finally { await p.close(); }
});

test('whole-note replacement follows automatic saving and rejects a changed confirmation snapshot', async () => {
  const p = await compositionPage('# AI 标题\n\n自动保存整篇正文');
  try {
    await p.click('替换整篇笔记');
    await act(async () => p.editor.dispatch({ changes: { from: p.editor.state.doc.length, insert: '\n\n确认期间的新输入' } }));
    await p.click('确认替换'); expect(p.editor.state.doc.toString()).toContain('确认期间的新输入');
    expect(p.editor.state.doc.toString()).not.toContain('自动保存整篇正文');
    expect(p.host.textContent).toContain('笔记已变化');
    await p.click('设置'); await p.settle(() => Boolean(p.host.querySelector('[aria-label="保存方式"]')));
    await act(async () => { const select = p.host.querySelector<HTMLSelectElement>('[aria-label="保存方式"]')!; select.value = 'auto'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await p.settle(() => p.host.querySelector('.document-meta')?.textContent?.includes('已保存') === true); await p.click('完成');
    const originalNote = value(await p.f.api.notes.search({ query: '确认期间的新输入' })).items[0];
    await p.click('替换整篇笔记'); await p.click('确认替换');
    await p.settle(() => p.host.querySelector('.document-meta')?.textContent?.includes('已保存') === true && p.editor.state.doc.toString().includes('自动保存整篇正文'));
    const saved = value(await p.f.api.notes.read({ noteId: originalNote.id }));
    expect(saved.bodyMarkdown).toContain('自动保存整篇正文'); expect(saved.bodyMarkdown).not.toContain('确认期间的新输入');
    expect(p.f.requests).toHaveLength(1);
  } finally { await p.close(); }
});

test('whole replacement removes unsent attachments on save and undo restores their file references', async () => {
  const p = await compositionPage('# AI 标题\n\n替换后的唯一正文', { extraAttachment: true });
  try {
    expect(p.button('插入图片 2')).toBeDefined();
    await p.click('替换整篇笔记'); await p.click('确认替换'); await p.settle(() => !p.button('替换整篇笔记').disabled);
    await p.click('保存'); await p.settle(() => p.host.querySelector('.document-meta')?.textContent?.includes('已保存') === true);
    const notes = value(await p.f.api.notes.search({ query: '替换后的唯一正文' })).items;
    const note = value(await p.f.api.notes.read({ noteId: notes[0].id }));
    expect(note.images).toHaveLength(1); expect(note.bodyMarkdown).not.toContain(p.extraAssetId);
    await p.click('撤销编排'); expect(p.editor.state.doc.toString()).toBe('# 原始记录\n\n我的问题');
    expect(p.button('插入图片 2')).toBeDefined();
    await p.click('重做编排'); expect(p.button('插入图片 1')).toBeUndefined();
    expect(value(await p.f.library.readAsset({ assetId: p.extraAssetId! })).bytes.byteLength).toBeGreaterThan(0);
  } finally { await p.close(); }
});

test('whole-note replacement needs confirmation, uses the AI title and body, and supports one-step undo', async () => {
  const p = await compositionPage('# AI 原始标题\n\n## 完整章节\n\n整篇新正文');
  try {
    expect(p.button('替换整篇笔记')).toBeDefined();
    await p.click('替换整篇笔记');
    expect(p.host.querySelector('[role=alertdialog]')?.textContent).toContain('替换整篇笔记');
    expect(p.editor.state.doc.toString()).toBe('# 原始记录\n\n我的问题');
    await p.click('取消'); expect(p.editor.state.doc.toString()).toContain('我的问题');
    await p.click('替换整篇笔记'); await p.click('确认替换');
    await p.settle(() => !p.button('替换整篇笔记').disabled);
    expect(p.editor.state.doc.toString()).toMatch(/^# 建议标题/);
    expect(p.editor.state.doc.toString()).toContain('## 完整章节');
    expect(p.editor.state.doc.toString()).toContain('整篇新正文');
    expect(p.editor.state.doc.toString()).not.toContain('我的问题');
    expect(p.editor.state.doc.toString().match(/!\[/g)).toHaveLength(1);
    await p.click('撤销编排'); expect(p.editor.state.doc.toString()).toBe('# 原始记录\n\n我的问题');
    await p.click('重做编排'); expect(p.editor.state.doc.toString()).not.toContain('我的问题');
    expect(p.f.requests).toHaveLength(1);
  } finally { await p.close(); }
});

test('generation shows a live waiting indicator and removes it when the user cancels', async () => {
  let calls = 0, release = () => {};
  const p = await compositionPage('# 标题\n\n等待测试', { handle(_res, reply) { if (++calls === 1) reply(); else release = reply; } });
  try {
    await p.click('再次生成'); await p.click('全选'); await p.click('预览发送内容');
    await p.click('发送并生成'); await p.settle(() => calls === 2);
    const status = p.host.querySelector('[aria-label="模型正在生成"]');
    expect(status?.getAttribute('aria-busy')).toBe('true');
    expect(status?.querySelector('.generation-spinner')).not.toBeNull();
    await p.click('取消生成');
    await p.settle(() => !p.host.querySelector('[aria-label="模型正在生成"]'));
    expect(p.editor.state.doc.toString()).toBe('# 原始记录\n\n我的问题');
  } finally { release(); await p.close(); }
});

test('the complete AI document is visible as a readable preview with selectable headings, tables and code', async () => {
  const p = await compositionPage('# 文档标题\n\n## 原理\n\n完整解释段落\n\n| 参数 | 值 |\n| --- | --- |\n| A | 3 |\n\n### 示例\n\n```ts\nconst answer = 3;\n```\n\n## 总结\n\n最终结论');
  try {
    const preview = p.host.querySelector('[aria-label="AI 候选完整预览"]');
    expect(preview).not.toBeNull();
    expect(Array.from(preview!.querySelectorAll('h2,h3')).map(node => node.textContent)).toEqual(['相关图片','原理','示例','总结']);
    expect(preview!.querySelector('table')?.textContent).toContain('参数');
    expect(preview!.querySelector('pre code')?.textContent).toContain('const answer = 3;');
    expect(preview!.querySelector('details:not([open])')).toBeNull();
    await p.select('表格'); expect(preview!.querySelector('[aria-label="选择内容：表格"]')?.closest('section')?.classList.contains('is-selected')).toBe(true);
    await p.click('选择插入位置'); await p.click('插入位置 2'); await p.click('确认插入');
    await p.settle(() => !p.host.querySelector<HTMLButtonElement>('.candidate-actions button.primary')!.disabled);
    expect(p.editor.state.doc.toString()).toContain('| 参数 | 值 |');
    expect(p.editor.state.doc.toString()).not.toContain('const answer');
  } finally { await p.close(); }
});

test('switching candidate selection while an image awaits insertion asks before abandoning it', async () => {
  const p = await compositionPage('# 标题\n\n## 新内容\n\n准备插入的段落');
  try {
    await p.click('插入图片 1'); await p.click('插入位置 2');
    await p.settle(() => Boolean(p.host.querySelector('[aria-label="插入预览"] img')));
    expect(p.host.querySelector('[aria-label="插入预览"] img')).not.toBeNull();
    await p.select('准备插入的段落');
    expect(p.host.querySelector('[role="alertdialog"]')?.textContent).toContain('尚有内容未插入');
    expect(p.editor.state.doc.toString()).toBe('# 原始记录\n\n我的问题');
    await p.click('继续原操作');
    expect(p.host.querySelector('[aria-label="插入预览"] img')).not.toBeNull();
    expect(p.host.querySelector<HTMLInputElement>('[aria-label="选择内容：准备插入的段落"]')!.checked).toBe(false);
    await p.select('准备插入的段落'); await p.click('放弃并切换');
    expect(p.host.querySelector('[aria-label="插入预览"]')).toBeNull();
    expect(p.host.querySelector<HTMLInputElement>('[aria-label="选择内容：准备插入的段落"]')!.checked).toBe(true);
    await p.click('选择插入位置'); await p.click('取消插入');
    expect(p.host.querySelector('[aria-label="插入位置 2"]')).toBeNull();
    await p.click('插入图片 1'); await p.click('关闭');
    expect(p.host.querySelector('[role="alertdialog"]')).not.toBeNull();
    await p.click('继续原操作'); expect(p.host.querySelector('[aria-label="AI 助手"]')).not.toBeNull();
    await p.click('关闭'); await p.click('放弃并切换');
    expect(p.host.querySelector('[aria-label="AI 助手"]')).toBeNull();
    expect(p.host.querySelector('[role="alertdialog"]')).toBeNull();
  } finally { await p.close(); }
});

test('selecting a chapter and its descendants inserts each piece once and keeps fenced Markdown intact', async () => {
  const p = await compositionPage('# 标题\n\n## 章节\n\n章节说明\n\n### 子节\n\n- 子项\n\n```md\n# 代码标题\n| 不是表格 |\n```');
  try {
    await p.select('章节'); await p.select('章节说明'); await p.select('子节'); await p.select('代码块');
    await p.click('选择插入位置'); await p.click('插入位置 2'); await p.click('确认插入');
    await p.settle(() => !p.host.querySelector<HTMLButtonElement>('.candidate-actions button.primary')!.disabled);
    const text = p.editor.state.doc.toString();
    expect(text.match(/章节说明/g)).toHaveLength(1); expect(text.match(/### 子节/g)).toHaveLength(1);
    expect(text).toContain('```md\n# 代码标题\n| 不是表格 |\n```');
    await p.click('撤销编排'); expect(p.editor.state.doc.toString()).toBe('# 原始记录\n\n我的问题');
  } finally { await p.close(); }
});

test('moving a reference-style image preserves text, saves one usable image, and can restore its original syntax', async () => {
  const p = await compositionPage('# 标题\n\n说明');
  try {
    const before = `# 笔记\n\n前文\n\n![旧图][picture]\n\n后文\n\n[picture]: ../assets/${p.f.image.asset.assetId}.png`;
    await act(async () => p.editor.dispatch({ changes: { from: 0, to: p.editor.state.doc.length, insert: before } }));
    await p.click('移动图片 1'); await p.click('插入位置 2'); await p.click('确认插入'); await p.settle(() => !p.host.querySelector<HTMLButtonElement>('.candidate-actions button.primary')!.disabled);
    expect(p.editor.state.doc.toString().indexOf('![旧图]')).toBeLessThan(p.editor.state.doc.toString().indexOf('前文'));
    await p.click('保存'); await p.settle(() => p.host.querySelector('.document-meta')?.textContent?.includes('已保存') === true);
    const note = value(await p.f.api.notes.search({ query: '前文' })).items[0];
    expect(value(await p.f.api.notes.read({ noteId: note.id })).images).toHaveLength(1);
    await p.click('撤销编排'); expect(p.editor.state.doc.toString()).toBe(before);
  } finally { await p.close(); }
});

test('inserting a referenced paragraph cannot change a reference with the same name in the original note', async () => {
  const p = await compositionPage('# 标题\n\n## 章节\n\n候选 [新资料][same]\n\n[same]: /new');
  try {
    const original = '# 原文\n\n已有 [资料][same]\n\n[same]: /old';
    await act(async () => p.editor.dispatch({ changes: { from: 0, to: p.editor.state.doc.length, insert: original } }));
    await p.select('候选 新资料'); await p.click('选择插入位置'); await p.click('插入位置 2'); await p.click('确认插入');
    await p.settle(() => !p.host.querySelector<HTMLButtonElement>('.candidate-actions button.primary')!.disabled);
    expect(p.editor.state.doc.toString()).toContain('候选 [新资料](</new>)');
    expect(p.editor.state.doc.toString()).toContain('已有 [资料][same]');
    expect(p.editor.state.doc.toString().match(/^\[same\]:/gm)).toHaveLength(1);
    expect(p.editor.state.doc.toString()).toContain('[same]: /old');
    expect(p.host.querySelector('.adopted-mark')).not.toBeNull();
    await p.select('候选 新资料');
    await p.click('选择插入位置'); expect(p.host.textContent).toContain('是否再次插入');
  } finally { await p.close(); }
});

test('undo after saving a partial adoption preserves the original note and the automatically placed attachment', async () => {
  const p = await compositionPage('# 建议\n\n## 章节\n\n新增段落');
  try {
    await p.select('新增段落'); await p.click('选择插入位置'); await p.click('插入位置 2'); await p.click('确认插入');
    await p.settle(() => !p.host.querySelector<HTMLButtonElement>('.candidate-actions button.primary')!.disabled);
    await p.click('保存'); await p.settle(() => p.host.querySelector('.document-meta')?.textContent?.includes('已保存') === true);
    expect(p.editor.state.doc.toString()).toContain('新增段落');
    await p.click('撤销编排');
    expect(p.editor.state.doc.toString()).not.toContain('新增段落');
    expect(p.editor.state.doc.toString()).toContain('我的问题');
    expect(p.editor.state.doc.toString()).toContain(p.f.image.asset.assetId);
    await p.click('重做编排'); expect(p.editor.state.doc.toString().match(/新增段落/g)).toHaveLength(1);
    await p.click('保存'); await p.settle(() => p.host.querySelector('.document-meta')?.textContent?.includes('已保存') === true);
    await p.click('撤销编排'); expect(p.editor.state.doc.toString()).not.toContain('新增段落');
    expect(p.editor.state.doc.toString().match(/我的问题/g)).toHaveLength(1);
  } finally { await p.close(); }
});
