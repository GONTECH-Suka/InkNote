// @vitest-environment jsdom
import { act } from 'react';
import { redo } from '@codemirror/commands';
import { expect, test } from 'vitest';
import { compositionPage } from './support/composition-page';
import { value } from './support/generation-fixture';

test.each(['staging', 'commit'])('a delayed %s response preserves newer redo edits and attachments through the next file save', async phase => {
  const page = await compositionPage('# AI 标题\n\n替换后的唯一正文', { extraAttachment: true });
  let release = () => {};
  const save = window.inknote.drafts.save;
  const commit = window.inknote.notes.save;
  try {
    await page.click('替换整篇笔记'); await page.click('确认替换');
    await page.settle(() => !page.button('替换整篇笔记').disabled);
    await page.click('保存'); await page.settle(() => page.host.querySelector('.document-meta')?.textContent?.includes('已保存') === true);
    await page.click('撤销编排'); expect(page.button('插入图片 2')).toBeDefined();
    let staged = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    if (phase === 'staging') window.inknote.drafts.save = async input => { const response = await save(input); staged = true; await gate; return response; };
    else window.inknote.notes.save = async input => { const response = await commit(input); staged = true; await gate; return response; };
    await page.click('保存'); await page.settle(() => staged);
    expect(page.editor.state.readOnly).toBe(false);
    await act(async () => { expect(redo(page.editor)).toBe(true); });
    expect(page.button('插入图片 2')).toBeUndefined();
    await act(async () => release());
    await page.settle(() => !page.button('保存').disabled);
    expect(page.editor.state.doc.toString()).toContain('替换后的唯一正文');
    expect(page.button('插入图片 1')).toBeUndefined();
    window.inknote.drafts.save = save;
    window.inknote.notes.save = commit;
    await page.click('保存'); await page.settle(() => page.host.querySelector('.document-meta')?.textContent?.includes('已保存') === true);
    const draft = value(await page.f.api.drafts.get({ draftId: page.f.file.id }));
    const note = value(await page.f.api.notes.read({ noteId: draft.targetNoteId! }));
    expect(note.bodyMarkdown).toContain('替换后的唯一正文');
    expect(note.images.map(image => image.assetId)).not.toContain(page.extraAssetId);
  } finally { release(); window.inknote.drafts.save = save; window.inknote.notes.save = commit; await page.close(); }
});
