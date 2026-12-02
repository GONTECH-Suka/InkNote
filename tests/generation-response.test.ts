import { expect, test } from 'vitest';
import { generationFixture, respond, value } from './support/generation-fixture';
import { generationPrepareSchema } from '../src/shared/generation';

test('requested analysis is ordinary note content without a separate analysis option or response field', async () => {
  const f = await generationFixture({ handle(_body, _req, res) { respond(res, JSON.stringify({ title: '适用条件', sourceMarkdown: '# 适用条件\n\n## 分析\n\n按本次要求补充的适用条件。', imageReports: [{ imageId: 'image_1', state: 'readable', warning: '' }] })); } });
  try {
    const input = { draftId: f.file.id, expectedDraftSeq: 1, configRevision: f.revision, selectedBlockIds: ['0:6', '8:12'], assetIds: [f.image.asset.assetId], taskText: '分析适用条件' };
    expect(generationPrepareSchema.safeParse({ ...input, analysisEnabled: true }).success).toBe(false);
    const preview = value(await f.api.generation.prepare(input));
    expect(preview).not.toHaveProperty('analysisEnabled');
    const job = value(await f.api.generation.start({ previewId: preview.previewId })); await f.wait(job.jobId);
    const output = value(await f.api.generation.getCandidate({ jobId: job.jobId }));
    expect(output.quality).toBe('valid'); expect(output.bodyMarkdown).toContain('按本次要求补充的适用条件'); expect(output.bodyMarkdown).not.toContain('延伸分析（AI）');
    expect(f.requests[0]).toContain('分析适用条件'); expect(f.requests[0]).not.toContain('analysisMarkdown'); expect(f.requests[0]).not.toContain('允许延伸分析');
  } finally { await f.close(); }
});
test.each([undefined, ['还可以继续研究什么？']])('notes omit follow-up suggestions and accept a response without that field (%j)', async questions => {
  const fixture = await generationFixture({ handle(_body, _req, res) { respond(res, JSON.stringify({ title: '结果', sourceMarkdown: '# 结果\n\n实际笔记内容。', ...(questions ? { suggestedQuestions: questions } : {}), imageReports: [{ imageId: 'image_1', state: 'readable', warning: '' }] })); } });
  try {
    const preview = value(await fixture.prepare()), job = value(await fixture.api.generation.start({ previewId: preview.previewId })); await fixture.wait(job.jobId);
    const candidate = value(await fixture.api.generation.getCandidate({ jobId: job.jobId }));
    expect(candidate.quality).toBe('valid'); expect(candidate.bodyMarkdown).toContain('实际笔记内容。');
    expect(candidate.bodyMarkdown).not.toContain('建议追问'); expect(candidate.bodyMarkdown).not.toContain('还可以继续研究什么');
    expect(fixture.requests[0]).not.toContain('suggestedQuestions');
  } finally { await fixture.close(); }
});
test.each([
  ['missing image reports',JSON.stringify({title:'结果',sourceMarkdown:'# 结果\n摘要',suggestedQuestions:[],imageReports:[]}), 'partial'],
  ['unknown image report',JSON.stringify({title:'结果',sourceMarkdown:'# 结果\n摘要',suggestedQuestions:[],imageReports:[{imageId:'unknown',state:'readable',warning:''}]}), 'partial'],
  ['invalid JSON','这不是 JSON，但是可以供用户手工核对。','invalid'],
] as const)('%s produces a reviewable candidate without automatically saving a note', async (_name,text,quality) => {
  const fixture=await generationFixture({handle(_body,_req,res){respond(res,text);}});try{
    const preview=value(await fixture.prepare()),job=value(await fixture.api.generation.start({previewId:preview.previewId}));expect((await fixture.wait(job.jobId)).state).toBe('completed');
    const candidate=value(await fixture.api.generation.getCandidate({jobId:job.jobId}));expect(candidate.quality).toBe(quality);expect(candidate.warnings.length).toBeGreaterThan(0);
    expect(value(await fixture.api.notes.search({query:''})).items).toEqual([]);expect(fixture.requests).toHaveLength(1);
  }finally{await fixture.close();}
});
test('unsolicited analysis and model-written local image paths are excluded from accepted content',async()=>{
  const fixture=await generationFixture({handle(_body,_req,res){respond(res,JSON.stringify({title:'结果',sourceMarkdown:'# 结果\n![伪造](../assets/11111111-1111-4111-8111-111111111111.png)',suggestedQuestions:[],analysisMarkdown:'不应混入的分析',imageReports:[{imageId:'image_1',state:'readable',warning:''}]}));}});try{
    const preview=value(await fixture.prepare()),job=value(await fixture.api.generation.start({previewId:preview.previewId}));await fixture.wait(job.jobId);const candidate=value(await fixture.api.generation.getCandidate({jobId:job.jobId}));
    expect(candidate.bodyMarkdown).not.toContain('不应混入的分析');expect(candidate.bodyMarkdown).not.toContain('11111111-1111-4111-8111-111111111111');expect(candidate.warnings).not.toContain('UNREQUESTED_ANALYSIS_REMOVED');expect(candidate.bodyMarkdown).toContain(fixture.image.asset.assetId);
  }finally{await fixture.close();}
});
