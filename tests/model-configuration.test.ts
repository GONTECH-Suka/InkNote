import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { expect, test } from 'vitest';
import { createEditorPreferences } from '../src/main/preferences';
import type { CredentialProtection } from '../src/shared/model';
import type { Result } from '../src/shared/contracts';
import { disk } from '../src/service/storage/files';
function value<T>(r: Result<T>): T { if (!r.ok) throw Error(r.error.code); return r.value; }
// Only the operating-system key service is adapted; files, queue and encryption are real.
const key = randomBytes(32);
const protection: CredentialProtection = {
  async available() { return true; },
  async encrypt(text) { const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv); const bytes = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), bytes]); },
  async decrypt(bytes) { const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12)); cipher.setAuthTag(bytes.subarray(12, 28)); return { result: Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8'), shouldReEncrypt: false }; },
};
test('model discovery reads the configured API path before saving and keeps credentials scoped to the exact base address', async () => {
  const requests: Array<{ url: string | undefined; authorization: string | undefined }> = [];
  const server = createServer((request, response) => {
    requests.push({ url: request.url, authorization: request.headers.authorization });
    if (request.url === '/redirect/models') {
      response.writeHead(302, { Location: '/elsewhere/models' }).end();
      return;
    }
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ data: [{ id: 'model/one', name: 'Model One' }, { id: 'model/one' }, { id: 7 }, { id: 'model/two' }] }));
  });
  const folder = await mkdtemp(join(tmpdir(), 'inknote-model-list-'));
  try {
    await once(server.listen(0, '127.0.0.1'), 'listening');
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const baseURL = origin + '/gateway/v1';
    const settings = createEditorPreferences(folder, { protection });
    const original = value(await settings.model.getConfiguration());
    expect(value(await settings.model.listModels({ baseURL: baseURL + '/', credential: { mode: 'provided', token: 'new-test-token' } }))).toEqual([
      { id: 'model/one', name: 'Model One' }, { id: 'model/two' },
    ]);
    expect(value(await settings.model.getConfiguration())).toEqual(original);
    const saved = value(await settings.model.configure({ baseURL, model: 'manual-model', tokenUpdate: { mode: 'replace', value: 'stored-test-token' } }));
    const credential = { mode: 'saved', revision: saved.revision } as const;
    expect((await settings.model.listModels({ baseURL, credential })).ok).toBe(true);
    expect(await settings.model.listModels({ baseURL: origin + '/other/v1', credential })).toMatchObject({ ok: false, error: { code: 'MODEL_LIST_TOKEN_REQUIRED' } });
    expect(await settings.model.listModels({ baseURL: origin + '/redirect', credential: { mode: 'provided', token: 'new-test-token' } })).toMatchObject({ ok: false, error: { code: 'MODEL_REDIRECT_BLOCKED' } });
    expect(requests).toEqual([
      { url: '/gateway/v1/models', authorization: 'Bearer new-test-token' },
      { url: '/gateway/v1/models', authorization: 'Bearer stored-test-token' },
      { url: '/redirect/models', authorization: 'Bearer new-test-token' },
    ]);
    expect(value(await settings.model.getConfiguration())).toEqual(saved);
  } finally {
    server.close();
    await rm(folder, { recursive: true, force: true });
  }
});
test('model configuration persists encrypted credentials, shares the save-mode queue and invalidates old test results', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-model-config-'));
  try {
    const settings = createEditorPreferences(folder, { protection });
    const first = value(await settings.model.getConfiguration());
    const configured = value(await settings.model.configure({ expectedRevision: first.revision, baseURL: 'https://example.test/custom/v1/', model: 'vision-model', tokenUpdate: { mode: 'replace', value: 'private-test-token' } }));
    expect(configured).toMatchObject({ baseURL: 'https://example.test/custom/v1', model: 'vision-model', tokenConfigured: true, textTest: { state: 'untested' } });
    expect(JSON.stringify(configured)).not.toContain('private-test-token');
    expect(configured).toHaveProperty('tokenSuffix', 'oken');
    expect(await readFile(join(folder, 'preferences.json'), 'utf8')).not.toContain('private-test-token');
    expect(await readFile(join(folder, 'credentials.bin'), 'utf8')).not.toContain('private-test-token');
    await Promise.all([settings.setSaveMode({ saveMode: 'auto' }), settings.modelRuntime.recordTestResult(configured.revision, 'text', { state: 'success' }), settings.modelRuntime.recordTestResult(configured.revision, 'vision', { state: 'needsReview' })]);
    const reopened = createEditorPreferences(folder, { protection });
    expect(value(await reopened.get()).saveMode).toBe('auto');
    expect(value(await reopened.model.getConfiguration())).toHaveProperty('tokenSuffix', 'oken');
    expect(value(await reopened.model.getConfiguration())).toMatchObject({ textTest: { state: 'success' }, visionTest: { state: 'success' } });
    expect(await reopened.modelRuntime.getRequestConfig(configured.revision)).toMatchObject({ token: 'private-test-token' });
    const changed = value(await reopened.model.configure({ expectedRevision: configured.revision, baseURL: 'https://other.test/v1', model: 'next', tokenUpdate: { mode: 'keep' } }));
    await reopened.modelRuntime.recordTestResult(configured.revision, 'vision', { state: 'success' });
    expect(value(await reopened.model.getConfiguration())).toMatchObject({ revision: changed.revision, textTest: { state: 'untested' }, visionTest: { state: 'untested' } });
    expect(await reopened.model.configure({ expectedRevision: configured.revision, baseURL: 'https://other.test', model: 'next', tokenUpdate: { mode: 'clear' } })).toMatchObject({ ok: false, error: { code: 'MODEL_CONFIG_CHANGED' } });
    const cleared = value(await reopened.model.configure({ expectedRevision: changed.revision, baseURL: changed.baseURL, model: 'next', tokenUpdate: { mode: 'clear' } }));
    expect(cleared.tokenConfigured).toBe(false);
    expect(cleared.tokenSuffix).toBeUndefined();
    await expect(reopened.modelRuntime.getRequestConfig(cleared.revision)).rejects.toThrow('MODEL_NOT_CONFIGURED');
    const short = value(await reopened.model.configure({ expectedRevision: cleared.revision, baseURL: cleared.baseURL, model: cleared.model, tokenUpdate: { mode: 'replace', value: 'abcd' } }));
    expect(short.tokenSuffix).toBeUndefined(); expect(JSON.stringify(short)).not.toContain('abcd');
  } finally { await rm(folder, { recursive: true, force: true }); }
});
test.each(['file:///tmp/model','https://user:pass@example.test/v1','https://example.test/v1?token=bad','https://example.test/v1#x','https://example.test/v1/chat/completions'])('invalid model base URL %s never replaces a configuration', async baseURL => {
  const folder = await mkdtemp(join(tmpdir(),'inknote-model-url-')); try {
    const settings = createEditorPreferences(folder,{protection}), original = value(await settings.model.getConfiguration());
    expect((await settings.model.configure({expectedRevision:original.revision,baseURL,model:'vision',tokenUpdate:{mode:'replace',value:'secret'}})).ok).toBe(false);
    expect(value(await settings.model.getConfiguration())).toMatchObject({revision:original.revision,tokenConfigured:false});
  } finally { await rm(folder,{recursive:true,force:true}); }
});
test('failed settings commits preserve the previous encrypted token, and unavailable OS protection never saves plaintext', async () => {
  const folder = await mkdtemp(join(tmpdir(),'inknote-model-fault-')); let rejectPreferences = false;
  try {
    const settings = createEditorPreferences(folder,{protection,fileSystem:{...disk,async writeAtomic(path,bytes){if(rejectPreferences&&path.endsWith('preferences.json'))throw Error('locked');await disk.writeAtomic(path,bytes);}}});
    const first = value(await settings.model.configure({baseURL:'https://example.test/v1',model:'a',tokenUpdate:{mode:'replace',value:'old-token'}}));
    rejectPreferences = true;
    expect((await settings.model.configure({expectedRevision:first.revision,baseURL:'https://other.test/v1',model:'b',tokenUpdate:{mode:'replace',value:'new-token'}})).ok).toBe(false);
    expect(await settings.modelRuntime.getRequestConfig(first.revision)).toMatchObject({token:'old-token',model:'a'});
    const unavailable = createEditorPreferences(folder,{protection:{...protection,available:async()=>false}});
    expect(await unavailable.model.configure({expectedRevision:first.revision,baseURL:first.baseURL,model:'b',tokenUpdate:{mode:'replace',value:'plaintext-forbidden'}})).toMatchObject({ok:false,error:{code:'CREDENTIAL_PROTECTION_UNAVAILABLE'}});
    expect(await readFile(join(folder,'credentials.bin'),'utf8')).not.toContain('plaintext-forbidden');
  } finally { await rm(folder,{recursive:true,force:true}); }
});
