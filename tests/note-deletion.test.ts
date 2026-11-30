import { mkdtemp, readdir, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { expect, test, vi } from 'vitest';
import { openLibrary } from '../src/service/library';
import type { Result } from '../src/shared/contracts';
import { disk } from '../src/service/storage/files';

function value<T>(result: Result<T>): T { if (!result.ok) throw new Error(result.error.code); return result.value; }
test('deleting a note removes its Markdown and edit drafts across restart while preserving shared images and other notes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-delete-')); let library = await openLibrary({ selectedRoot: root });
  try {
    const api = library.connect('window');
    const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#ffffff' } }).png().toBuffer();
    const image = value(await library.importCaptured({ importId: randomUUID(), bytes }));
    const saved = [];
    for (const title of ['要删除的笔记', '另一篇笔记']) {
      const draft = value(await api.drafts.open({ intent: 'create' }));
      const editor = value(await api.drafts.acquireEditor({ draftId: draft.id }));
      value(await api.drafts.save({ draftId: draft.id, leaseId: editor.leaseId, editSeq: 1,
        content: { bodyMarkdown: `# ${title}\n\n![图片](../assets/${image.asset.assetId}.png)`, attachmentAssetIds: [] } }));
      const note = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 1 }));
      saved.push({ noteId: note.noteId!, draftId: draft.id });
    }
    const note = value(await api.notes.read({ noteId: saved[0].noteId }));
    expect(value(await api.notes.remove({ noteId: note.id, expectedUpdatedAt: note.updatedAt }))).toMatchObject({ noteId: note.id });
    expect(await api.notes.read({ noteId: note.id })).toMatchObject({ ok: false, error: { code: 'NOTE_NOT_FOUND' } });
    expect(await api.drafts.resume({ draftId: saved[0].draftId })).toMatchObject({ ok: false });
    expect(await api.notes.save({ draftId: saved[0].draftId, expectedEditSeq: 2 })).toMatchObject({ ok: false });
    expect((await readdir(join(root, 'notes'))).filter(name => name.endsWith('.md'))).toHaveLength(1);
    library.close(); library = await openLibrary({ selectedRoot: root });
    const fresh = library.connect('fresh');
    expect(value(await fresh.notes.search({ query: '' })).items.map(item => item.id)).toEqual([saved[1].noteId]);
    expect(Buffer.from(value(await library.readAsset({ assetId: image.asset.assetId })).bytes)).toEqual(bytes);
    expect(value(await fresh.notes.read({ noteId: saved[1].noteId })).bodyMarkdown).toContain('另一篇笔记');
  } finally { library.close(); await rm(root, { recursive: true, force: true }); }
});

test('a deletion interrupted after removing Markdown finishes on restart instead of bringing the note back', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-delete-recover-'));
  let release!: () => void; let removed!: () => void;
  const onRemoved = new Promise<void>(resolve => { removed = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  let library = await openLibrary({ selectedRoot: root, fileSystem: { ...disk, async remove(path) { await unlink(path); removed(); await hold; } } });
  try {
    const api = library.connect('window'); const draft = value(await api.drafts.open({ intent: 'create' }));
    value(await api.drafts.acquireEditor({ draftId: draft.id }));
    const saved = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 0 }));
    const note = value(await api.notes.read({ noteId: saved.noteId! }));
    const deleting = api.notes.remove({ noteId: note.id, expectedUpdatedAt: note.updatedAt });
    await onRemoved; library.close(); release(); await deleting;
    library = await openLibrary({ selectedRoot: root });
    expect(value(await library.connect('fresh').notes.search({ query: '' })).items).toEqual([]);
  } finally { release(); library.close(); await rm(root, { recursive: true, force: true }); }
});

test('an older delete confirmation cannot remove a note saved again within the same clock tick', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-delete-stale-')); const library = await openLibrary({ selectedRoot: root });
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(1_700_000_000_000);
  try {
    const api = library.connect('window'); const draft = value(await api.drafts.open({ intent: 'create' }));
    const editor = value(await api.drafts.acquireEditor({ draftId: draft.id }));
    const saved = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 0 }));
    const before = value(await api.notes.read({ noteId: saved.noteId! }));
    value(await api.drafts.save({ draftId: draft.id, leaseId: editor.leaseId, editSeq: 2, content: { bodyMarkdown: '# 更新后的笔记', attachmentAssetIds: [] } }));
    value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 2 }));
    expect(await api.notes.remove({ noteId: before.id, expectedUpdatedAt: before.updatedAt })).toMatchObject({ ok: false, error: { code: 'NOTE_CHANGED' } });
    expect(value(await api.notes.read({ noteId: before.id })).bodyMarkdown).toBe('# 更新后的笔记');
  } finally { vi.useRealTimers(); library.close(); await rm(root, { recursive: true, force: true }); }
});

test('a foreign editor and an unfinished save block deletion, and a file removal failure leaves the note editable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-delete-guard-'));
  let blockSave = false; let blockDelete = true;
  const library = await openLibrary({ selectedRoot: root, fileSystem: { ...disk,
    async writeAtomic(path, bytes) { if (blockSave && !path.includes('.staging')) throw Error('locked note'); await disk.writeAtomic(path, bytes); },
    async remove(path) { if (blockDelete) throw Error('file removal denied'); await unlink(path); },
  } });
  try {
    const api = library.connect('owner'); const foreign = library.connect('other');
    const draft = value(await api.drafts.open({ intent: 'create' })); const editor = value(await api.drafts.acquireEditor({ draftId: draft.id }));
    const saved = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 0 }));
    const note = value(await api.notes.read({ noteId: saved.noteId! }));
    const input = { noteId: note.id, expectedUpdatedAt: note.updatedAt };
    expect(await foreign.notes.remove(input)).toMatchObject({ ok: false, error: { code: 'NOTE_IN_USE' } });
    expect(await api.notes.remove(input)).toMatchObject({ ok: false, error: { code: 'NOTE_DELETE_FAILED' } });
    expect((await api.notes.read({ noteId: note.id })).ok).toBe(true);
    value(await api.drafts.save({ draftId: draft.id, leaseId: editor.leaseId, editSeq: 2, content: { bodyMarkdown: '# 修改仍可保留', attachmentAssetIds: [] } }));
    blockSave = true;
    expect(value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 2 })).state).toBe('pendingRecovery');
    expect(await api.notes.remove(input)).toMatchObject({ ok: false, error: { code: 'NOTE_SAVE_PENDING' } });
    blockSave = false; blockDelete = false;
  } finally { library.close(); await rm(root, { recursive: true, force: true }); }
});
