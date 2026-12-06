import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { expect, test } from 'vitest';
import { openLibrary } from '../src/service/library';
import type { Result } from '../src/shared/contracts';
import type { ModelRuntime } from '../src/shared/model';
function value<T>(r: Result<T>): T { if (!r.ok) throw Error(r.error.code); return r.value; }
test('generation freezes the approved Markdown and images, sends only once and preserves the manual note until adoption', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-generation-')); const requests: string[] = [];
  const server = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk; requests.push(body);
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ title: '整理结果', sourceMarkdown: '# 整理结果\n\n截图中的要点。', suggestedQuestions: [], imageReports: [{ imageId: 'image_1', state: 'readable', warning: '' }] }) } }] }));
  }); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const revision = randomUUID(), config = { revision, baseURL: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, model: 'vision', token: 'local-token' };
  // main/utility process boundary; the actual SDK talks to the local HTTP server.
  let tokenReads = 0;
  const modelRuntime: ModelRuntime = { async getConfiguration() { return { ...config, token: undefined, tokenConfigured: true, encryptionAvailable: true, textTest: { state: 'untested' }, visionTest: { state: 'untested' } }; }, async getRequestConfig() { tokenReads++; return config; }, async recordTestResult() {} };
  const library = await openLibrary({ selectedRoot: folder, modelRuntime }); const api = library.connect('window');
  try {
    const image = value(await library.importCaptured({ importId: randomUUID(), bytes: await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer() }));
    const file = value(await api.drafts.open({ intent: 'create' })), editor = value(await api.drafts.acquireEditor({ draftId: file.id }));
    value(await api.drafts.save({ draftId: file.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: '# 只发送这个问题\n\n不要发送的个人内容', attachmentAssetIds: [image.asset.assetId] } }));
    const preview = value(await api.generation.prepare({ draftId: file.id, expectedDraftSeq: 1, configRevision: revision, selectedBlockIds: ['0:9'], assetIds: [image.asset.assetId], taskText: '重点解释图示' }));
    expect(requests).toHaveLength(0); expect(tokenReads).toBe(0); expect(preview.template).toContain('Source Summary');
    value(await api.materials.updateAnnotations({ materialId: image.materialId, expectedEditSeq: 0, source: {}, annotations: { schemaVersion: 1, items: [{ id: randomUUID(), kind: 'question', text: '新问题不应补发' }], crops: [] } }));
    const [first, repeated] = await Promise.all([api.generation.start({ previewId: preview.previewId }), api.generation.start({ previewId: preview.previewId })]);
    expect(value(first).jobId).toBe(value(repeated).jobId);
    let job = value(await api.generation.get({ jobId: value(first).jobId }));
    for (let i = 0; i < 200 && ['queued', 'running'].includes(job.state); i++) { await delay(5); job = value(await api.generation.get({ jobId: job.jobId })); }
    expect(job.state).toBe('completed'); expect(requests).toHaveLength(1); expect(tokenReads).toBe(1);
    expect(requests[0]).toContain('只发送这个问题'); expect(requests[0]).toContain('Output Markdown template'); expect(requests[0]).toContain('data:image/png;base64,');
    expect(requests[0]).not.toContain('不要发送的个人内容'); expect(requests[0]).not.toContain('新问题不应补发');
    expect(value(await api.drafts.get({ draftId: file.id })).bodyMarkdown).toContain('不要发送的个人内容');
    expect(value(await api.notes.search({ query: '' })).items).toEqual([]);
    const candidate = value(await api.generation.getCandidate({ jobId: job.jobId })); expect(candidate.quality).toBe('valid'); expect(candidate.bodyMarkdown).toContain('截图中的要点');
    expect(value(await api.generation.resolveCandidate({ jobId: job.jobId, action: 'accept' })).bodyMarkdown).toBe(candidate.bodyMarkdown);
  } finally { library.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(folder, { recursive: true, force: true }); }
});
