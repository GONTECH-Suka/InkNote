import { expect, test } from 'vitest';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readdir, writeFile } from 'node:fs/promises';
import { generationFixture, respond } from './support/generation-fixture';
import type { Result } from '../src/shared/contracts';
const value = <T>(r: Result<T>): T => { if (!r.ok) throw Error(r.error.code); return r.value; };
test('an approved AI preview cannot be sent after its source file changes externally', async () => {
  const f = await generationFixture({ handle: (_body, _req, res) => respond(res) });
  try {
    value(await f.api.notes.save({ draftId: f.file.id, expectedEditSeq: 1 }));
    const preview = value(await f.prepare());
    const path = join(f.folder, 'notes', (await readdir(join(f.folder, 'notes')))[0]);
    await writeFile(path, '# Agent changed this');
    expect(await f.api.generation.start({ previewId: preview.previewId })).toMatchObject({ ok: false, error: { code: 'EXTERNAL_CHANGE' } });
    expect(f.requests).toEqual([]);
  } finally { await f.close(); }
});

test('AI checks the source again after waiting for credentials and before sending the request', async () => {
  const f = await generationFixture();
  try {
    value(await f.api.notes.save({ draftId: f.file.id, expectedEditSeq: 1 }));
    const preview = value(await f.prepare());
    const path = join(f.folder, 'notes', (await readdir(join(f.folder, 'notes')))[0]);
    const original = f.modelRuntime.getRequestConfig.bind(f.modelRuntime);
    f.modelRuntime.getRequestConfig = async revision => {
      await writeFile(path, '# Changed while retrieving credentials');
      return original(revision);
    };
    const { jobId } = value(await f.api.generation.start({ previewId: preview.previewId }));
    expect(await f.wait(jobId)).toMatchObject({ state: 'failed', errorCode: 'EXTERNAL_CHANGE' });
    expect(f.requests).toEqual([]);
  } finally { await f.close(); }
});

test('an automatic reload invalidates an older approved preview even after the current file is in sync', async () => {
  const f = await generationFixture();
  try {
    value(await f.api.notes.save({ draftId: f.file.id, expectedEditSeq: 1 }));
    const preview = value(await f.prepare());
    const path = join(f.folder, 'notes', (await readdir(join(f.folder, 'notes')))[0]);
    await writeFile(path, '# Newly reloaded file');
    const draft = value(await f.api.drafts.get({ draftId: f.file.id }));
    const state = value(await f.api.notes.getExternalState({ draftId: draft.id }));
    value(await f.api.notes.resolveExternalChange({ draftId: draft.id, expectedEditSeq: draft.editSeq,
      diskRevision: state.diskRevision, action: 'reload', resolutionId: randomUUID() }));
    expect(await f.api.generation.start({ previewId: preview.previewId }))
      .toMatchObject({ ok: false, error: { code: 'GENERATION_CONTEXT_CHANGED' } });
    expect(f.requests).toEqual([]);
  } finally { await f.close(); }
});
