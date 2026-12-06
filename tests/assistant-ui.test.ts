// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { generationFixture, respond, value } from './support/generation-fixture';
import { createModelTransport } from '../src/service/model/transport';
import { createEditorPreferences } from '../src/main/preferences';

async function assistantPage(sourceBody?: (assetId: string) => string) {
  const f = await generationFixture({ modelTransport: createModelTransport({ allowBrowser: true }), handle(body, _req, res) {
    const images = JSON.parse(body).messages[1].content.filter((part: { type: string }) => part.type === 'image_url');
    respond(res, JSON.stringify({ title: '写作结果', sourceMarkdown: '# 写作结果\n\n这是一段可以采用的文字。', imageReports: images.map((_: unknown, index: number) => ({ imageId: `image_${index + 1}`, state: 'readable', warning: '' })) }));
  } });
  if (sourceBody) value(await f.api.drafts.save({ draftId: f.file.id, leaseId: f.editor.leaseId, editSeq: 2, content: { bodyMarkdown: sourceBody(f.image.asset.assetId), attachmentAssetIds: [] } }));
  window.inknote = { ...f.api, preferences: createEditorPreferences(join(f.folder, '.preferences')), model: {
    getConfiguration: async () => ({ ok: true, value: await f.modelRuntime.getConfiguration() }), configure: async () => { throw Error('unused'); },
    test: input => f.api.generation.test(input), getTest: input => f.api.generation.get(input), cancelTest: input => f.api.generation.cancel(input),
  }, runtime: { getState: async () => ({ state: 'ready', libraryEpoch: 'test' }), chooseLibrary: async () => { throw Error('unused'); }, onStateChanged: () => () => {}, onCloseRequested: () => () => {}, confirmClose: async () => {}, copyText: async () => {}, importClipboard: async () => { throw Error('unused'); },
    getAssetUrl: async id => ({ ok: true, value: { url: `data:image/png;base64,${Buffer.from(value(await f.library.readAsset({ assetId: id })).bytes).toString('base64')}` } }),
  } };
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Range.prototype.getClientRects = () => [] as unknown as DOMRectList; Range.prototype.getBoundingClientRect = () => new DOMRect();
  vi.resetModules(); const { App } = await import('../src/renderer/src/App');
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  const button = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === name || node.getAttribute('aria-label') === name)!;
  const wait = async (check: () => boolean) => { for (let n = 0; n < 300; n++) { await act(async () => { await delay(10); }); if (check()) return; } throw Error(`Page did not settle: ${host.textContent}`); };
  const click = async (name: string) => { await wait(() => Boolean(button(name)) && !button(name).disabled); await act(async () => button(name).click()); };
  const task = async (text: string) => { await act(async () => { const input = host.querySelector<HTMLInputElement>('[aria-label="你想让 AI 做什么"]')!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })); }); };
  await act(async () => root.render(createElement(App))); await wait(() => Boolean(host.querySelector('.cm-content')) && !button('新建笔记').disabled);
  return { f, host, button, wait, click, task, editor: () => EditorView.findFromDOM(host.querySelector('.cm-content')!)!,
    async close() { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); await f.close(); },
  };
}

test('an empty note opens AI writing without images, hides raw prompts and adopts only after confirmation', async () => {
  const p = await assistantPage();
  try {
    await p.click('新建笔记'); expect(p.button('AI 助手')).toBeDefined(); expect(p.button('AI 助手').disabled).toBe(false);
    await p.click('AI 助手'); await p.wait(() => Boolean(p.button('预览发送内容')) && !p.host.querySelector<HTMLInputElement>('[aria-label="你想让 AI 做什么"]')!.disabled);
    const screenshot = p.host.querySelector<HTMLInputElement>('input[name="generation-purpose"][value="screenshot"]')!;
    expect(screenshot.disabled).toBe(true); expect(p.host.querySelector<HTMLInputElement>('input[value="writing"]')?.checked).toBe(true);
    expect(p.button('预览发送内容').disabled).toBe(true); expect(p.host.querySelector('.generation-input-hint')).toBeNull();
    expect(p.host.querySelector('[aria-label="输出 Markdown 模板"]')).toBeNull(); expect(p.host.textContent).not.toContain('固定整理规则');
    expect(p.host.textContent).not.toContain('添加独立的 AI 延伸分析'); expect(p.host.textContent).not.toContain('生成选项');
    await p.task('写一段项目介绍'); await p.click('预览发送内容'); await p.click('发送并生成');
    await p.wait(() => Boolean(p.host.querySelector('[aria-label="AI 候选完整预览"]')));
    expect(p.f.requests).toHaveLength(1); expect(p.f.requests[0]).not.toContain('image_url'); expect(p.f.requests[0]).toContain('写一段项目介绍');
    expect(p.editor().state.doc.toString()).toBe(''); expect(p.host.querySelector('.candidate-document')?.textContent).not.toContain('相关图片');
    await p.click('替换整篇笔记'); await p.click('确认替换'); await p.wait(() => p.editor().state.doc.toString().includes('可以采用的文字'));
    await p.click('撤销编排'); expect(p.editor().state.doc.toString()).toBe('');
  } finally { await p.close(); }
});

test('chapter selection includes descendants and images, respects image exclusion and guards leaving without leaking choices', async () => {
  const p = await assistantPage(id => `# 原标题\n\n## 公开章节\n\n公开段落\n\n| 名称 | 数量 |\n| --- | --- |\n| 项目 | 1 |\n\n![重点](../assets/${id}.png)\n\n## 私密章节\n\n未授权内容`);
  try {
    await p.click('AI 助手'); await p.wait(() => Boolean(p.host.querySelector('[aria-label="选择发送内容：公开章节"]')) && !p.host.querySelector<HTMLInputElement>('[aria-label="选择发送内容：公开章节"]')!.disabled);
    await act(async () => p.host.querySelector<HTMLInputElement>('[aria-label="选择发送内容：公开章节"]')!.click());
    const child = p.host.querySelector<HTMLInputElement>('[aria-label="选择发送内容：公开段落"]')!;
    expect(child.checked).toBe(true); expect(child.disabled).toBe(true);
    expect(p.host.querySelector<HTMLInputElement>('[aria-label="发送图片 image_1"]')!.checked).toBe(true);
    await act(async () => p.host.querySelector<HTMLInputElement>('[aria-label="发送图片 image_1"]')!.click());
    await act(async () => p.host.querySelector<HTMLInputElement>('input[value="polish"]')!.click());
    await p.click('预览发送内容');
    expect(p.host.querySelector<HTMLTextAreaElement>('[aria-label="待发送 Markdown"]')!.value).toContain('![重点](../assets/');
    expect(p.host.querySelector<HTMLTextAreaElement>('[aria-label="待发送 Markdown"]')!.value).not.toContain('未授权内容');
    expect(p.host.querySelectorAll('img[alt^="发送图片"]')).toHaveLength(0);
    await p.click('关闭'); expect(p.host.querySelector('[role="alertdialog"]')?.textContent).toContain('放弃本次选择');
    await p.click('继续选择'); expect(p.button('发送并生成')).toBeDefined(); expect(p.editor().state.readOnly).toBe(true);
    await p.click('返回选择'); expect(p.button('重新选取')).toBeUndefined();
    expect(p.host.querySelector<HTMLInputElement>('[aria-label="发送图片 image_1"]')!.checked).toBe(false);
    await p.click('新建笔记'); await p.click('放弃选择');
    await p.wait(() => !p.host.querySelector('[aria-label="AI 助手"]')); expect(p.editor().state.doc.toString()).toBe(''); expect(p.editor().state.readOnly).toBe(false);
    await p.click('AI 助手'); await p.wait(() => Boolean(p.button('预览发送内容')) && !p.host.querySelector<HTMLInputElement>('[aria-label="你想让 AI 做什么"]')!.disabled);
    expect(p.host.querySelectorAll('.source-selection input:checked')).toHaveLength(0); expect(p.f.requests).toEqual([]);
    await p.click('关闭'); expect(p.host.querySelector('[role="alertdialog"]')).toBeNull();
  } finally { await p.close(); }
});

test('source selection defaults empty, locks editing and sends only a reviewed original paragraph', async () => {
  const p = await assistantPage();
  try {
    await p.click('AI 助手'); await p.wait(() => Boolean(p.host.querySelector('[aria-label="选择发送内容：我的问题"]')) && !p.host.querySelector<HTMLInputElement>('[aria-label="选择发送内容：我的问题"]')!.disabled);
    const choose = async (purpose: string) => { await act(async () => p.host.querySelector<HTMLInputElement>(`input[name="generation-purpose"][value="${purpose}"]`)!.click()); };
    expect(p.host.querySelector<HTMLInputElement>('input[value="screenshot"]')!.disabled).toBe(true);
    expect(p.host.querySelectorAll('.source-selection input:checked')).toHaveLength(0);
    expect(p.editor().state.readOnly).toBe(true);
    expect(p.button('撤销编排').disabled).toBe(true);
    await choose('answer'); expect(p.button('发送并生成')).toBeUndefined();
    await p.task('解释一下这个概念');
    await act(async () => p.host.querySelector<HTMLInputElement>('[aria-label="选择发送内容：我的问题"]')!.click());
    await p.click('预览发送内容'); expect(p.f.requests).toHaveLength(0);
    expect(p.host.querySelector<HTMLTextAreaElement>('[aria-label="待发送 Markdown"]')!.value).toBe('我的问题');
    expect(p.host.querySelector<HTMLTextAreaElement>('[aria-label="待发送 Markdown"]')!.readOnly).toBe(true);
    await choose('writing'); expect(p.button('发送并生成')).toBeUndefined();
    expect(p.host.querySelector<HTMLInputElement>('[aria-label="你想让 AI 做什么"]')!.value).toBe('解释一下这个概念');
    await p.click('预览发送内容'); await p.click('发送并生成'); await p.wait(() => Boolean(p.host.querySelector('[aria-label="AI 候选完整预览"]')));
    expect(p.f.requests).toHaveLength(1); expect(p.f.requests[0]).toContain('Purpose: Write content'); expect(p.f.requests[0]).toContain('我的问题');
    expect(p.f.requests[0]).not.toContain('image_url'); expect(p.f.requests[0]).not.toContain('原始记录');
    expect(p.editor().state.readOnly).toBe(false); expect(p.button('替换整篇笔记')).toBeUndefined(); expect(p.host.querySelector('[aria-label="建议标题"]')).toBeNull();
    await p.click('插入全部'); await p.click('插入位置 2'); await p.click('确认插入'); await p.wait(() => p.editor().state.doc.toString().includes('可以采用的文字'));
    await p.click('撤销编排'); expect(p.editor().state.doc.toString()).toBe('# 原始记录\n\n我的问题');
    await p.click('更多采用方式'); await p.click('追加到笔记'); await p.wait(() => p.editor().state.doc.toString().includes('可以采用的文字'));
    expect(p.editor().state.doc.toString().startsWith('# 原始记录\n\n我的问题')).toBe(true);
  } finally { await p.close(); }
});

test('polish accepts an existing text note without a task and cannot generate for a blank note', async () => {
  const p = await assistantPage();
  try {
    await p.click('新建笔记'); await p.click('AI 助手'); await p.wait(() => !p.host.querySelector<HTMLInputElement>('[aria-label="你想让 AI 做什么"]')!.disabled);
    await act(async () => p.host.querySelector<HTMLInputElement>('input[value="polish"]')!.click());
    expect(p.button('预览发送内容').disabled).toBe(true); expect(p.host.querySelector('.generation-input-hint')!.textContent).toContain('正文');
    await p.click('关闭'); await act(async () => p.editor().dispatch({ changes: { from: 0, insert: '# 原意\n\n需要保留的事实。' } }));
    await p.click('AI 助手'); await p.wait(() => !p.host.querySelector<HTMLInputElement>('[aria-label="你想让 AI 做什么"]')!.disabled);
    await act(async () => p.host.querySelector<HTMLInputElement>('input[value="polish"]')!.click());
    await p.click('全选'); await p.click('预览发送内容'); await p.click('发送并生成'); await p.wait(() => Boolean(p.host.querySelector('[aria-label="AI 候选完整预览"]')));
    expect(p.f.requests).toHaveLength(1); expect(p.f.requests[0]).toContain('Purpose: Polish notes'); expect(p.f.requests[0]).toContain('需要保留的事实');
    expect(p.editor().state.doc.toString()).toBe('# 原意\n\n需要保留的事实。');
  } finally { await p.close(); }
});
