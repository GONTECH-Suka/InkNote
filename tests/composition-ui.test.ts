// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';
import { generationFixture, value, respond } from './support/generation-fixture';
import { createEditorPreferences } from '../src/main/preferences';
import { join } from 'node:path';
import { createModelTransport } from '../src/service/model/transport';

test('structured adoption keeps tables whole, places content between paragraphs, independently adopts titles and moves images with undo', async () => {
  const f = await generationFixture({ modelTransport: createModelTransport({ allowBrowser: true }), handle(_body, _req, res) { respond(res, JSON.stringify({ title: '完整笔记的建议标题', sourceMarkdown: '# AI 标题\n\n## 第一节\n\n解释段落。\n\n| 项目 | 数值 |\n| --- | --- |\n| 温度 | 25 |\n\n- 列表甲\n- 列表乙\n\n```ts\n# 代码中的井号\n```\n\n## 第二节\n\n另一段解释。', suggestedQuestions: [], imageReports: [{ imageId: 'image_1', state: 'readable', warning: '' }] })); } });
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    const p = value(await f.prepare()), j = value(await f.api.generation.start({ previewId: p.previewId })); await f.wait(j.jobId);
    window.inknote = { ...f.api, preferences: createEditorPreferences(join(f.folder, '.settings')), model: {
      getConfiguration: async () => ({ ok: true, value: await f.modelRuntime.getConfiguration() }), configure: async () => { throw Error('unused'); },
      test: input => f.api.generation.test(input), getTest: input => f.api.generation.get(input), cancelTest: input => f.api.generation.cancel(input),
    }, runtime: { getState: async () => ({ state: 'ready', libraryEpoch: 'test' }), chooseLibrary: async () => { throw Error('unused'); }, onStateChanged: () => () => {}, onCloseRequested: () => () => {}, copyText: async () => {}, confirmClose: async () => {}, importClipboard: async () => { throw Error('unused'); },
      getAssetUrl: async id => ({ ok: true, value: { url: `data:image/png;base64,${Buffer.from(value(await f.library.readAsset({ assetId: id })).bytes).toString('base64')}` } }),
    } };
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Range.prototype.getClientRects = () => [] as unknown as DOMRectList; Range.prototype.getBoundingClientRect = () => new DOMRect();
    const { App } = await import('../src/renderer/src/App');
    const button = (name: string) => Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(node => node.textContent === name || node.getAttribute('aria-label') === name)!;
    async function click(name: string) {
      if (!button(name) && ['追加到笔记', '替换整篇笔记'].includes(name)) await act(async () => button('更多采用方式').click());
      await settle(() => Boolean(button(name)) && !button(name).disabled);
      await act(async () => {
        for (let parent = button(name).parentElement; parent; parent = parent.parentElement) if (parent instanceof HTMLDetailsElement && !parent.open) parent.querySelector('summary')!.click();
        button(name).click();
      });
    }
    async function settle(check: () => boolean) { for (let i = 0; i < 250; i++) { await act(async () => { await delay(10); }); if (check()) return; } throw Error(`UI did not settle: ${host.textContent}`); }
    await act(async () => root.render(createElement(App))); await settle(() => Boolean(host.querySelector('.cm-content')));
    const editor = EditorView.findFromDOM(host.querySelector('.cm-content')!)!;
    await click('AI 助手'); await settle(() => Boolean(host.querySelector('[aria-label="候选内容大纲"]')));
    expect(host.querySelector('[aria-label="选择内容：第一节"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="选择内容：表格"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="选择内容：代码块"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="选择内容：列表甲"]')).not.toBeNull();
    await act(async () => host.querySelector<HTMLInputElement>('[aria-label="选择内容：表格"]')!.click());
    await click('选择插入位置'); await click('插入位置 2');
    expect(host.querySelector('[aria-label="插入预览"] table')?.textContent).toContain('温度');
    await click('确认插入'); await settle(() => host.textContent!.includes('已插入'));
    expect(editor.state.doc.toString()).toBe('# 原始记录\n\n| 项目 | 数值 |\n| --- | --- |\n| 温度 | 25 |\n\n我的问题');
    await click('撤销编排'); expect(host.querySelector('.adopted-mark')).toBeNull();
    await click('重做编排'); expect(host.querySelector('.adopted-mark')).not.toBeNull();
    await act(async () => host.querySelector<HTMLInputElement>('[aria-label="选择内容：表格"]')!.click());
    await click('选择插入位置'); expect(host.textContent).toContain('是否再次插入'); await click('取消重复插入');
    await click('采用标题'); await settle(() => editor.state.doc.toString().startsWith('# 完整笔记的建议标题'));
    await click('撤销编排'); expect(editor.state.doc.toString()).toMatch(/^# 原始记录/);
    await click('插入图片 1'); await click('插入位置 4'); await click('确认插入'); await settle(() => Boolean(button('移动图片 1')));
    const before = editor.state.doc.toString(); expect(before.indexOf('我的问题')).toBeLessThan(before.indexOf('![图片]'));
    await click('移动图片 1'); await click('插入位置 3'); await click('确认插入');
    expect(editor.state.doc.toString().indexOf('![图片]')).toBeLessThan(editor.state.doc.toString().indexOf('我的问题'));
    expect(editor.state.doc.toString().match(/!\[/g)).toHaveLength(1);
    await click('撤销编排'); expect(editor.state.doc.toString()).toBe(before);
    await click('选择插入位置'); await click('仍然插入'); await click('插入位置 2');
    await click('编辑源码'); await act(async () => editor.dispatch({ changes: { from: editor.state.doc.length, insert: '\n\n手工补充' } }));
    await click('笔记预览'); expect(host.querySelector('[aria-label="插入预览"]')).toBeNull();
    expect(host.textContent).toContain('正文已变化，请重新选择插入位置');
    expect(host.querySelector<HTMLInputElement>('[aria-label="选择内容：表格"]')!.checked).toBe(true);
    await click('设置');
    await settle(() => Boolean(host.querySelector('[aria-label="保存方式"]')));
    await act(async () => { const select = host.querySelector<HTMLSelectElement>('[aria-label="保存方式"]')!; select.value = 'auto'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await settle(() => host.querySelector('.document-meta')?.textContent?.includes('已保存') === true);
    await click('完成');
    expect(host.querySelector('[aria-label="AI 助手"]')).not.toBeNull();
    expect(value(await f.api.generation.getCandidate({ jobId: j.jobId })).appliedBlockIds).toContain('title');
    expect(f.requests).toHaveLength(1);
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); await f.close(); }
}, 10000);
