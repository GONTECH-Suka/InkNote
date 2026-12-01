import { expect, test } from 'vitest';
import { generationFixture, value } from './support/generation-fixture';
import { disk } from '../src/service/storage/files';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

test('a failed preview preparation releases frozen image copies without sending a model request', async () => {
  let fail = true;
  const fixture = await generationFixture({ fileSystem: { ...disk, async writeAtomic(path, bytes) {
    await disk.writeAtomic(path, bytes);
    if (fail && /[\\/]generation[\\/]/.test(path)) { fail = false; throw Error('post-write fault'); }
  } } });
  try {
    expect((await fixture.prepare()).ok).toBe(false);
    const frozen = join(fixture.folder, '.staging', 'generation');
    const files = await readdir(frozen, { recursive: true });
    expect(files.some(file => file.endsWith('image_1'))).toBe(false);
    const preview = value(await fixture.prepare());
    value(await fixture.api.generation.discardPreview({ previewId: preview.previewId }));
    expect((await fixture.library.readAsset({ assetId: fixture.image.asset.assetId })).ok).toBe(true);
    expect(fixture.requests).toHaveLength(0);
  } finally { await fixture.close(); }
});

test('retrying a result persistence failure writes locally without requesting the model or token again', async () => {
  let locked = true;
  const fixture = await generationFixture({ fileSystem: { ...disk, async writeAtomic(path, bytes) { if (locked && path.includes('generation-results')) throw Error('disk blocked'); await disk.writeAtomic(path, bytes); } } });
  try {
    const preview = value(await fixture.prepare()), job = value(await fixture.api.generation.start({ previewId: preview.previewId }));
    expect(await fixture.wait(job.jobId)).toMatchObject({ state: 'persistencePending', resultAvailable: true, allowedActions: ['retryPersist','cancel'] });
    expect(fixture.requests).toHaveLength(1); locked = false;
    const retried = await Promise.all([fixture.api.generation.retryPersist({ jobId: job.jobId }), fixture.api.generation.retryPersist({ jobId: job.jobId })]);
    expect(retried.map(result => value(result).state)).toEqual(['completed','completed']);
    expect(fixture.requests).toHaveLength(1); expect(fixture.tokenReads).toBe(1);
    await fixture.reopen(); expect(value(await fixture.api.generation.getCandidate({ jobId: job.jobId })).bodyMarkdown).toContain('图片要点');
  } finally { await fixture.close(); }
});
test('cancelling an unpersisted result is final and cannot resurrect it through local retry', async () => {
  const fixture = await generationFixture({ fileSystem: { ...disk, async writeAtomic(path, bytes) { if (path.includes('generation-results')) throw Error('disk blocked'); await disk.writeAtomic(path, bytes); } } });
  try {
    const preview = value(await fixture.prepare()), job = value(await fixture.api.generation.start({ previewId: preview.previewId }));
    expect((await fixture.wait(job.jobId)).state).toBe('persistencePending');
    expect(value(await fixture.api.generation.cancel({ jobId: job.jobId }))).toMatchObject({ state: 'cancelled', resultAvailable: false });
    expect(await fixture.api.generation.retryPersist({ jobId: job.jobId })).toMatchObject({ ok: false, error: { code: 'RESULT_NOT_AVAILABLE' } });
    expect(fixture.requests).toHaveLength(1);
  } finally { await fixture.close(); }
});
test('discarding a preview removes its private image copy while preserving the original material', async () => {
  const fixture = await generationFixture(); try {
    const preview = value(await fixture.prepare());
    expect((await fixture.library.readPreviewImage('other-window', { previewId: preview.previewId, imageId: 'image_1' })).ok).toBe(false);
    value(await fixture.api.generation.discardPreview({ previewId: preview.previewId }));
    await expect(stat(join(fixture.folder, '.staging', 'generation', preview.previewId, 'image_1'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await fixture.library.readAsset({ assetId: fixture.image.asset.assetId })).ok).toBe(true);
  } finally { await fixture.close(); }
});
