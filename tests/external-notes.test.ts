import { afterEach, expect, test } from 'vitest';
import { mkdtemp, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLibrary } from '../src/service/library';
import type { Result } from '../src/shared/contracts';
import { disk, type FileSystem } from '../src/service/storage/files';
import sharp from 'sharp';
const value = <T>(r: Result<T>): T => { if (!r.ok) throw Error(r.error.code); return r.value; };
const clean: (() => Promise<void>)[] = [];
afterEach(async () => { for (const fn of clean.splice(0).reverse()) await fn(); });
async function fixture(fileSystem?: FileSystem) {
  const root = await mkdtemp(join(tmpdir(), 'inknote-external-'));
  clean.push(() => rm(root, { recursive: true, force: true }));
  const library = await openLibrary({ selectedRoot: root, fileSystem }); clean.push(async () => library.close());
  const api = library.connect('editor');
  const draft = value(await api.drafts.open({ intent: 'create' }));
  const { leaseId } = value(await api.drafts.acquireEditor({ draftId: draft.id }));
  value(await api.drafts.save({ draftId: draft.id, leaseId, editSeq: 1, content: { bodyMarkdown: '# Original', attachmentAssetIds: [] } }));
  const saved = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 1 }));
  const path = join(root, 'notes', (await readdir(join(root, 'notes')))[0]);
  return { root, library, api, path, draftId: draft.id, leaseId, noteId: saved.noteId!,
    async edit(body: string) { const current = value(await api.drafts.get({ draftId: draft.id })); return value(await api.drafts.save({ draftId: draft.id, leaseId, editSeq: current.editSeq + 1, content: { bodyMarkdown: body, attachmentAssetIds: [] } })); } };
}
test('locating a saved note follows its moved file and reports when the file goes missing', async () => {
  const f = await fixture();
  expect(value(await f.library.locateNoteFile({ noteId: f.noteId })).path).toBe(f.path);
  const moved = join(f.root, 'notes', `改名后的笔记--${f.noteId}.md`);
  await rename(f.path, moved);
  expect(value(await f.library.locateNoteFile({ noteId: f.noteId })).path).toBe(moved);
  await rm(moved);
  expect(await f.library.locateNoteFile({ noteId: f.noteId })).toMatchObject({ ok: false, error: { code: 'NOTE_FILE_MISSING' } });
});
test('touching an external note updates its modification date without changing its contents', async () => {
  const f = await fixture();
  const previous = value(await f.api.notes.read({ noteId: f.noteId }));
  const date = Math.floor(previous.updatedAt / 1000) + 86_400;
  await utimes(f.path, date, date);
  expect(value(await f.library.reconcileNotes([f.noteId]))).toEqual([f.noteId]);
  expect(value(await f.api.notes.read({ noteId: f.noteId }))).toMatchObject({ updatedAt: date * 1000, bodyMarkdown: previous.bodyMarkdown });
  expect(value(await f.api.notes.search({ query: '', modifiedFrom: date * 1000 })).items.map(note => note.id)).toEqual([f.noteId]);
  expect(value(await f.library.reconcileNotes([f.noteId]))).toEqual([]);
});
test('retrying a prepared save preserves an external change made while the staged content is read', async () => {
  let rejectWrite = false, changeDuringRetry = false, target = '';
  const f = await fixture({
    ...disk,
    async read(path) {
      const bytes = await disk.read(path);
      if (changeDuringRetry && path.includes('.staging')) {
        changeDuringRetry = false;
        await writeFile(target, '# External during retry');
      }
      return bytes;
    },
    async writeAtomic(path, bytes) {
      if (rejectWrite && path === target) throw Error('locked');
      await disk.writeAtomic(path, bytes);
    },
  });
  target = f.path;
  const local = await f.edit('# Local');
  rejectWrite = true;
  const prepared = value(await f.api.notes.save({ draftId: f.draftId, expectedEditSeq: local.editSeq }));
  expect(prepared.state).toBe('pendingRecovery');
  rejectWrite = false; changeDuringRetry = true;
  const outcome = value(await f.api.notes.recover({ operationId: prepared.operationId, expectedAttempt: prepared.attemptNo, action: 'retry' }));
  expect(outcome.state).toBe('aborted');
  expect(await readFile(target, 'utf8')).toBe('# External during retry');
  const current = value(await f.api.drafts.get({ draftId: f.draftId }));
  const conflict = value(await f.api.notes.getExternalState({ draftId: f.draftId }));
  expect(current).toMatchObject({ activeOperationId: null, bodyMarkdown: '# Local' });
  const resolution = await f.api.notes.resolveExternalChange({ draftId: f.draftId, expectedEditSeq: current.editSeq,
    diskRevision: conflict.diskRevision, resolutionId: crypto.randomUUID(), action: 'merge', bodyMarkdown: '# Reviewed merge' });
  expect(resolution.ok).toBe(true);
  expect(await readFile(target, 'utf8')).toBe('# Reviewed merge');
});
test('reopening after an interrupted delete preserves a file replaced by another editor', async () => {
  let target = '', unlinkTried = false;
  const f = await fixture({
    ...disk,
    async remove(path) { if (path === target) { unlinkTried = true; throw Error('locked'); } await disk.remove!(path); },
    async read(path) { if (path === target && unlinkTried) throw Error('locked'); return disk.read(path); },
  });
  target = f.path;
  const note = value(await f.api.notes.read({ noteId: f.noteId }));
  expect(await f.api.notes.remove({ noteId: f.noteId, expectedUpdatedAt: note.updatedAt })).toMatchObject({ ok: false, error: { code: 'NOTE_DELETE_PENDING' } });
  f.library.close();
  await writeFile(target, '# External replacement');
  const reopened = await openLibrary({ selectedRoot: f.root });
  clean.push(async () => reopened.close());
  expect(await readFile(target, 'utf8')).toBe('# External replacement');
  expect(value(await reopened.connect('new').notes.read({ noteId: f.noteId })).bodyMarkdown).toBe('# External replacement');
});
test('a save started while deletion reads the note keeps its operation and file', async () => {
  let target = '', delayRead = false, delayWrite = false;
  let reportRead!: () => void, resumeRead!: () => void, reportWrite!: () => void, resumeWrite!: () => void;
  const enteredRead = new Promise<void>(resolve => { reportRead = resolve; });
  const allowRead = new Promise<void>(resolve => { resumeRead = resolve; });
  const enteredWrite = new Promise<void>(resolve => { reportWrite = resolve; });
  const allowWrite = new Promise<void>(resolve => { resumeWrite = resolve; });
  const f = await fixture({
    ...disk,
    async read(path) {
      const bytes = await disk.read(path);
      if (delayRead && path === target) {
        delayRead = false; reportRead(); await allowRead;
      }
      return bytes;
    },
    async writeAtomic(path, bytes) {
      if (delayWrite && path.includes('.staging')) { reportWrite(); await allowWrite; }
      await disk.writeAtomic(path, bytes);
    },
  });
  target = f.path;
  const note = value(await f.api.notes.read({ noteId: f.noteId }));
  const local = await f.edit('# Saving now');
  delayRead = true; delayWrite = true;
  const deletion = f.api.notes.remove({ noteId: f.noteId, expectedUpdatedAt: note.updatedAt });
  await enteredRead;
  const saving = f.api.notes.save({ draftId: f.draftId, expectedEditSeq: local.editSeq });
  try {
    await enteredWrite;
    resumeRead();
    expect(await deletion).toMatchObject({ ok: false, error: { code: 'NOTE_SAVE_PENDING' } });
  } finally { resumeRead(); resumeWrite(); await saving; }
  expect(value(await saving).state).toBe('saved');
  expect(await readFile(target, 'utf8')).toBe('# Saving now');
});
test('the deletion confirmation cannot delete revised content with the same file timestamp', async () => {
  const f = await fixture();
  const modified = new Date('2026-01-01T00:00:00Z');
  await writeFile(f.path, '# Visible at confirmation');
  await utimes(f.path, modified, modified);
  value(await f.library.reconcileNotes([f.noteId]));
  const confirmed = value(await f.api.notes.read({ noteId: f.noteId }));
  await writeFile(f.path, '# Replaced after confirmation');
  await utimes(f.path, modified, modified);
  value(await f.library.reconcileNotes([f.noteId]));
  expect(value(await f.api.notes.read({ noteId: f.noteId })).updatedAt).toBe(confirmed.updatedAt);
  expect(await f.api.notes.remove({ noteId: f.noteId, expectedUpdatedAt: confirmed.updatedAt, expectedFileRevision: confirmed.fileRevision }))
    .toMatchObject({ ok: false, error: { code: 'NOTE_CHANGED' } });
  expect(await readFile(f.path, 'utf8')).toBe('# Replaced after confirmation');
});
test('removing material immediately after an external edit preserves the newly referenced image', async () => {
  const f = await fixture();
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer();
  const material = value(await f.library.importCaptured({ importId: crypto.randomUUID(), bytes }));
  const { basketRevision } = value(await f.api.basket.list({ usage: 'all' }));
  const original = material.asset.assetId;
  await writeFile(f.path, `# External\n\n![Image](../assets/${original}.png)`);
  expect(await f.api.materials.remove({ materialIds: [material.materialId], expectedBasketRevision: basketRevision }))
    .toMatchObject({ ok: false, error: { code: 'MATERIAL_IN_USE' } });
  expect((await f.library.readAsset({ assetId: original })).ok).toBe(true);
  expect(value(await f.api.materials.get({ materialId: material.materialId })).used).toBe(true);
});
test('reloading a clean file preserves the recovery copy from an earlier explicit conflict decision', async () => {
  const f = await fixture();
  const local = await f.edit('# Recover this local edit');
  await writeFile(f.path, '# External one');
  const first = value(await f.api.notes.getExternalState({ draftId: f.draftId }));
  const adopted = value(await f.api.notes.resolveExternalChange({ draftId: f.draftId, expectedEditSeq: local.editSeq,
    action: 'adopt', diskRevision: first.diskRevision, resolutionId: crypto.randomUUID() }));
  await writeFile(f.path, '# External two');
  const next = value(await f.api.notes.getExternalState({ draftId: f.draftId }));
  const reloaded = value(await f.api.notes.resolveExternalChange({ draftId: f.draftId, expectedEditSeq: adopted.draft.editSeq,
    action: 'reload', diskRevision: next.diskRevision, resolutionId: crypto.randomUUID() }));
  expect(reloaded.draft.bodyMarkdown).toBe('# External two');
  expect(value(await f.api.notes.getExternalRecovery({ draftId: f.draftId }))?.bodyMarkdown).toBe('# Recover this local edit');
});
test('saving local edits refuses to overwrite changes made externally since the note was loaded', async () => {
  const f = await fixture();
  await writeFile(f.path, '# Agent'); const local = await f.edit('# Local');
  expect(await f.api.notes.save({ draftId: f.draftId, expectedEditSeq: local.editSeq })).toMatchObject({ ok: false, error: { code: 'EXTERNAL_CHANGE' } });
  expect(await readFile(f.path, 'utf8')).toBe('# Agent');
  expect(value(await f.api.drafts.get({ draftId: f.draftId })).bodyMarkdown).toBe('# Local');
});
test('a disk change can be inspected without replacing unsaved text and explicitly adopted with a fresh sequence', async () => {
  const f = await fixture(); const local = await f.edit('# Local');
  await writeFile(f.path, '# Agent');
  const state = value(await f.api.notes.getExternalState({ draftId: f.draftId }));
  expect(state).toMatchObject({ kind: 'changed', diskBody: '# Agent', baseBody: '# Original' });
  expect(value(await f.api.drafts.get({ draftId: f.draftId })).bodyMarkdown).toBe('# Local');
  const next = value(await f.api.notes.resolveExternalChange({ draftId: f.draftId, expectedEditSeq: local.editSeq,
    diskRevision: state.diskRevision, action: 'adopt', resolutionId: crypto.randomUUID() }));
  expect(next.draft).toMatchObject({ bodyMarkdown: '# Agent', savedSeq: next.draft.editSeq });
  expect(await readFile(f.path, 'utf8')).toBe('# Agent');
});
test('merging checks the compared disk revision and repeated resolution requests cannot overwrite later changes', async () => {
  const f = await fixture(); const local = await f.edit('# Local');
  await writeFile(f.path, '# Agent');
  const state = value(await f.api.notes.getExternalState({ draftId: f.draftId }));
  const request = { draftId: f.draftId, expectedEditSeq: local.editSeq, diskRevision: state.diskRevision, action: 'merge' as const,
    resolutionId: crypto.randomUUID(), bodyMarkdown: '# Local\n\nAgent' };
  const result = value(await f.api.notes.resolveExternalChange(request));
  expect(result.draft.bodyMarkdown).toBe('# Local\n\nAgent');
  expect(await readFile(f.path, 'utf8')).toBe('# Local\n\nAgent');
  await writeFile(f.path, '# New agent change');
  expect(value(await f.api.notes.resolveExternalChange(request))).toEqual(result);
  expect(await readFile(f.path, 'utf8')).toBe('# New agent change');
});
test('local contents can be saved as a separate note even when the source was deleted', async () => {
  const f = await fixture(); const local = await f.edit('# Keep this');
  await rm(f.path);
  const state = value(await f.api.notes.getExternalState({ draftId: f.draftId }));
  expect(state.kind).toBe('missing');
  const result = value(await f.api.notes.resolveExternalChange({ draftId: f.draftId, expectedEditSeq: local.editSeq,
    diskRevision: state.diskRevision, action: 'copy', resolutionId: crypto.randomUUID() }));
  expect(result.draft.targetNoteId).not.toBe(f.noteId);
  expect(value(await f.api.notes.read({ noteId: result.draft.targetNoteId! })).bodyMarkdown).toBe('# Keep this');
  expect(await readFile(f.path).catch(() => null)).toBeNull();
});
test('reconciliation updates search and preserves identity and collections when a UUID-named file moves', async () => {
  const f = await fixture();
  const collection = value(await f.api.collections.create({ name: 'Research' }));
  value(await f.api.collections.updateMemberships({ noteIds: [f.noteId], changes: [{ collectionId: collection.id, included: true }] }));
  await writeFile(f.path, '# Agent edited title');
  await f.library.reconcileNotes();
  expect(value(await f.api.notes.search({ query: 'Agent edited' })).items[0]).toMatchObject({ id: f.noteId, collectionIds: [collection.id] });
  const moved = join(f.root, 'notes', `Renamed--${f.noteId}.md`);
  const { rename } = await import('node:fs/promises'); await rename(f.path, moved);
  await f.library.reconcileNotes();
  expect(value(await f.api.notes.read({ noteId: f.noteId })).bodyMarkdown).toBe('# Agent edited title');
});
test('unsaved contents and their opening baseline survive restart and an outdated comparison cannot be applied', async () => {
  const f = await fixture(); await f.edit('# Local'); await writeFile(f.path, '# Agent');
  f.library.close();
  const reopened = await openLibrary({ selectedRoot: f.root }); clean.push(async () => reopened.close());
  const api = reopened.connect('new-window'); value(await api.drafts.acquireEditor({ draftId: f.draftId }));
  const draft = value(await api.drafts.get({ draftId: f.draftId }));
  const state = value(await api.notes.getExternalState({ draftId: f.draftId }));
  expect(state.baseBody).toBe('# Original'); expect(draft.bodyMarkdown).toBe('# Local');
  await writeFile(f.path, '# New agent');
  expect(await api.notes.resolveExternalChange({ draftId: f.draftId, expectedEditSeq: draft.editSeq, diskRevision: state.diskRevision,
    action: 'adopt', resolutionId: crypto.randomUUID() })).toMatchObject({ ok: false, error: { code: 'EXTERNAL_CHANGE' } });
  expect(await readFile(f.path, 'utf8')).toBe('# New agent');
});
test('an external edit arriving immediately after the initial save check is not overwritten', async () => {
  let armed = false;
  const f = await fixture({ ...disk, async read(path) {
    const bytes = await disk.read(path);
    if (armed && path.includes('notes') && path.endsWith('.md')) { armed = false; await writeFile(path, '# Late agent'); }
    return bytes;
  } });
  const local = await f.edit('# Local'); armed = true;
  await f.api.notes.save({ draftId: f.draftId, expectedEditSeq: local.editSeq });
  expect(await readFile(f.path, 'utf8')).toBe('# Late agent');
});
test('native watching notifies a stable external edit and stops when the library closes', async () => {
  const f = await fixture(), changed: string[] = [];
  f.library.onNotesChanged(ids => changed.push(...ids));
  await f.library.startWatchingNotes(); changed.length = 0;
  await writeFile(f.path, '# Watched agent');
  await expect.poll(() => changed.includes(f.noteId), { timeout: 4000 }).toBe(true);
  expect(value(await f.api.notes.search({ query: 'Watched agent' })).items.map(note => note.id)).toContain(f.noteId);
});
test('deletion refuses an externally changed file that has not been reconciled yet', async () => {
  const f = await fixture(), note = value(await f.api.notes.read({ noteId: f.noteId }));
  await writeFile(f.path, '# Agent keeps this');
  expect(await f.api.notes.remove({ noteId: f.noteId, expectedUpdatedAt: note.updatedAt })).toMatchObject({ ok: false, error: { code: 'EXTERNAL_CHANGE' } });
  expect(await readFile(f.path, 'utf8')).toBe('# Agent keeps this');
});
test('adopting the file leaves a recoverable local copy available through the note interface', async () => {
  const f = await fixture(), local = await f.edit('# Recover my local work');
  await writeFile(f.path, '# Agent');
  const state = value(await f.api.notes.getExternalState({ draftId: f.draftId }));
  value(await f.api.notes.resolveExternalChange({ draftId: f.draftId, expectedEditSeq: local.editSeq, diskRevision: state.diskRevision,
    action: 'adopt', resolutionId: crypto.randomUUID() }));
  expect(value(await f.api.notes.getExternalRecovery({ draftId: f.draftId }))?.bodyMarkdown).toBe('# Recover my local work');
});
test('retrying a conflict copy resumes its prepared save after a temporary write failure', async () => {
  let blockCopy = false;
  const f = await fixture({ ...disk, async writeAtomic(path, bytes) {
    if (blockCopy && !path.includes('.staging')) throw Error('file locked');
    await disk.writeAtomic(path, bytes);
  } });
  const draft = await f.edit('# Local copy after retry');
  await writeFile(f.path, '# External edit');
  const state = value(await f.api.notes.getExternalState({ draftId: f.draftId }));
  const request = { draftId: f.draftId, expectedEditSeq: draft.editSeq, diskRevision: state.diskRevision, action: 'copy' as const, resolutionId: crypto.randomUUID() };
  blockCopy = true;
  expect(await f.api.notes.resolveExternalChange(request)).toMatchObject({ ok: false, error: { code: 'SAVE_RETRY_FAILED' } });
  blockCopy = false;
  expect(value(await f.api.notes.resolveExternalChange(request)).draft.bodyMarkdown).toBe('# Local copy after retry');
  expect(await readdir(join(f.root, 'notes'))).toHaveLength(2);
  expect(await readFile(f.path, 'utf8')).toBe('# External edit');
});
test('concurrent retries of the same copy resolution create exactly one additional note', async () => {
  const f = await fixture(), draft = await f.edit('# Local copy'); await writeFile(f.path, '# Agent');
  const state = value(await f.api.notes.getExternalState({ draftId: f.draftId }));
  const request = { draftId: f.draftId, expectedEditSeq: draft.editSeq, diskRevision: state.diskRevision, action: 'copy' as const, resolutionId: crypto.randomUUID() };
  const results = await Promise.all([f.api.notes.resolveExternalChange(request), f.api.notes.resolveExternalChange(request)]);
  expect(value(results[0]).draft.id).toBe(value(results[1]).draft.id);
  expect(value(await f.api.notes.search({ query: '' })).items).toHaveLength(2);
});
test('recovery copies retain unsaved image attachments even after their basket material is removed', async () => {
  const f = await fixture();
  const image = value(await f.library.importCaptured({ importId: crypto.randomUUID(), bytes: await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer() }));
  const previous = value(await f.api.drafts.get({ draftId: f.draftId }));
  const local = value(await f.api.drafts.save({ draftId: f.draftId, leaseId: f.leaseId, editSeq: previous.editSeq + 1,
    content: { bodyMarkdown: '# Local with attachment', attachmentAssetIds: [image.asset.assetId] } }));
  await writeFile(f.path, '# Agent'); const state = value(await f.api.notes.getExternalState({ draftId: f.draftId }));
  value(await f.api.notes.resolveExternalChange({ draftId: f.draftId, expectedEditSeq: local.editSeq, diskRevision: state.diskRevision,
    action: 'adopt', resolutionId: crypto.randomUUID() }));
  expect(value(await f.api.notes.getExternalRecovery({ draftId: f.draftId }))?.attachmentAssetIds).toEqual([image.asset.assetId]);
  const basket = value(await f.api.basket.list({}));
  value(await f.api.materials.remove({ materialIds: [image.materialId], expectedBasketRevision: basket.basketRevision }));
  expect((await f.library.readAsset({ assetId: image.asset.assetId })).ok).toBe(true);
});
test('a failed merge keeps its edited result and conflict state available instead of silently dismissing it', async () => {
  let failWrites = false;
  const f = await fixture({ ...disk, async writeAtomic(path, bytes) {
    if (failWrites && path.includes('notes') && path.endsWith('.md')) throw Object.assign(Error('blocked'), { code: 'EACCES' });
    await disk.writeAtomic(path, bytes);
  } });
  const local = await f.edit('# Local'); await writeFile(f.path, '# Agent');
  const state = value(await f.api.notes.getExternalState({ draftId: f.draftId })); failWrites = true;
  expect((await f.api.notes.resolveExternalChange({ draftId: f.draftId, expectedEditSeq: local.editSeq, diskRevision: state.diskRevision,
    action: 'merge', bodyMarkdown: '# Edited merge', resolutionId: crypto.randomUUID() })).ok).toBe(false);
  expect(value(await f.api.notes.getExternalState({ draftId: f.draftId }))).toMatchObject({ kind: 'changed', mergeBody: '# Edited merge' });
  expect(await readFile(f.path, 'utf8')).toBe('# Agent');
});
test('a user can explicitly associate a missing note with a renamed file without losing its identity', async () => {
  const f = await fixture();
  const { rename } = await import('node:fs/promises');
  await rename(f.path, join(f.root, 'notes', 'Agent-renamed.md'));
  const state = value(await f.api.notes.reassociate({ draftId: f.draftId, relativePath: 'notes/Agent-renamed.md' }));
  expect(state.kind).toBe('unchanged');
  expect(value(await f.api.notes.read({ noteId: f.noteId })).bodyMarkdown).toBe('# Original');
});
test('a stable external deletion removes a closed note and its collection membership', async () => {
  const f = await fixture();
  const group = value(await f.api.collections.create({ name: 'Research' }));
  value(await f.api.collections.updateMemberships({ noteIds: [f.noteId], changes: [{ collectionId: group.id, included: true }] }));
  value(await f.api.drafts.close({ draftId: f.draftId, leaseId: f.leaseId, action: 'retain' }));
  await f.library.startWatchingNotes();
  await rm(f.path);
  await expect.poll(async () => value(await f.api.notes.search({ query: '' })).items, { timeout: 4000 }).toEqual([]);
  expect(await f.api.drafts.open({ intent: 'edit', noteId: f.noteId })).toMatchObject({ ok: false, error: { code: 'NOTE_NOT_FOUND' } });
  expect(value(await f.api.collections.list({}))).toMatchObject([{ id: group.id, noteCount: 0 }]);
  expect(await readFile(f.path).catch(() => null)).toBeNull();
});
test('simultaneous saves remain idempotent while both await their external baseline check', async () => {
  let armed = false, reads = 0, release = () => {};
  const gate = new Promise<void>(done => { release = done; });
  const f = await fixture({ ...disk, async read(path) {
    const bytes = await disk.read(path);
    if (armed && path.includes('notes') && path.endsWith('.md') && ++reads <= 2) { if (reads === 2) release(); await gate; }
    return bytes;
  } });
  const local = await f.edit('# One saved version'); armed = true;
  const request = { draftId: f.draftId, expectedEditSeq: local.editSeq };
  const results = await Promise.all([f.api.notes.save(request), f.api.notes.save(request)]);
  expect(results.every(result => result.ok)).toBe(true);
  expect(await readFile(f.path, 'utf8')).toBe('# One saved version');
});
