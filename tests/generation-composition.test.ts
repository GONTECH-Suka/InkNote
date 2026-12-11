import { expect, test } from 'vitest';
import { generationFixture, value } from './support/generation-fixture';
import { respond } from './support/generation-fixture';

test('generated notes put the supplied pictures after the title and before annotation explanations', async () => {
  const f = await generationFixture({ handle(_body, _req, res) { respond(res, JSON.stringify({ title: '标注解读', sourceMarkdown: '# 标注解读\n\n## 标注重点\n\nimage_1 的箭头连接输入与输出。\n\n## 来源摘要\n\n处理流程。', suggestedQuestions: [], imageReports: [{ imageId: 'image_1', state: 'readable', warning: '' }] })); } });
  try {
    const preview = value(await f.prepare()), job = value(await f.api.generation.start({ previewId: preview.previewId })); await f.wait(job.jobId);
    const candidate = value(await f.api.generation.getCandidate({ jobId: job.jobId }));
    expect(candidate.bodyMarkdown).toBe(`# 标注解读\n\n## 相关图片\n\n![image_1](../assets/screenshots/${f.image.asset.assetId}.png)\n\n## 标注重点\n\nimage_1 的箭头连接输入与输出。\n\n## 来源摘要\n\n处理流程。`);
    expect(preview.rules).toContain('Place images before annotation interpretation');
    expect(preview.template).toContain('The app inserts the images after the title');
    expect(f.requests[0]).toContain('Place images before annotation interpretation');
    expect(value(await f.api.drafts.get({ draftId: f.file.id })).bodyMarkdown).toBe('# 原始记录\n\n我的问题');
  } finally { await f.close(); }
});

test('saving, closing and reopening a note retains its candidate and does not request the model again', async () => {
  const f = await generationFixture();
  try {
    const preview = value(await f.prepare()), job = value(await f.api.generation.start({ previewId: preview.previewId }));
    await f.wait(job.jobId);
    expect(value(await f.api.generation.getCandidate({ jobId: job.jobId })).suggestedTitle).toBe('生成笔记');
    const saved = value(await f.api.notes.save({ draftId: f.file.id, expectedEditSeq: 1 }));
    expect(value(await f.api.generation.getCandidate({ jobId: job.jobId })).bodyMarkdown).toContain('图片要点');
    value(await f.api.drafts.close({ draftId: f.file.id, leaseId: f.editor.leaseId, action: 'retain' }));
    await f.reopen(false);
    const opened = value(await f.api.drafts.open({ intent: 'edit', noteId: saved.noteId! }));
    value(await f.api.drafts.acquireEditor({ draftId: opened.id }));
    expect(value(await f.api.generation.latest({ draftId: opened.id }))?.jobId).toBe(job.jobId);
    expect(value(await f.api.generation.getCandidate({ jobId: job.jobId })).bodyMarkdown).toContain('图片要点');
    expect(f.requests).toHaveLength(1);
  } finally { await f.close(); }
});

test('a truncated invalid model response cannot replace the previous usable candidate', async () => {
  let count = 0; const f = await generationFixture({ handle(_body, _req, res) {
    if (++count === 1) respond(res); else { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: 'not JSON' } }] })); }
  } });
  try {
    const p = value(await f.prepare()), first = value(await f.api.generation.start({ previewId: p.previewId })); await f.wait(first.jobId);
    const next = value(await f.prepare()), second = value(await f.api.generation.start({ previewId: next.previewId })); await f.wait(second.jobId);
    expect(value(await f.api.generation.getCandidate({ jobId: second.jobId })).quality).toBe('invalid');
    expect(value(await f.api.generation.latest({ draftId: f.file.id }))?.jobId).toBe(first.jobId);
  } finally { await f.close(); }
});

test('candidate pictures remain available after material removal and only their owning editor can mark adoption', async () => {
  const f = await generationFixture();
  try {
    const p = value(await f.prepare()), j = value(await f.api.generation.start({ previewId: p.previewId })); await f.wait(j.jobId);
    value(await f.api.drafts.save({ draftId: f.file.id, leaseId: f.editor.leaseId, editSeq: 2, content: { bodyMarkdown: '# 无图正文', attachmentAssetIds: [] } }));
    expect(await f.library.connect('other').generation.markApplied({ jobId: j.jobId, blockIds: ['title'] })).toMatchObject({ ok: false });
    expect(await f.api.generation.markApplied({ jobId: j.jobId, blockIds: ['not-a-block'] })).toMatchObject({ ok: false });
    const page = value(await f.api.basket.list({ usage: 'all' }));
    const result = value(await f.api.materials.remove({ materialIds: [f.image.materialId], expectedBasketRevision: page.basketRevision }));
    expect(result.retainedCount).toBe(1);
    expect(value(await f.library.readAsset({ assetId: f.image.asset.assetId })).bytes.byteLength).toBeGreaterThan(0);
    await f.reopen(); expect(value(await f.api.generation.getCandidate({ jobId: j.jobId })).bodyMarkdown).toContain(f.image.asset.assetId);
  } finally { await f.close(); }
});

test('a frozen preview can start after ordinary saving without silently changing the approved input', async () => {
  const f = await generationFixture();
  try {
    const p = value(await f.prepare()); value(await f.api.notes.save({ draftId: f.file.id, expectedEditSeq: 1 }));
    const j = value(await f.api.generation.start({ previewId: p.previewId })); await f.wait(j.jobId);
    expect(f.requests).toHaveLength(1); expect(f.requests[0]).toContain('我的问题');
  } finally { await f.close(); }
});

test('failed replacement preserves the last successful candidate and successful replacement releases it', async () => {
  let count = 0;
  const f = await generationFixture({ handle(_body, _req, res) { count++; if (count === 2) { res.statusCode = 500; res.end('failed'); } else respond(res); } });
  try {
    const run = async () => { const p = value(await f.prepare()), j = value(await f.api.generation.start({ previewId: p.previewId })); await f.wait(j.jobId); return j; };
    const first = await run(); await run();
    expect(value(await f.api.generation.latest({ draftId: f.file.id }))?.jobId).toBe(first.jobId);
    const third = await run();
    expect(value(await f.api.generation.latest({ draftId: f.file.id }))?.jobId).toBe(third.jobId);
    expect(await f.api.generation.getCandidate({ jobId: first.jobId })).toMatchObject({ ok: false });
  } finally { await f.close(); }
});

test('a candidate supports repeated adoption and persists applied block marks across restart', async () => {
  const f = await generationFixture();
  try {
    const p = value(await f.prepare()), j = value(await f.api.generation.start({ previewId: p.previewId })); await f.wait(j.jobId);
    value(await f.api.generation.resolveCandidate({ jobId: j.jobId, action: 'accept' }));
    expect(value(await f.api.generation.getCandidate({ jobId: j.jobId })).bodyMarkdown).toContain('图片要点');
    value(await f.api.generation.markApplied({ jobId: j.jobId, blockIds: ['title'] }));
    await f.reopen();
    expect(value(await f.api.generation.getCandidate({ jobId: j.jobId })).appliedBlockIds).toEqual(['title']);
  } finally { await f.close(); }
});
