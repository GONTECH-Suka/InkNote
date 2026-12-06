import { expect, test } from 'vitest';
import { generationFixture, respond, value } from './support/generation-fixture';

test('reference-style images retain raw preview and match their sent image without importing an unselected definition', async () => {
  const f = await generationFixture();
  try {
    const image = '![图][private-reference]', prefix = '# 不发送的标题\n\n';
    const body = `${prefix}${image}\n\n[private-reference]: ../assets/${f.image.asset.assetId}.png`;
    value(await f.api.drafts.save({ draftId: f.file.id, leaseId: f.editor.leaseId, editSeq: 2, content: { bodyMarkdown: body, attachmentAssetIds: [] } }));
    const preview = value(await f.api.generation.prepare({ draftId: f.file.id, expectedDraftSeq: 2, configRevision: f.revision,
      selectedBlockIds: [`${prefix.length}:${prefix.length + image.length}`], assetIds: [f.image.asset.assetId], purpose: 'screenshot', taskText: '' }));
    expect(preview.markdown).toBe(image);
    const job = value(await f.api.generation.start({ previewId: preview.previewId })); await f.wait(job.jobId);
    expect(f.requests[0]).toContain('![图](image_1)'); expect(f.requests[0]).not.toContain('[private-reference]:');
    expect(f.requests[0]).not.toContain('不发送的标题'); expect(f.requests[0]).not.toContain(f.image.asset.assetId);
    expect(Buffer.byteLength(f.requests[0])).toBe(preview.requestBytes);
  } finally { await f.close(); }
});

test('sending a selected paragraph preserves its original text and excludes the rest of the note', async () => {
  const f = await generationFixture({ handle(_body, _req, res) { respond(res, JSON.stringify({ title: '局部解答', sourceMarkdown: '# 局部解答\n\n只回答这个问题。', imageReports: [] })); } });
  try {
    const paragraph = '只发送这一段 **原文**。';
    const body = `# 不发送的标题\n\n${paragraph}\n\n不发送的私密背景。`;
    value(await f.api.drafts.save({ draftId: f.file.id, leaseId: f.editor.leaseId, editSeq: 2, content: { bodyMarkdown: body, attachmentAssetIds: [] } }));
    const from = body.indexOf(paragraph);
    const preview = value(await f.api.generation.prepare({ draftId: f.file.id, expectedDraftSeq: 2, configRevision: f.revision,
      selectedBlockIds: [`${from}:${from + paragraph.length}`], assetIds: [], purpose: 'answer', taskText: '解释所选内容' }));
    expect(preview.markdown).toBe(paragraph);
    expect(preview.scope).toBe('partial');
    const job = value(await f.api.generation.start({ previewId: preview.previewId })); await f.wait(job.jobId);
    expect(f.requests[0]).toContain(paragraph);
    expect(f.requests[0]).not.toContain('不发送的标题'); expect(f.requests[0]).not.toContain('不发送的私密背景');
    expect(value(await f.api.generation.getCandidate({ jobId: job.jobId })).suggestedTitle).toBeUndefined();
    expect(await f.api.generation.markApplied({ jobId: job.jobId, blockIds: ['title'] })).toMatchObject({ ok: false, error: { code: 'INVALID_SELECTION' } });
    expect(value(await f.api.drafts.get({ draftId: f.file.id })).bodyMarkdown).toBe(body);
    await f.reopen(); expect(value(await f.api.generation.getCandidate({ jobId: job.jobId }))).toMatchObject({ scope: 'partial', draftId: f.file.id });
    expect(value(await f.api.generation.getCandidate({ jobId: job.jobId })).suggestedTitle).toBeUndefined();
  } finally { await f.close(); }
});

test('the text cap applies to selected source without silently truncating a long note', async () => {
  const f = await generationFixture();
  try {
    const large = 'x'.repeat(200001), short = '只选择末尾。', body = `${large}\n\n${short}`;
    value(await f.api.drafts.save({ draftId: f.file.id, leaseId: f.editor.leaseId, editSeq: 2, content: { bodyMarkdown: body, attachmentAssetIds: [] } }));
    const input = { draftId: f.file.id, expectedDraftSeq: 2, configRevision: f.revision, purpose: 'polish' as const, taskText: '' };
    expect(await f.api.generation.prepare({ ...input, selectedBlockIds: [`0:${large.length}`] })).toMatchObject({ ok: false, error: { code: 'REQUEST_TOO_LARGE' } });
    const preview = value(await f.api.generation.prepare({ ...input, selectedBlockIds: [`${large.length + 2}:${body.length}`] }));
    expect(preview.markdown).toBe(short); expect(f.requests).toEqual([]); expect(f.tokenReads).toBe(0);
    expect(value(await f.api.drafts.get({ draftId: f.file.id })).bodyMarkdown).toBe(body);
  } finally { await f.close(); }
});

test('a note with many short paragraphs can select all within the text budget', async () => {
  const f = await generationFixture();
  try {
    const count = 10001, body = Array.from({ length: count }, () => 'x').join('\n\n');
    value(await f.api.drafts.save({ draftId: f.file.id, leaseId: f.editor.leaseId, editSeq: 2, content: { bodyMarkdown: body, attachmentAssetIds: [] } }));
    const preview = value(await f.api.generation.prepare({ draftId: f.file.id, expectedDraftSeq: 2, configRevision: f.revision,
      selectedBlockIds: Array.from({ length: count }, (_, index) => `${index * 3}:${index * 3 + 1}`), purpose: 'polish', taskText: '' }));
    expect(preview.markdown).toBe(body); expect(preview.scope).toBe('full'); expect(f.requests).toHaveLength(0);
  } finally { await f.close(); }
});

test('list items, whole tables and code retain original syntax without importing unselected reference definitions', async () => {
  const f = await generationFixture();
  try {
    const selected = ['- second [link][secret]', '| a | b |\n| --- | --- |\n| 1 | 2 |', '```ts\nconst n = 1;\n```'];
    const body = `# Private title\n\n## Parent\n\n- first private\n${selected[0]}\n\n${selected[1]}\n\n${selected[2]}\n\n[secret]: https://private.example/secret`;
    value(await f.api.drafts.save({ draftId: f.file.id, leaseId: f.editor.leaseId, editSeq: 2, content: { bodyMarkdown: body, attachmentAssetIds: [] } }));
    const ids = selected.map(text => `${body.indexOf(text)}:${body.indexOf(text) + text.length}`);
    const preview = value(await f.api.generation.prepare({ draftId: f.file.id, expectedDraftSeq: 2, configRevision: f.revision, selectedBlockIds: ids.reverse(), purpose: 'polish', taskText: '' }));
    expect(preview.markdown).toBe(selected.join('\n\n')); expect(preview.scope).toBe('partial');
    const job = value(await f.api.generation.start({ previewId: preview.previewId })); await f.wait(job.jobId);
    expect(f.requests[0]).not.toContain('private.example'); expect(f.requests[0]).not.toContain('first private');
    expect(JSON.parse(f.requests[0]).messages[0].content).toContain('When polishing, rewrite only the selected content');
  } finally { await f.close(); }
});

test('no source is selected by default; full coverage requires all text and all images', async () => {
  const f = await generationFixture();
  try {
    const input = { draftId: f.file.id, expectedDraftSeq: 1, configRevision: f.revision, purpose: 'writing' as const, taskText: '写一段说明' };
    const none = value(await f.api.generation.prepare(input));
    expect(none.markdown).toBe(''); expect(none.images).toEqual([]); expect(none.scope).toBe('partial');
    const body = '# 原始记录\n\n我的问题', selectedBlockIds = ['0:6', '8:12'];
    const text = value(await f.api.generation.prepare({ ...input, selectedBlockIds }));
    expect(text.markdown).toBe(body); expect(text.scope).toBe('partial');
    const full = value(await f.api.generation.prepare({ ...input, selectedBlockIds, assetIds: [f.image.asset.assetId] }));
    expect(full.scope).toBe('full'); expect(full.images).toHaveLength(1);
    const job = value(await f.api.generation.start({ previewId: full.previewId })); await f.wait(job.jobId);
    expect(value(await f.api.generation.getCandidate({ jobId: job.jobId })).suggestedTitle).toBe('生成笔记');
    await f.reopen(); expect(value(await f.api.generation.getCandidate({ jobId: job.jobId })).scope).toBe('full');
  } finally { await f.close(); }
});

test('invalid ranges and stale source snapshots are rejected rather than expanded to the full note', async () => {
  const f = await generationFixture();
  try {
    const input = { draftId: f.file.id, expectedDraftSeq: 1, configRevision: f.revision, purpose: 'writing' as const, taskText: '写说明' };
    expect(await f.api.generation.prepare({ ...input, selectedBlockIds: ['0:1'] })).toMatchObject({ ok: false, error: { code: 'INVALID_SELECTION' } });
    expect(await f.api.generation.prepare({ ...input, expectedDraftSeq: 0 })).toMatchObject({ ok: false, error: { code: 'STALE_DRAFT' } });
    expect(f.requests).toEqual([]);
  } finally { await f.close(); }
});

test('selecting only a second image preserves literal preview, stable image numbering and exact request bytes', async () => {
  const f = await generationFixture({ handle(_body, _req, res) { respond(res, JSON.stringify({ title: '图二', sourceMarkdown: '# 图二\n\n图二说明。', imageReports: [{ imageId: 'image_2', state: 'readable', warning: '' }] })); } });
  try {
    const second = value(await f.library.importCaptured({ importId: crypto.randomUUID(), bytes: Buffer.from(value(await f.library.readAsset({ assetId: f.image.asset.assetId })).bytes) }));
    const a = `![private](../assets/${f.image.asset.assetId}.png)`, b = `![second](../assets/${second.asset.assetId}.png)`, body = `${a}\n\n${b}`;
    value(await f.api.drafts.save({ draftId: f.file.id, leaseId: f.editor.leaseId, editSeq: 2, content: { bodyMarkdown: body, attachmentAssetIds: [] } }));
    const preview = value(await f.api.generation.prepare({ draftId: f.file.id, expectedDraftSeq: 2, configRevision: f.revision, selectedBlockIds: [`${a.length + 2}:${body.length}`], assetIds: [second.asset.assetId], purpose: 'screenshot', taskText: '' }));
    expect(preview.markdown).toBe(b); expect(preview.images.map(image => image.imageId)).toEqual(['image_2']);
    const job = value(await f.api.generation.start({ previewId: preview.previewId })); await f.wait(job.jobId);
    expect(f.requests[0]).toContain('![second](image_2)'); expect(f.requests[0]).not.toContain(f.image.asset.assetId);
    expect(Buffer.byteLength(f.requests[0])).toBe(preview.requestBytes);
    expect(value(await f.api.generation.getCandidate({ jobId: job.jobId })).bodyMarkdown).toContain(second.asset.assetId);
  } finally { await f.close(); }
});
