// @vitest-environment jsdom
import { act } from 'react';
import { expect, test } from 'vitest';
import { workbenchPage } from './support/workbench-page';
import { installBrowserCanvas } from './support/browser-canvas';
import { value } from './support/generation-fixture';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import type { ApprovedModelRequest } from '../src/service/model/transport';

async function fixture(sections?: { label: string; markdown: string }[]) {
  const requests: ApprovedModelRequest[] = [];
  const config = { revision: crypto.randomUUID(), baseURL: 'http://127.0.0.1/v1', model: 'test' };
  const p = await workbenchPage({ images: true, model: {
    runtime: {
      async getConfiguration() { return { ...config, tokenConfigured: true, encryptionAvailable: true,
        textTest: { state: 'untested' }, visionTest: { state: 'untested' } }; },
      async getRequestConfig() { return { ...config, token: 'test' }; },
      async recordTestResult() {},
    },
    transport: {
      async generate(_config, request) {
        requests.push(request);
        const labels = [...request.markdown.matchAll(/^## (素材 \d+)（.*）$/gm)].map(match => match[1]);
        return { finishReason: 'stop', text: JSON.stringify({ title: '整理结果', sourceMarkdown: '',
          materialSections: sections ?? labels.reverse().map(label => ({ label, markdown: `## 结论\n\n这是采用的内容。${label}的专属回答。` })),
          imageReports: request.images.map(image => ({ imageId: image.imageId, state: 'readable', warning: '' })) }) };
      },
      async test() { throw Error('unused'); },
    },
  } });
  return { p, requests };
}

test('AI organization sends the edited SVG as a PNG and saves a link to the original SVG', async () => {
  const restore = installBrowserCanvas(), { p, requests } = await fixture();
  try {
    const directory = join(p.folder, 'assets', 'svg');
    const path = join(directory, 'Flow diagram.svg');
    await mkdir(directory, { recursive: true });
    await writeFile(path, '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="8"><rect width="16" height="8"/></svg>');
    value(await p.library.reconcileNotes());
    const material = value(await p.api.materials.search({ query: 'Flow diagram' })).items[0];
    const baseline = value(await p.api.images.getSvgSource({ materialId: material.id }));
    const edited = baseline.source.replace('width="16"', 'width="24"');
    value(await p.api.images.saveSvg({ materialId: material.id, source: edited, expectedRevision: baseline.revision }));

    await p.click('打开素材篮'); await p.click('Flow diagram'); await p.click('AI整理');
    await p.wait(() => Boolean(p.button('发送并生成')) && !p.button('发送并生成').disabled);
    expect(requests).toHaveLength(0);
    await p.click('发送并生成');
    await p.wait(() => Boolean(p.button('写入新笔记')));
    expect(requests[0].markdown).not.toContain('<svg');
    expect(requests[0].images).toHaveLength(1);
    const sent = requests[0].images[0];
    expect(sent.dataURL).toMatch(/^data:image\/png;base64,/);
    expect(await sharp(Buffer.from(sent.dataURL.split(',')[1], 'base64')).metadata()).toMatchObject({ format: 'png', width: 24, height: 8 });

    await p.click('写入新笔记');
    await p.wait(() => Boolean(p.host.querySelector('.cm-content')?.textContent?.includes('这是采用的内容。')));
    await p.click('保存');
    await p.wait(() => !p.host.querySelector('.unsaved-dot'));
    const { items: [note] } = value(await p.api.notes.search({ query: '整理结果' }));
    const saved = value(await p.api.notes.read({ noteId: note.id }));
    expect(saved.bodyMarkdown).toContain('../assets/svg/Flow%20diagram.svg');
    expect(saved.images[0]).toMatchObject({ assetId: material.originalAssetId, mime: 'image/svg+xml' });
    expect(await readFile(path, 'utf8')).toBe(edited);
  } finally { await p.close(); restore(); }
});

test('resuming material organization waits for unsaved SVG edits', async () => {
  const restore = installBrowserCanvas(), { p } = await fixture();
  const source = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="12"></svg>';
  const edited = source.replace('width="24"', 'width="40"');
  try {
    await p.library.importCaptured({ importId: crypto.randomUUID(), bytes: Buffer.from(source), importKind: 'file', fileName: 'diagram.svg' });
    await p.click('打开素材篮');
    await p.click('图片素材 1'); await p.click('AI整理');
    await p.click('返回选择'); await p.click('稍后继续');
    await p.click('diagram');
    const svg = () => p.host.querySelector<HTMLTextAreaElement>('.svg-source textarea')!;
    await p.wait(() => svg()?.value === source);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(svg(), edited);
      svg().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await p.click('继续素材整理');
    expect(p.host.querySelector('[role="alertdialog"]')?.textContent).toContain('请先保存或放弃 SVG 修改');
    expect(svg().value).toBe(edited);
    await p.click('知道了'); await p.click('保存 SVG');
    await p.wait(() => p.button('保存 SVG').disabled);
    await p.click('继续素材整理');
    await p.click('预览发送内容'); await p.click('发送并生成'); await p.click('写入新笔记');
    await p.wait(() => Boolean(p.host.querySelector('.cm-content')?.textContent?.includes('这是采用的内容。')));
  } finally { await p.close(); restore(); }
});

test('deleting a named material preserves the file in use by an unsaved note', async () => {
  const p = await workbenchPage();
  const source = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="12"></svg>';
  const path = join(p.folder, 'assets', 'svg', 'diagram.svg');
  try {
    await mkdir(join(p.folder, 'assets', 'svg'), { recursive: true });
    await writeFile(path, source);
    value(await p.library.reconcileNotes());
    await p.open('First');
    const editor = p.editor();
    const link = '![New](../assets/svg/diagram.svg)';
    await act(async () => editor.dispatch({ changes: { from: editor.state.doc.length, insert: `\n\n${link}` } }));
    await p.click('打开素材篮');
    await p.wait(() => Boolean(p.button('diagram')));
    await p.click('删除素材'); await p.click('确认删除');
    await p.wait(() => !p.button('diagram'));
    expect(await readFile(path, 'utf8')).toBe(source);
    const notes = value(await p.api.notes.search({ query: 'First' }));
    expect(value(await p.api.notes.read({ noteId: notes.items[0].id })).bodyMarkdown).toBe('# First');
    expect(p.editor().state.doc.toString()).toContain(link);
  } finally { await p.close(); }
});

test('selected materials open the send confirmation without a note and the result can be added to an existing note', async () => {
  const restore = installBrowserCanvas(), { p, requests } = await fixture();
  try {
    const first = value(await p.api.notes.search({ query: 'First' })).items[0];
    const assumedBefore = value(await p.api.notes.read({ noteId: first.id })).bodyMarkdown;
    const { items } = value(await p.api.materials.search({}));
    for (const [index, item] of items.entries()) {
      value(await p.api.materials.updateAnnotations({ materialId: item.id, expectedEditSeq: 0, source: {}, annotations: { schemaVersion: 1,
        crops: [], items: [{ id: crypto.randomUUID(), kind: 'question', text: `第 ${index + 1} 张图的问题` }] } }));
    }
    await p.click('打开素材篮'); await p.click('批量选择');
    for (const index of [1, 2]) await act(async () => p.host.querySelector<HTMLInputElement>(`[aria-label="选择素材 ${index}"]`)!.click());
    expect(p.button('AI整理')).toBeDefined();
    await p.click('AI整理');
    await p.wait(() => Boolean(p.button('发送并生成')) && !p.button('发送并生成').disabled);
    const source = p.host.querySelector<HTMLTextAreaElement>('[aria-label="待发送 Markdown"]')!.value;
    expect(source).toMatch(/素材 1[\s\S]*第 1 张图的问题[\s\S]*素材 2[\s\S]*第 2 张图的问题/);
    expect(p.host.querySelectorAll('[aria-label="发送内容确认"] img')).toHaveLength(0);
    expect(p.button('返回选择').parentElement).toBe(p.button('发送并生成').parentElement);
    expect(p.button('返回选择').closest('.generation-panel-footer')).not.toBeNull();
    expect([...p.host.querySelectorAll('.material-source-card')].map(x => x.textContent)).toEqual([
      expect.stringContaining('第 1 张图的问题'), expect.stringContaining('第 2 张图的问题'),
    ]);
    expect(requests).toHaveLength(0);
    expect(p.host.querySelector('[role="tab"]')).toBeNull();
    await p.click('发送并生成');
    await p.wait(() => Boolean(p.button('加入已有笔记')));
    const result = p.host.querySelector('.candidate-document')!;
    await p.wait(() => result.querySelectorAll('img').length === 2);
    const resultImages = [...result.querySelectorAll('img')];
    expect(resultImages.map(image => image.alt)).toEqual(['素材 1', '素材 2']);
    expect(result).toHaveProperty('textContent', expect.stringMatching(/第 1 张图的问题[\s\S]*素材 1的专属回答[\s\S]*第 2 张图的问题[\s\S]*素材 2的专属回答/));
    expect(requests[0].images).toHaveLength(2);
    expect(requests[0].markdown).toMatch(/image_1[\s\S]*第 1 张图的问题[\s\S]*image_2[\s\S]*第 2 张图的问题/);
    expect(value(await p.api.notes.read({ noteId: first.id })).bodyMarkdown).toBe(assumedBefore);
    await p.click('加入已有笔记'); await p.click('加入：First'); await p.click('确认加入');
    await p.wait(() => Boolean(p.host.querySelector('.cm-content')?.textContent?.includes('这是采用的内容。')));
    expect(p.editor().state.doc.toString()).toContain(assumedBefore);
    await p.click('撤销编排');
    expect(p.editor().state.doc.toString()).toBe(assumedBefore);
    await p.click('重做编排');
    expect(p.editor().state.doc.toString()).toContain('这是采用的内容。');
    expect(value(await p.api.notes.read({ noteId: first.id })).bodyMarkdown).toBe(assumedBefore);
    await p.click('保存');
    await p.wait(() => !p.host.querySelector('.unsaved-dot'));
    expect(value(await p.api.notes.read({ noteId: first.id })).bodyMarkdown).toMatch(/## 素材 1\n\n!\[素材 1\][\s\S]*第 1 张图的问题[\s\S]*素材 1的专属回答[\s\S]*## 素材 2\n\n!\[素材 2\][\s\S]*第 2 张图的问题[\s\S]*素材 2的专属回答/);
    expect(value(await p.api.notes.search({ query: '' })).items).toHaveLength(2);
  } finally { await p.close(); restore(); }
});

test('responses with duplicate or unapproved labels never get attached to the wrong material', async () => {
  const restore = installBrowserCanvas(), { p } = await fixture([
    { label: '素材 1', markdown: '可以关联的回答。' },
    { label: '素材 2', markdown: '重复的回答甲。' },
    { label: '素材 2', markdown: '重复的回答乙。' },
    { label: '素材 3', markdown: '未发送素材的回答。' },
  ]);
  try {
    await p.click('打开素材篮'); await p.click('批量选择');
    for (const index of [1, 2]) await act(async () => p.host.querySelector<HTMLInputElement>(`[aria-label="选择素材 ${index}"]`)!.click());
    await p.click('AI整理'); await p.click('发送并生成');
    await p.wait(() => Boolean(p.button('写入新笔记')));
    const source = value(await p.api.drafts.list({ filter: 'resumable' })).items[0];
    const job = value(await p.api.generation.latest({ draftId: source.id }))!;
    const result = value(await p.api.generation.getCandidate({ jobId: job.jobId }));
    expect(result.quality).toBe('partial');
    expect(result.bodyMarkdown).toMatch(/## 素材 1[\s\S]*可以关联的回答。[\s\S]*## 素材 2/);
    expect(result.bodyMarkdown).not.toMatch(/重复的回答|未发送素材的回答/);
    expect(p.host.textContent).toContain('部分解答未能对应到素材');
  } finally { await p.close(); restore(); }
});

test('discarding a review preserves the material basket and deselected source groups are left out of the new note request', async () => {
  const restore = installBrowserCanvas(), { p, requests } = await fixture();
  try {
    await p.click('打开素材篮'); await p.click('批量选择');
    for (const index of [1, 2]) await act(async () => p.host.querySelector<HTMLInputElement>(`[aria-label="选择素材 ${index}"]`)!.click());
    await p.click('AI整理');
    await p.click('关闭素材整理');
    await p.click('放弃整理');
    expect(requests).toHaveLength(0);
    expect(value(await p.api.drafts.list({ filter: 'resumable' })).items).toEqual([]);
    expect(value(await p.api.materials.search({})).items).toHaveLength(2);
    await p.click('AI整理');
    await p.click('返回选择');
    const excluded = p.host.querySelector<HTMLInputElement>('[aria-label="选择发送内容：素材 2"]')!;
    await act(async () => excluded.click());
    await p.click('预览发送内容');
    await p.click('发送并生成');
    await p.wait(() => Boolean(p.button('写入新笔记')));
    expect(requests[0].images).toHaveLength(1);
    expect(requests[0].markdown).not.toContain('素材 2');
    await p.click('写入新笔记');
    await p.wait(() => Boolean(p.host.querySelector('.cm-content')?.textContent?.includes('这是采用的内容。')));
    expect(value(await p.api.notes.search({ query: '' })).items).toHaveLength(2);
    await p.click('保存');
    await p.wait(() => !p.host.querySelector('.unsaved-dot'));
    const saved = value(await p.api.notes.search({ query: '整理结果' })).items;
    expect(saved).toHaveLength(1);
    expect(value(await p.api.notes.read({ noteId: saved[0].id })).images).toHaveLength(1);
  } finally { await p.close(); restore(); }
});

test('cancelling the discard confirmation keeps the generated candidate durable', async () => {
  const restore = installBrowserCanvas(), { p } = await fixture();
  try {
    await p.click('打开素材篮'); await p.click('图片素材 1'); await p.click('AI整理');
    await p.click('发送并生成');
    await p.wait(() => Boolean(p.button('写入新笔记')));
    const source = value(await p.api.drafts.list({ filter: 'resumable' })).items[0];
    const job = value(await p.api.generation.latest({ draftId: source.id }))!;
    await p.click('候选操作'); await p.click('放弃候选'); await p.click('继续整理');
    expect(value(await p.api.generation.getCandidate({ jobId: job.jobId })).bodyMarkdown).toContain('这是采用的内容。');
  } finally { await p.close(); restore(); }
});

test('only the approved questions are mapped to their images, and the exact request and original notes survive retry', async () => {
  const restore = installBrowserCanvas(), { p, requests } = await fixture();
  try {
    const questions = ['这条线为什么波动？', '如何解释下降过程？'];
    for (const [index, item] of value(await p.api.materials.search({})).items.entries()) {
      value(await p.api.materials.updateAnnotations({ materialId: item.id, expectedEditSeq: 0, source: {}, annotations: {
        schemaVersion: 1, crops: [], items: [{ id: crypto.randomUUID(), kind: 'question', text: questions[index] }],
      } }));
    }
    const check = (label: string) => act(async () => p.host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!.click());
    await p.click('打开素材篮'); await p.click('批量选择'); await check('选择素材 1'); await check('选择素材 2');
    await p.click('AI整理'); await p.click('返回选择'); await p.click('清空');
    await check('发送图片 image_1'); await check('发送图片 image_2');
    await act(async () => p.host.querySelectorAll<HTMLInputElement>('[aria-label="选择发送内容：用户问题"]')[1].click());
    await p.click('稍后继续'); await p.click('继续素材整理');
    await p.click('预览发送内容');
    await p.wait(() => Boolean(p.button('发送并生成')));
    const confirmed = p.host.querySelector<HTMLTextAreaElement>('[aria-label="待发送 Markdown"]')!.value;
    expect(confirmed).toContain('素材 2（image_2）');
    expect(confirmed).toContain(questions[1]);
    expect(confirmed).not.toContain(questions[0]);
    await p.click('发送并生成'); await p.click('再次生成');
    await p.wait(() => Boolean(p.button('发送并生成')));
    expect(requests).toHaveLength(1);
    expect(requests[0].markdown).toBe(confirmed);
    expect(p.host.querySelector<HTMLTextAreaElement>('[aria-label="待发送 Markdown"]')!.value).toBe(confirmed);
    await p.click('发送并生成'); await p.click('写入新笔记');
    await p.wait(() => Boolean(p.host.querySelector('.cm-content')?.textContent?.includes(questions[1])));
    const text = p.editor().state.doc.toString();
    expect(text).toContain(questions[1]);
    expect(text).not.toContain(questions[0]);
  } finally { await p.close(); restore(); }
});

test('an editor acquisition failure can be recovered from the basket without restarting', async () => {
  const restore = installBrowserCanvas(), { p } = await fixture();
  const acquire = p.api.drafts.acquireEditor;
  try {
    let first = true;
    p.api.drafts.acquireEditor = async input => {
      if (first) { first = false; return { ok: false, error: { code: 'COMMAND_RESULT_UNKNOWN', messageKey: 'COMMAND_RESULT_UNKNOWN', actions: [] } }; }
      return acquire(input);
    };
    await p.click('打开素材篮'); await p.click('图片素材 1'); await p.click('AI整理');
    await p.wait(() => !p.button('AI整理').disabled);
    expect(p.host.querySelector('.material-organization-dialog')).toBeNull();
    await p.click('AI整理'); await p.wait(() => Boolean(p.button('发送并生成')));
    expect(value(await p.api.drafts.list({ filter: 'resumable' })).items).toHaveLength(1);
  } finally { p.api.drafts.acquireEditor = acquire; await p.close(); restore(); }
});

test('on a lost adoption response the receipt restores the destination before old edits can be saved', async () => {
  const restore = installBrowserCanvas(), { p } = await fixture();
  const adopt = p.api.drafts.adoptMaterialOrganization;
  try {
    const note = value(await p.api.notes.search({ query: 'First' })).items[0];
    await p.open('First');
    await act(async () => {
      const editor = p.editor();
      editor.dispatch({ changes: { from: editor.state.doc.length, insert: '\n\n未保存的观察。' } });
    });
    await p.click('打开素材篮'); await p.click('图片素材 1'); await p.click('AI整理');
    await p.click('发送并生成'); await p.click('加入已有笔记');
    p.api.drafts.adoptMaterialOrganization = async input => {
      value(await adopt(input));
      return { ok: false, error: { code: 'COMMAND_RESULT_UNKNOWN', messageKey: 'COMMAND_RESULT_UNKNOWN', actions: [] } };
    };
    await p.click('当前笔记：First'); await p.click('确认加入');
    await p.wait(() => !p.host.querySelector('.material-organization-dialog') && p.editor().state.doc.toString().includes('这是采用的内容。'));
    await p.click('保存'); await p.wait(() => !p.host.querySelector('.unsaved-dot'));
    const text = value(await p.api.notes.read({ noteId: note.id })).bodyMarkdown;
    expect(text).toContain('未保存的观察。');
    expect(text.match(/这是采用的内容。/g)).toHaveLength(1);
  } finally { p.api.drafts.adoptMaterialOrganization = adopt; await p.close(); restore(); }
});

test('a completed candidate survives pausing to handle an externally changed destination without a heading', async () => {
  const restore = installBrowserCanvas(), { p } = await fixture();
  try {
    const note = value(await p.api.notes.search({ query: 'First' })).items[0];
    await p.open('First');
    const file = value(await p.library.locateNoteFile({ noteId: note.id }));
    await p.click('打开素材篮'); await p.click('图片素材 1'); await p.click('AI整理');
    await p.click('发送并生成'); await p.click('加入已有笔记'); await p.click('当前笔记：First');
    await writeFile(file.path, '外部更新后的普通正文。');
    await p.click('确认加入');
    await p.wait(() => Boolean(p.host.querySelector('.confirm-dialog .error-popup[open]')));
    await p.click('知道了');
    await p.click('取消'); await p.click('关闭笔记选择'); await p.click('稍后继续');
    await p.click('笔记');
    await p.wait(() => p.editor().state.doc.toString() === '外部更新后的普通正文。');
    await p.click('继续素材整理'); await p.click('加入已有笔记'); await p.click('当前笔记：未命名笔记'); await p.click('确认加入');
    await p.wait(() => !p.host.querySelector('.material-organization-dialog') && p.editor().state.doc.toString().includes('这是采用的内容。'));
    await p.click('保存'); await p.wait(() => !p.host.querySelector('.unsaved-dot'));
    const after = value(await p.api.notes.read({ noteId: note.id }));
    expect(after.title).toBe('未命名笔记');
    expect(after.bodyMarkdown).toContain('外部更新后的普通正文。');
  } finally { await p.close(); restore(); }
});
