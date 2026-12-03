import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { openLibrary } from '../../src/service/library';
import type { Result } from '../../src/shared/contracts';
import type { ModelRuntime } from '../../src/shared/model';
import type { FileSystem } from '../../src/service/storage/files';
import type { createModelTransport } from '../../src/service/model/transport';
import { sourceDocument } from '../../src/shared/composition';
export function value<T>(result: Result<T>): T { if (!result.ok) throw Error(result.error.code); return result.value; }
export async function generationFixture(options: { dataRoot?: string; fileSystem?: FileSystem; modelTransport?: ReturnType<typeof createModelTransport>; imageSize?: { width: number; height: number }; handle?: (body: string, req: IncomingMessage, res: ServerResponse) => void } = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-gen-case-')), requests: string[] = [];
  const server = createServer(async (req, res) => { let body = ''; for await (const chunk of req) body += chunk; requests.push(body);
    if (options.handle) return options.handle(body, req, res);
    respond(res);
  }); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  let revision = randomUUID(), tokenReads = 0; const tests: { revision: string; kind: string; state: string }[] = [];
  const modelRuntime: ModelRuntime = {
    async getConfiguration() { return { revision, baseURL: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, model: 'vision', tokenConfigured: true, encryptionAvailable: true, textTest: { state: 'untested' }, visionTest: { state: 'untested' } }; },
    async getRequestConfig(expected) { tokenReads++; if (expected !== revision) throw Error('MODEL_CONFIG_CHANGED'); const config = await modelRuntime.getConfiguration(); return { revision, baseURL: config.baseURL, model: config.model, token: 'fixture-token' }; },
    async recordTestResult(revision, kind, result) { tests.push({ revision, kind, state: result.state }); },
  };
  let library = await openLibrary({ selectedRoot: folder, dataRoot: options.dataRoot, modelRuntime, fileSystem: options.fileSystem, modelTransport: options.modelTransport }); let api = library.connect('window');
  const image = value(await library.importCaptured({ importId: randomUUID(), bytes: await sharp({ create: { width: options.imageSize?.width ?? 3, height: options.imageSize?.height ?? 2, channels: 3, background: '#fff' } }).png().toBuffer() }));
  const file = value(await api.drafts.open({ intent: 'create' })), editor = value(await api.drafts.acquireEditor({ draftId: file.id }));
  value(await api.drafts.save({ draftId: file.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: '# 原始记录\n\n我的问题', attachmentAssetIds: [image.asset.assetId] } }));
  return {
    folder, requests, image, file, editor, tests, modelRuntime,
    get api() { return api; }, get library() { return library; }, get revision() { return revision; }, get tokenReads() { return tokenReads; },
    changeConfiguration() { revision = randomUUID(); },
    prepare: async () => { const draft = value(await api.drafts.get({ draftId: file.id })); return api.generation.prepare({ draftId: file.id, expectedDraftSeq: draft.editSeq, configRevision: revision,
      selectedBlockIds: sourceDocument(draft.bodyMarkdown).blocks.map(block => block.id), assetIds: draft.selectedAssetIds, taskText: '' }); },
    async wait(jobId: string) { for (let i = 0; i < 300; i++) { const job = value(await api.generation.get({ jobId })); if (!['queued','running'].includes(job.state)) return job; await delay(5); } throw Error('generation did not finish'); },
    async reopen(acquire = true) { library.close(); library = await openLibrary({ selectedRoot: folder, dataRoot: options.dataRoot, modelRuntime }); api = library.connect('window'); if (acquire) value(await api.drafts.acquireEditor({ draftId: file.id })); },
    async close() { library.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); },
  };
}
export function respond(res: ServerResponse, text = JSON.stringify({ title: '生成笔记', sourceMarkdown: '# 生成笔记\n\n图片要点', imageReports: [{ imageId: 'image_1', state: 'readable', warning: '' }] })) {
  res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: text } }] }));
}
