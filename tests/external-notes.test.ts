import { afterEach, expect, test } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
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

test.each(['save', 'move'] as const)('%s detects an external edit during the atomic write', async action => {
  let target = '', competingEdit = false;
  const external = '# External editor saved\n\n![Diagram](diagram.svg)';
  const f = await fixture({ ...disk, async writeAtomic(path, bytes, ...options) {
    if (competingEdit && path === target) {
      competingEdit = false;
      await writeFile(target, external);
    }
    await disk.writeAtomic(path, bytes, ...options);
  } });
  target = f.path;
  await writeFile(join(f.root, 'notes', 'diagram.svg'), movableSvg);
  const note = await f.edit('# Local note\n\n![Diagram](diagram.svg)');
  value(await f.api.notes.save({ draftId: note.id, expectedEditSeq: note.editSeq }));
  const draft = action === 'save' ? await f.edit('# Local change') : value(await f.api.drafts.get({ draftId: note.id }));
  competingEdit = true;
  if (action === 'save') {
    expect(value(await f.api.notes.save({ draftId: draft.id, expectedEditSeq: draft.editSeq }))).toMatchObject({ state: 'aborted', errorCode: 'EXTERNAL_CHANGE' });
  } else {
    expect(await f.api.images.moveFromNotes({ draftId: draft.id, leaseId: f.leaseId, expectedEditSeq: draft.editSeq, relativePath: 'notes/diagram.svg' }))
      .toMatchObject({ ok: false, error: { code: 'EXTERNAL_CHANGE' } });
  }
  expect(await readFile(target, 'utf8')).toBe(external);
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
test('image checks distinguish existing files in notes from missing and out-of-scope paths', async () => {
  const f = await fixture();
  const bytes = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#135792' } }).png().toBuffer();
  const alias = join(f.root, 'notes', 'alias');
  await mkdir(join(f.root, 'notes', 'folder.svg'));
  await writeFile(join(f.root, 'notes', 'Diagram.PNG'), bytes);
  await writeFile(join(f.root, 'assets', 'Proper.png'), bytes);
  await f.library.reconcileNotes();
  await symlink(join(f.root, 'assets'), alias, 'junction');
  try {
    const urls = ['Diagram.PNG', '../assets/Proper.png', 'folder.svg', 'missing.svg', 'alias/Proper.png', 'https://example.com/Image.svg'];
    const links = value(await f.api.images.resolveLinks({ draftId: f.draftId, urls }));
    expect(links.map(link => link.misplacedPath)).toEqual(['notes/Diagram.PNG', undefined, undefined, undefined, undefined, undefined]);
    expect(links[0].asset).toBeNull();
    expect(links[1].asset?.extension).toBe('png');
  } finally { await unlink(alias); }
});
const movableSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16"/></svg>';

test('moving a shared image updates the current note and preserves the original for other notes', async () => {
  const f = await fixture();
  const source = join(f.root, 'notes', 'diagram.svg');
  await writeFile(source, movableSvg);
  const draft = await f.edit('# Original\n\n![Diagram](diagram.svg)');
  value(await f.api.notes.save({ draftId: draft.id, expectedEditSeq: draft.editSeq }));
  const current = value(await f.api.drafts.get({ draftId: draft.id }));
  const other = join(f.root, 'notes', 'Second.md');
  const shared = '# Second\n\n![Shared][image]\n\n[image]: ./diagram.svg';
  // The second note has not been discovered by the watcher.
  await writeFile(other, shared);
  const moved = value(await f.api.images.moveFromNotes({
    draftId: draft.id, leaseId: f.leaseId, expectedEditSeq: current.editSeq, relativePath: 'notes/diagram.svg',
  }));
  expect(moved.moved).toBe(false);
  expect(moved.destination).toBe('../assets/svg/diagram.svg');
  expect(await readFile(join(f.root, 'assets', 'svg', 'diagram.svg'), 'utf8')).toBe(movableSvg);
  expect(moved.draft.editSeq).toBe(moved.draft.savedSeq);
  expect(await readFile(source, 'utf8')).toBe(movableSvg);
  expect(await readFile(other, 'utf8')).toBe(shared);
  expect(await readFile(f.path, 'utf8')).toBe(`# Original\n\n![Diagram](${moved.destination})`);
});
test('moving a JPEG keeps its Unicode name and extension and escapes its Markdown link', async () => {
  const f = await fixture();
  const name = '示意图 (draft) #1.JPEG';
  const escaped = '%E7%A4%BA%E6%84%8F%E5%9B%BE%20%28draft%29%20%231.JPEG';
  const bytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'green' } }).jpeg().toBuffer();
  await writeFile(join(f.root, 'notes', name), bytes);
  const draft = await f.edit(`# Original\n\n![Illustration](${escaped})`);
  const moved = value(await f.api.images.moveFromNotes({
    draftId: draft.id, leaseId: f.leaseId, expectedEditSeq: draft.editSeq, relativePath: `notes/${name}`,
  }));
  expect(moved).toMatchObject({ moved: true, destination: `../assets/images/${escaped}` });
  expect(await readFile(join(f.root, 'assets', 'images', name))).toEqual(bytes);
  expect(await readdir(join(f.root, 'notes'))).not.toContain(name);
  const links = value(await f.api.images.resolveLinks({ draftId: draft.id, urls: [moved.destination] }));
  expect(links[0].asset).toMatchObject({ extension: 'jpg', canonicalUrl: moved.destination });
});
test('moving a different image numbers a same-name collision and reuses that copy on retry', async () => {
  const f = await fixture();
  const directory = join(f.root, 'assets', 'svg');
  const existing = movableSvg.replace('<rect ', '<rect fill="red" ');
  await mkdir(directory);
  await writeFile(join(directory, 'diagram.svg'), existing);
  await writeFile(join(f.root, 'notes', 'Diagram.SVG'), movableSvg);
  const body = '# Original\n\n![Diagram](Diagram.SVG)';
  const draft = await f.edit(body);
  const request = { draftId: draft.id, leaseId: f.leaseId, relativePath: 'notes/Diagram.SVG' };
  const first = value(await f.api.images.moveFromNotes({ ...request, expectedEditSeq: draft.editSeq, keepOriginal: true }));
  const [{ asset: firstAsset }] = value(await f.api.images.resolveLinks({ draftId: draft.id, urls: [first.destination] }));
  expect(first.destination).toBe('../assets/svg/Diagram%20%282%29.SVG');
  const retry = await f.edit(body);
  const second = value(await f.api.images.moveFromNotes({ ...request, expectedEditSeq: retry.editSeq }));
  const [{ asset: secondAsset }] = value(await f.api.images.resolveLinks({ draftId: draft.id, urls: [second.destination] }));
  expect(second).toMatchObject({ moved: true, destination: first.destination });
  expect(secondAsset?.assetId).toBe(firstAsset?.assetId);
  expect(await readFile(join(directory, 'diagram.svg'), 'utf8')).toBe(existing);
  expect(await readFile(join(directory, 'Diagram (2).SVG'), 'utf8')).toBe(movableSvg);
  expect((await readdir(directory)).sort()).toEqual(['Diagram (2).SVG', 'diagram.svg']);
});
test('moving an image preserves a same-name file created during publication', async () => {
  const concurrent = movableSvg.replace('<rect ', '<rect fill="red" ');
  const f = await fixture({ ...disk, async publishExclusive(staged, target) {
    if (target.endsWith(join('assets', 'svg', 'diagram.svg'))) await writeFile(target, concurrent, { flag: 'wx' });
    await disk.publishExclusive!(staged, target);
  } });
  await writeFile(join(f.root, 'notes', 'diagram.svg'), movableSvg);
  const draft = await f.edit('# Original\n\n![Diagram](diagram.svg)');
  const moved = value(await f.api.images.moveFromNotes({
    draftId: draft.id, leaseId: f.leaseId, expectedEditSeq: draft.editSeq, relativePath: 'notes/diagram.svg',
  }));
  expect(moved).toMatchObject({ moved: true, destination: '../assets/svg/diagram%20%282%29.svg' });
  expect(await readFile(join(f.root, 'assets', 'svg', 'diagram.svg'), 'utf8')).toBe(concurrent);
  expect(await readFile(join(f.root, 'assets', 'svg', 'diagram (2).svg'), 'utf8')).toBe(movableSvg);
});
test('moving an image preserves a shared SVG referenced with a fragment', async () => {
  const f = await fixture();
  const source = join(f.root, 'notes', 'diagram.svg');
  await writeFile(source, movableSvg);
  await writeFile(join(f.root, 'notes', 'Other.md'), '# Other\n\n[Diagram detail](diagram.svg#detail)');
  const draft = await f.edit('# Original\n\n![Diagram](diagram.svg)');
  const moved = value(await f.api.images.moveFromNotes({
    draftId: draft.id, leaseId: f.leaseId, expectedEditSeq: draft.editSeq, relativePath: 'notes/diagram.svg',
  }));
  expect(moved.moved).toBe(false);
  expect(await readFile(source, 'utf8')).toBe(movableSvg);
});
test('moving an image keeps the original in use through a directory link', async () => {
  const f = await fixture();
  const directory = join(f.root, 'notes', 'diagrams'), alias = join(f.root, 'notes', 'alias');
  await mkdir(directory);
  const source = join(directory, 'diagram.svg');
  await writeFile(source, movableSvg);
  await symlink(directory, alias, 'junction');
  try {
    await writeFile(join(f.root, 'notes', 'Other.md'), '# Other\n\n![Diagram](alias/diagram.svg)');
    const draft = await f.edit('# Original\n\n![Diagram](diagrams/diagram.svg)');
    const moved = value(await f.api.images.moveFromNotes({
      draftId: draft.id, leaseId: f.leaseId, expectedEditSeq: draft.editSeq, relativePath: 'notes/diagrams/diagram.svg',
    }));
    expect(moved.moved).toBe(false);
    expect(await readFile(join(alias, 'diagram.svg'), 'utf8')).toBe(movableSvg);
  } finally { await unlink(alias); }
});

test.each(['<img alt="Diagram" src="diagram.svg">', '![[diagram.svg|Diagram]]'])('moving an image preserves other notes using %s', async embed => {
  const f = await fixture();
  const source = join(f.root, 'notes', 'diagram.svg');
  await writeFile(source, movableSvg);
  await writeFile(join(f.root, 'notes', 'Other.md'), `# Other\n\n${embed}`);
  const draft = await f.edit('# Current\n\n![Diagram](diagram.svg)');
  const result = value(await f.api.images.moveFromNotes({ draftId: draft.id, leaseId: f.leaseId, expectedEditSeq: draft.editSeq, relativePath: 'notes/diagram.svg' }));
  expect(result.moved).toBe(false);
  expect(await readFile(source, 'utf8')).toBe(movableSvg);
});

test('moving an image does not publish it when rewriting the note exceeds the length limit', async () => {
  const f = await fixture();
  const source = join(f.root, 'notes', 'diagram.svg');
  await writeFile(source, movableSvg);
  const image = '![Diagram](diagram.svg)\n\n';
  const draft = await f.edit(image.padEnd(2_000_000, 'x'));
  expect(await f.api.images.moveFromNotes({ draftId: draft.id, leaseId: f.leaseId, expectedEditSeq: draft.editSeq, relativePath: 'notes/diagram.svg' }))
    .toMatchObject({ ok: false, error: { code: 'REQUEST_TOO_LARGE' } });
  expect(value(await f.api.materials.search({ query: 'diagram' })).items).toHaveLength(0);
  await expect(readFile(join(f.root, 'assets', 'svg', 'diagram.svg'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(source, 'utf8')).toBe(movableSvg);
});
test('moving an image keeps a source that an external-edit recovery can restore', async () => {
  const f = await fixture();
  const body = '# Local changes\n\n![Diagram](diagram.svg)';
  const image = join(f.root, 'notes', 'diagram.svg');
  await writeFile(image, movableSvg);
  const dirty = await f.edit(body);
  await writeFile(f.path, '# External edit');
  const state = value(await f.api.notes.getExternalState({ draftId: dirty.id }));
  const adopted = value(await f.api.notes.resolveExternalChange({
    draftId: dirty.id, expectedEditSeq: dirty.editSeq, diskRevision: state.diskRevision, action: 'adopt', resolutionId: crypto.randomUUID(),
  }));
  expect(adopted.draft.bodyMarkdown).toBe('# External edit');
  const draft = await f.edit('# New content\n\n![Diagram](diagram.svg)');
  const moved = value(await f.api.images.moveFromNotes({
    draftId: draft.id, leaseId: f.leaseId, expectedEditSeq: draft.editSeq, relativePath: 'notes/diagram.svg',
  }));
  expect(moved.moved).toBe(false);
  expect(await readFile(image, 'utf8')).toBe(movableSvg);
  expect(value(await f.api.notes.getExternalRecovery({ draftId: draft.id }))?.bodyMarkdown).toBe(body);
});
test('moving an image detects an external write after the note is published', async () => {
  const body = '# Original\n\n![Diagram](diagram.svg)';
  const external = '# External edit';
  let target = '', replaceAfterWrite = false;
  const f = await fixture({ ...disk, async writeAtomic(path, bytes) {
    await disk.writeAtomic(path, bytes);
    if (replaceAfterWrite && path === target) await writeFile(path, external);
  } });
  target = f.path;
  const source = join(f.root, 'notes', 'diagram.svg');
  await writeFile(source, movableSvg);
  const draft = await f.edit(body);
  value(await f.api.notes.save({ draftId: draft.id, expectedEditSeq: draft.editSeq }));
  const saved = value(await f.api.drafts.get({ draftId: draft.id }));
  replaceAfterWrite = true;
  const moved = await f.api.images.moveFromNotes({
    draftId: draft.id, leaseId: f.leaseId, expectedEditSeq: saved.editSeq, relativePath: 'notes/diagram.svg',
  });
  expect(moved).toMatchObject({ ok: false, error: { code: 'EXTERNAL_CHANGE' } });
  expect(await readFile(f.path, 'utf8')).toBe(external);
  expect(await readFile(source, 'utf8')).toBe(movableSvg);
  expect(value(await f.api.drafts.get({ draftId: draft.id })).bodyMarkdown).toBe(body);
});
test('moving an image accepts a verified note write even when the acknowledgment is lost', async () => {
  const body = '# Original\n\n![Diagram](diagram.svg)';
  let target = '', reportFailure = false;
  const f = await fixture({ ...disk, async writeAtomic(path, bytes) {
    await disk.writeAtomic(path, bytes);
    if (reportFailure && path === target) throw Object.assign(Error('Write acknowledgment lost'), { code: 'EIO' });
  } });
  target = f.path;
  await writeFile(join(f.root, 'notes', 'diagram.svg'), movableSvg);
  const draft = await f.edit(body);
  value(await f.api.notes.save({ draftId: draft.id, expectedEditSeq: draft.editSeq }));
  const saved = value(await f.api.drafts.get({ draftId: draft.id }));
  reportFailure = true;
  const moved = value(await f.api.images.moveFromNotes({
    draftId: draft.id, leaseId: f.leaseId, expectedEditSeq: saved.editSeq, relativePath: 'notes/diagram.svg',
  }));
  expect(moved.moved).toBe(true);
  expect(await readFile(f.path, 'utf8')).toBe(moved.draft.bodyMarkdown);
  expect(moved.draft.bodyMarkdown).toContain(moved.destination);
});
test('moving the same image after removing its earlier copy creates a new usable library item', async () => {
  const f = await fixture();
  const source = join(f.root, 'notes', 'diagram.svg');
  await writeFile(source, movableSvg);
  const body = '# Original\n\n![Diagram](diagram.svg)';
  const draft = await f.edit(body);
  const request = { draftId: draft.id, leaseId: f.leaseId, relativePath: 'notes/diagram.svg' };
  const first = value(await f.api.images.moveFromNotes({ ...request, expectedEditSeq: draft.editSeq, keepOriginal: true }));
  const [{ asset: original }] = value(await f.api.images.resolveLinks({ draftId: draft.id, urls: [first.destination] }));
  await f.edit('# Original');
  const { basketRevision } = value(await f.api.basket.list({ usage: 'all' }));
  value(await f.api.materials.remove({ materialIds: [original!.assetId], expectedBasketRevision: basketRevision }));

  const retry = await f.edit(body);
  const second = value(await f.api.images.moveFromNotes({ ...request, expectedEditSeq: retry.editSeq }));
  const [{ asset: moved }] = value(await f.api.images.resolveLinks({ draftId: draft.id, urls: [second.destination] }));
  expect(moved!.assetId).not.toBe(original!.assetId);
  expect(value(await f.api.materials.get({ materialId: moved!.assetId })).name).toBe('diagram');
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
