import { expect, test } from 'vitest';
import { join } from 'node:path';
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
