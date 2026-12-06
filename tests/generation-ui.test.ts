// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';
import { generationFixture, value } from './support/generation-fixture';
import { createEditorPreferences } from '../src/main/preferences';
import { join } from 'node:path';
import { createModelTransport } from '../src/service/model/transport';
test('the review shows approved Markdown and sibling footer actions while sending the selected image', async () => {
  // The real SDK still calls the local HTTP server; jsdom only needs its browser-environment check adapted.
  const fixture = await generationFixture({ modelTransport: createModelTransport({ allowBrowser: true }) }), host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    const api = fixture.api;
    window.inknote = { ...api, preferences: createEditorPreferences(join(fixture.folder, '.settings')), model: {
      getConfiguration: async () => ({ ok: true, value: await fixture.modelRuntime.getConfiguration() }), configure: async () => { throw Error('unused'); },
      test: input => api.generation.test(input), getTest: input => api.generation.get(input), cancelTest: input => api.generation.cancel(input),
    }, runtime: { getState: async () => ({ state: 'ready', libraryEpoch: 'test' }), chooseLibrary: async () => { throw Error('unused'); }, onStateChanged: () => () => {}, onCloseRequested: () => () => {}, copyText: async () => {}, confirmClose: async () => {}, importClipboard: async () => { throw Error('unused'); },
      getAssetUrl: async id => ({ ok: true, value: { url: `data:image/png;base64,${Buffer.from(value(await fixture.library.readAsset({ assetId: id })).bytes).toString('base64')}` } }),
      getGenerationImageUrl: async input => ({ ok: true, value: { url: `data:image/png;base64,${Buffer.from(value(await fixture.library.readPreviewImage('window', input)).bytes).toString('base64')}` } }),
    } };
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Range.prototype.getClientRects = () => [] as unknown as DOMRectList; Range.prototype.getBoundingClientRect = () => new DOMRect();
    const { App } = await import('../src/renderer/src/App');
    const button = (name: string) => Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(node => node.textContent === name || node.getAttribute('aria-label') === name)!;
    async function settle(check: () => boolean) { for (let i = 0; i < 250; i++) { await act(async () => { await delay(10); }); if (check()) return; } throw Error(`UI did not settle: ${host.textContent}`); }
    await act(async () => root.render(createElement(App))); await settle(() => Boolean(host.querySelector('.cm-content')));
    expect(button('AI 助手')).toBeDefined(); await act(async () => button('AI 助手').click()); await settle(() => Boolean(button('全选')) && !button('全选').disabled);
    expect(fixture.requests).toHaveLength(0); expect(host.querySelector('[aria-label="输出 Markdown 模板"]')).toBeNull(); expect(host.querySelectorAll('input[name="generation-purpose"]')).toHaveLength(4);
    await act(async () => button('全选').click()); await act(async () => button('预览发送内容').click()); await settle(() => Boolean(button('发送并生成')) && !button('发送并生成').disabled);
    const review = host.querySelector('[aria-label="发送内容确认"]')!;
    expect(review.querySelectorAll('img')).toHaveLength(0);
    expect(button('返回选择').parentElement).toBe(button('发送并生成').parentElement);
    expect(button('返回选择').closest('.generation-panel-footer')).not.toBeNull();
    expect(host.textContent).toContain('可能计费');
    const taskInput = host.querySelector<HTMLInputElement>('[aria-label="你想让 AI 做什么"]')!;
    expect(taskInput.disabled).toBe(false);
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(taskInput, '请重点解释箭头关系'); taskInput.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(button('发送并生成')).toBeUndefined(); expect(fixture.requests).toHaveLength(0);
    await act(async () => button('清空').click());
    await act(async () => host.querySelector<HTMLInputElement>('[aria-label="发送图片 image_1"]')!.click());
    await act(async () => button('预览发送内容').click()); await settle(() => Boolean(button('发送并生成')) && !button('发送并生成').disabled);
    expect(host.querySelector<HTMLTextAreaElement>('[aria-label="待发送 Markdown"]')!.readOnly).toBe(true);
    expect(host.querySelector<HTMLTextAreaElement>('[aria-label="待发送 Markdown"]')!.value).toBe('');
    await act(async () => button('返回选择').click());
    await act(async () => button('预览发送内容').click()); await settle(() => Boolean(button('发送并生成')) && !button('发送并生成').disabled);
    await act(async () => button('发送并生成').click()); await settle(() => Boolean(host.querySelector('.candidate-outline')));
    await act(async () => button('更多采用方式').click());
    expect(fixture.requests).toHaveLength(1); expect(fixture.requests[0]).toContain('image_url'); expect(fixture.requests[0]).not.toContain('我的问题');
    expect(fixture.requests[0]).toContain('请重点解释箭头关系');
    const editor = EditorView.findFromDOM(host.querySelector('.cm-content')!)!; expect(editor.state.doc.toString()).toContain('我的问题'); expect(editor.state.doc.toString()).not.toContain('图片要点');
    await act(async () => { button('追加到笔记').click(); button('追加到笔记').click(); }); await settle(() => editor.state.doc.toString().includes('图片要点'));
    expect(editor.state.doc.toString().match(/图片要点/g)).toHaveLength(1);
    expect(host.querySelector('[aria-label="AI 助手"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="建议标题"]')).toBeNull();
    expect(editor.state.doc.toString().match(/^# /gm)).toHaveLength(1);
    await act(async () => button('撤销编排').click());
    expect(editor.state.doc.toString()).not.toContain('图片要点');
    await act(async () => button('重做编排').click());
    expect(editor.state.doc.toString()).toContain('图片要点');
    expect(editor.state.doc.toString()).toContain('我的问题'); expect(editor.state.doc.toString()).toContain('图片要点');
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true })));
    await settle(() => host.querySelector('.document-meta')?.textContent?.includes('已保存') === true);
    expect(value(await api.notes.search({ query: '图片要点' })).items).toHaveLength(1);
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); await fixture.close(); }
});
