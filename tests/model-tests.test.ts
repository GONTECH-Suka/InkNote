import { expect, test } from 'vitest';
import { generationFixture, respond, value } from './support/generation-fixture';
test.each(['这是一张红色正方形图片。', 'The image shows a small red square on a plain background.'])('a valid vision response passes without requiring fixed answer wording: %s', async answer => {
  const fixture = await generationFixture({ handle(_body, _req, res) { respond(res, answer); } });
  try {
    const vision = value(await fixture.api.generation.test({ kind: 'vision', configRevision: fixture.revision }));
    expect(await fixture.wait(vision.jobId)).toMatchObject({ state: 'completed', testKind: 'vision', testResult: 'success' });
    expect(fixture.tests).toEqual([{ revision: fixture.revision, kind: 'vision', state: 'success' }]);
    expect(fixture.requests).toHaveLength(1); expect(fixture.requests[0]).toContain('data:image/png;base64,');
    expect(fixture.requests[0]).not.toContain('我的问题');
  } finally { await fixture.close(); }
});
test.each(['empty', 'unsupported'] as const)('a vision test still fails for an %s response', async kind => {
  const fixture = await generationFixture({ handle(_body, _req, res) {
    if (kind === 'empty') respond(res, '   ');
    else { res.statusCode = 400; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ error: { code: 'image_not_supported', message: 'Images are not supported.' } })); }
  } });
  try {
    const test = value(await fixture.api.generation.test({ kind: 'vision', configRevision: fixture.revision }));
    expect(await fixture.wait(test.jobId)).toMatchObject({ state: 'failed', errorCode: kind === 'empty' ? 'MODEL_RESPONSE_INVALID' : 'MODEL_VISION_UNSUPPORTED' });
    expect(fixture.tests).toEqual([{ revision: fixture.revision, kind: 'vision', state: 'failed' }]);
    expect(fixture.requests).toHaveLength(1);
  } finally { await fixture.close(); }
});
test('text and vision tests share the generation slot, send only fixed test data and record separate results', async () => {
  const fixture = await generationFixture({ handle(body, _req, res) { respond(res, body.includes('image_url') ? 'red square' : 'INKNOTE_OK'); } });
  try {
    const text = value(await fixture.api.generation.test({ kind: 'text', configRevision: fixture.revision }));
    expect(await fixture.wait(text.jobId)).toMatchObject({ testKind: 'text', testResult: 'success' });
    const vision = value(await fixture.api.generation.test({ kind: 'vision', configRevision: fixture.revision }));
    expect(await fixture.wait(vision.jobId)).toMatchObject({ testKind: 'vision', testResult: 'success' });
    expect(fixture.requests).toHaveLength(2); expect(fixture.requests[1]).toContain('data:image/png;base64,');
    expect(fixture.requests.join('')).not.toContain('我的问题'); expect(fixture.tests.map(item => [item.kind, item.state])).toEqual([['text','success'],['vision','success']]);
    expect(value(await fixture.api.basket.list({ usage: 'all' })).items).toHaveLength(1);
  } finally { await fixture.close(); }
});
