import { expect, test } from 'vitest';
import { generationFixture, respond, value } from './support/generation-fixture';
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
