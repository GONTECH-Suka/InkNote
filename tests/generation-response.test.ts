import { expect, test } from 'vitest';
import { generationFixture, respond, value } from './support/generation-fixture';
test.each([undefined, ['还可以继续研究什么？']])('notes omit follow-up suggestions and accept a response without that field (%j)', async questions => {
  const fixture = await generationFixture({ handle(_body, _req, res) { respond(res, JSON.stringify({ title: '结果', sourceMarkdown: '# 结果\n\n实际笔记内容。', ...(questions ? { suggestedQuestions: questions } : {}), analysisMarkdown: '', imageReports: [{ imageId: 'image_1', state: 'readable', warning: '' }] })); } });
  try {
    const preview = value(await fixture.prepare()), job = value(await fixture.api.generation.start({ previewId: preview.previewId })); await fixture.wait(job.jobId);
    const candidate = value(await fixture.api.generation.getCandidate({ jobId: job.jobId }));
    expect(candidate.quality).toBe('valid'); expect(candidate.bodyMarkdown).toContain('实际笔记内容。');
    expect(candidate.bodyMarkdown).not.toContain('建议追问'); expect(candidate.bodyMarkdown).not.toContain('还可以继续研究什么');
    expect(fixture.requests[0]).not.toContain('suggestedQuestions');
  } finally { await fixture.close(); }
});
test.each([
  ['missing image reports',JSON.stringify({title:'结果',sourceMarkdown:'# 结果\n摘要',suggestedQuestions:[],analysisMarkdown:'',imageReports:[]}), 'partial'],
  ['unknown image report',JSON.stringify({title:'结果',sourceMarkdown:'# 结果\n摘要',suggestedQuestions:[],analysisMarkdown:'',imageReports:[{imageId:'unknown',state:'readable',warning:''}]}), 'partial'],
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
    expect(candidate.bodyMarkdown).not.toContain('不应混入的分析');expect(candidate.bodyMarkdown).not.toContain('11111111-1111-4111-8111-111111111111');expect(candidate.warnings).toContain('UNREQUESTED_ANALYSIS_REMOVED');expect(candidate.bodyMarkdown).toContain(fixture.image.asset.assetId);
  }finally{await fixture.close();}
});
