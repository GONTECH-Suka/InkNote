// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { compositionPage } from './support/composition-page';
import { respond, value } from './support/generation-fixture';

test('a successful insertion clears the chapter and descendant choices and allows selecting the next block', async () => {
  const p = await compositionPage('# AI 标题\n\n## 第一章\n\n第一段\n\n## 第二章\n\n下一段');
  try {
    await p.select('第一章'); await p.click('选择插入位置'); await p.click('插入位置 2'); await p.click('确认插入');
    await p.settle(() => p.editor.state.doc.toString().includes('第一段') && !p.button('更多采用方式').disabled);
    expect(p.host.querySelectorAll('.candidate-outline input:checked')).toHaveLength(0);
    expect(p.host.querySelector<HTMLInputElement>('[aria-label="选择内容：第一段"]')!.disabled).toBe(false);
    await p.select('下一段'); expect(p.button('选择插入位置').textContent).toContain('1 块');
    await p.click('采用标题'); await p.settle(() => !p.button('采用标题').disabled);
    expect(p.host.querySelector<HTMLInputElement>('[aria-label="选择内容：下一段"]')!.checked).toBe(true);
    await p.click('撤销编排'); await p.click('撤销编排');
    expect(p.editor.state.doc.toString()).not.toContain('第一段');
    expect(p.host.querySelector<HTMLInputElement>('[aria-label="选择内容：下一段"]')!.checked).toBe(true);
  } finally { await p.close(); }
});

test('a failed insertion keeps its selected blocks available for recovery', async () => {
  const p = await compositionPage('# AI 标题\n\n## 章节\n\n保留选择的段落');
  try {
    window.inknote.drafts = { ...window.inknote.drafts, save: async () => ({ ok: false, error: { code: 'STORAGE_UNAVAILABLE', messageKey: 'STORAGE_UNAVAILABLE', actions: [] } }) };
    await p.select('保留选择的段落'); await p.click('选择插入位置'); await p.click('插入位置 2'); await p.click('确认插入');
    await p.settle(() => Boolean(p.host.querySelector('[role="alert"]')) && !p.button('更多采用方式').disabled);
    expect(p.host.querySelector<HTMLInputElement>('[aria-label="选择内容：保留选择的段落"]')!.checked).toBe(true);
    expect(p.button('选择插入位置')).toBeDefined();
  } finally { await p.close(); }
});

test('selected blocks append at the end in candidate order, with duplicate protection and one-step undo', async () => {
  const p = await compositionPage('# AI 标题\n\n## 章节\n\n第一段\n\n中间不选的段落\n\n第三段');
  try {
    const original = p.editor.state.doc.toString();
    await p.select('第三段'); await p.select('第一段'); await p.click('更多采用方式');
    expect(p.button('追加所选到文末')).toBeDefined(); await p.click('追加所选到文末');
    const expected = '# 原始记录\n\n我的问题\n\n第一段\n\n第三段';
    await p.settle(() => p.editor.state.doc.toString() === expected && !p.button('更多采用方式').disabled);
    expect(p.editor.state.doc.toString()).not.toContain('中间不选');
    expect(p.host.querySelectorAll('.candidate-outline input:checked')).toHaveLength(0);
    await p.select('第三段'); await p.select('第一段');
    await p.click('更多采用方式'); await p.click('追加所选到文末');
    expect(p.host.querySelector('.repeat-warning')).not.toBeNull(); await p.click('取消重复插入'); expect(p.editor.state.doc.toString()).toBe(expected);
    await p.click('撤销编排'); expect(p.editor.state.doc.toString()).toBe(original);
    await p.click('重做编排'); expect(p.editor.state.doc.toString()).toBe(expected);
    await p.click('保存'); await p.settle(() => p.host.querySelector('.document-meta')?.textContent?.includes('已保存') === true);
    const note = value(await p.f.api.notes.search({ query: '第三段' })).items[0];
    const saved = value(await p.f.api.notes.read({ noteId: note.id }));
    expect(saved.bodyMarkdown.startsWith(expected)).toBe(true); expect(saved.bodyMarkdown).not.toContain('中间不选');
    expect(saved.images.map(image => image.assetId)).toContain(p.f.image.asset.assetId);
  } finally { await p.close(); }
});

test.each([
  ['截图只能证明帖子文本；无法验证网站访问量、用户反馈、前两次发帖回应或产品实际 UI/UX。', false],
  ['Q1 区域文字被遮挡，无法辨认。请检查图片。', true],
] as const)('candidate feedback omits generic disclaimers but retains concrete image issues: %s', async (warning, visible) => {
  const p = await compositionPage('# 回答\n\n这是实际问题的回答。', { handle(res) {
    respond(res, JSON.stringify({ title: '回答', sourceMarkdown: '# 回答\n\n这是实际问题的回答。', imageReports: [{ imageId: 'image_1', state: 'readable', warning }] }));
  } });
  try {
    const popupMessage = p.host.querySelector('.error-popup [role="alert"]')?.textContent;
    if (visible) expect(popupMessage).toBe('图片 1：Q1 区域文字被遮挡，无法辨认');
    else expect(popupMessage).not.toContain('截图只能证明');
    expect(p.host.textContent).not.toContain('选择与标题说明'); expect(p.host.textContent).not.toContain('本次结果信息');
    expect(p.host.textContent).toContain('这是实际问题的回答'); expect(p.host.querySelector('.error-popup[open] h2')?.textContent).toBe('请核对生成结果');
    expect(value(await p.f.api.generation.getCandidate({ jobId: p.job.jobId })).warnings).toContain(`image_1: ${warning}`);
  } finally { await p.close(); }
});

test('candidate quality warnings explain incomplete output and unreadable images without technical codes', async () => {
  const p = await compositionPage('# 回答\n\n保留可以采用的文字。', { handle(res) {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: JSON.stringify({ title: '回答', sourceMarkdown: '# 回答\n\n保留可以采用的文字。', imageReports: [{ imageId: 'image_1', state: 'unreadable', warning: '' }] }) } }] }));
  } });
  try {
    expect(p.host.textContent).not.toContain('MODEL_OUTPUT_INCOMPLETE');
    expect(p.host.textContent).not.toContain('unreadable');
    expect(p.host.querySelector('.error-popup [role="alert"]')?.textContent).toBe('图片 1：图片无法辨认，请更换清晰图片，回答可能未生成完');
    expect(p.host.textContent).toContain('保留可以采用的文字');
    expect(value(await p.f.api.generation.getCandidate({ jobId: p.job.jobId })).warnings).toContain('MODEL_OUTPUT_INCOMPLETE');
  } finally { await p.close(); }
});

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
    await p.settle(() => p.editor.state.doc.toString().includes('准备采用的段落') && !p.button('更多采用方式').disabled);
    expect(p.host.querySelectorAll('.candidate-outline input:checked')).toHaveLength(0);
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
