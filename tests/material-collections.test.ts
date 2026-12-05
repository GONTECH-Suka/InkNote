import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import Database from 'better-sqlite3';
import { expect, test, vi } from 'vitest';
import { openLibrary } from '../src/service/library';
import type { Result } from '../src/shared/contracts';
import { createCapture } from '../src/main/capture-session';
function value<T>(result: Result<T>): T { if (!result.ok) throw Error(result.error.code); return result.value; }

test('capture freezes an explicit collection at start while shortcuts remain ungrouped', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-material-capture-group-')), library = await openLibrary({ selectedRoot: root });
  try {
    const api = library.connect('capture'), group = value(await api.materialCollections.create({ name: '当前素材集' }));
    const bytes = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#fff' } }).png().toBuffer();
    const capture = createCapture({ freeze: async () => ({ bytes, width: 3, height: 2, source: {}, display: { id: 'test', bounds: { x: 0, y: 0, width: 3, height: 2 }, scaleFactor: 1, rotation: 0 } }), restore: async () => {}, isDisplayCurrent: () => true,
      discard: material => library.discardCaptured({ materialId: material.materialId }),
      publish: input => library.importCaptured({ ...input, bytes: Buffer.from(input.bytes) }) });
    const input = { trigger: 'workbench' as const, materialCollectionId: group.id }, session = value(await capture.begin(input)); input.materialCollectionId = randomUUID();
    const added = value(await capture.confirm({ captureSessionId: session.captureSessionId, selection: { x: 0, y: 0, width: 3, height: 2 } }));
    expect(value(await api.materials.get({ materialId: added.materialId })).collectionIds).toEqual([group.id]);
    value(await capture.cancel({ captureSessionId: session.captureSessionId }));
    const shortcut = value(await capture.begin({ trigger: 'shortcut', materialCollectionId: group.id }));
    const plain = value(await capture.confirm({ captureSessionId: shortcut.captureSessionId, selection: { x: 0, y: 0, width: 3, height: 2 } }));
    expect(value(await api.materials.get({ materialId: plain.materialId })).collectionIds).toEqual([]);
  } finally { library.close(); await rm(root, { recursive: true, force: true }); }
});

test('material collections support multiple memberships, independent names and persistence without changing the image', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-material-collections-')); let library = await openLibrary({ selectedRoot: root });
  try {
    const api = library.connect('first');
    const image = value(await library.importCaptured({ importId: randomUUID(), bytes: await sharp({ create: { width: 4, height: 3, channels: 3, background: '#fff' } }).png().toBuffer() }));
    const before = value(await api.materials.get({ materialId: image.materialId }));
    const course = value(await api.materialCollections.create({ name: ' 高数 ' }));
    const revision = value(await api.materialCollections.create({ name: '考前复习' }));
    value(await api.collections.create({ name: '高数' }));
    value(await api.materialCollections.updateMemberships({ materialIds: [before.id], changes: [{ collectionId: course.id, included: true }, { collectionId: revision.id, included: true }] }));
    expect(value(await api.materials.get({ materialId: before.id })).collectionIds).toEqual(expect.arrayContaining([course.id, revision.id]));
    value(await api.materialCollections.rename({ collectionId: course.id, name: '数学课堂' }));
    value(await api.materialCollections.remove({ collectionId: course.id }));
    expect(value(await api.materials.get({ materialId: before.id }))).toMatchObject({ collectionIds: [revision.id], editSeq: before.editSeq, originalAssetId: before.originalAssetId, name: before.name });
    library.close(); library = await openLibrary({ selectedRoot: root, expectedExisting: true });
    const next = library.connect('next');
    expect(value(await next.materialCollections.list({}))).toEqual([{ id: revision.id, name: '考前复习', materialCount: 1 }]);
    expect(value(await next.collections.list({}))).toEqual([expect.objectContaining({ name: '高数', noteCount: 0 })]);
    expect(value(await next.materials.get({ materialId: before.id })).collectionIds).toEqual([revision.id]);
  } finally { library.close(); await rm(root, { recursive: true, force: true }); }
});

test('new material inherits its explicit collection once and survives deletion of that collection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-material-import-group-')), library = await openLibrary({ selectedRoot: root });
  try {
    const api = library.connect('import'), course = value(await api.materialCollections.create({ name: '采集目标' })), other = value(await api.materialCollections.create({ name: '其他' }));
    const bytes = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#fff' } }).png().toBuffer(), importId = randomUUID();
    const added = value(await library.importCaptured({ importId, bytes, materialCollectionId: course.id }));
    expect(value(await api.materials.get({ materialId: added.materialId })).collectionIds).toEqual([course.id]);
    value(await library.importCaptured({ importId, bytes, materialCollectionId: other.id }));
    expect(value(await api.materials.get({ materialId: added.materialId })).collectionIds).toEqual([course.id]);
    value(await api.materialCollections.remove({ collectionId: course.id }));
    const afterDeletion = value(await library.importCaptured({ importId: randomUUID(), bytes, materialCollectionId: course.id }));
    expect(value(await api.materials.get({ materialId: afterDeletion.materialId })).collectionIds).toEqual([]);
    const ungrouped = value(await library.importCaptured({ importId: randomUUID(), bytes }));
    expect(value(await api.materials.get({ materialId: ungrouped.materialId })).collectionIds).toEqual([]);
  } finally { library.close(); await rm(root, { recursive: true, force: true }); }
});

test('material name, collection, capture date and usage intersect before newest-first pagination', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-material-search-')), library = await openLibrary({ selectedRoot: root }), clock = vi.spyOn(Date, 'now');
  try {
    const api = library.connect('search'), group = value(await api.materialCollections.create({ name: '课堂' }));
    const bytes = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#fff' } }).png().toBuffer();
    const ids: string[] = [];
    for (const time of [1000, 2000, 3000]) {
      clock.mockReturnValue(time); const image = value(await library.importCaptured({ importId: randomUUID(), bytes })); ids.push(image.materialId);
      const material = value(await api.materials.get({ materialId: image.materialId }));
      value(await api.materials.rename({ materialId: material.id, expectedName: material.name, name: `课堂_% ${time}` }));
    }
    value(await api.materialCollections.updateMemberships({ materialIds: ids.slice(1), changes: [{ collectionId: group.id, included: true }] }));
    const page = value(await api.materials.search({ query: '课堂_%', collectionId: group.id, createdFrom: 1000, createdBefore: 3000, usage: 'unused', limit: 1 }));
    expect(page.items.map(item => item.id)).toEqual([ids[1]]); expect(page.nextCursor).toBeUndefined();
    const first = value(await api.materials.search({ query: '课堂_%', limit: 1 })); expect(first.items[0].id).toBe(ids[2]);
    const second = value(await api.materials.search({ query: '课堂_%', limit: 1, cursor: first.nextCursor })); expect(second.items[0].id).toBe(ids[1]);
    expect(value(await api.materials.search({ uncollected: true })).items.map(item => item.id)).toEqual([ids[0]]);
    expect(value(await api.materials.search({ usage: 'used' })).items).toEqual([]);
    clock.mockReturnValue(9000); const latest = value(await api.materials.get({ materialId: ids[2] }));
    value(await api.materials.rename({ materialId: latest.id, expectedName: latest.name, name: '名称已更改' }));
    expect(value(await api.materials.search({ createdFrom: 3000, createdBefore: 4000 })).items[0].createdAt).toBe(3000);
  } finally { clock.mockRestore(); library.close(); await rm(root, { recursive: true, force: true }); }
});

test('collection changes validate atomically and touch only explicit memberships; deleting material updates counts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-material-group-safety-')), library = await openLibrary({ selectedRoot: root });
  try {
    const api = library.connect('test'), a = value(await api.materialCollections.create({ name: 'A' })), b = value(await api.materialCollections.create({ name: 'B' }));
    const bytes = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#fff' } }).png().toBuffer();
    const first = value(await library.importCaptured({ importId: randomUUID(), bytes, materialCollectionId: a.id }));
    const second = value(await library.importCaptured({ importId: randomUUID(), bytes, materialCollectionId: b.id }));
    for (const name of ['', '  ', '\n', 'x'.repeat(81)]) expect(await api.materialCollections.create({ name })).toMatchObject({ ok: false, error: { code: 'INVALID_MATERIAL_COLLECTION_NAME' } });
    expect(await api.materialCollections.create({ name: ' A ' })).toMatchObject({ ok: false, error: { code: 'MATERIAL_COLLECTION_NAME_EXISTS' } });
    expect(await api.materialCollections.updateMemberships({ materialIds: [first.materialId, randomUUID()], changes: [{ collectionId: b.id, included: true }] })).toMatchObject({ ok: false });
    expect(value(await api.materials.get({ materialId: first.materialId })).collectionIds).toEqual([a.id]);
    value(await api.materialCollections.updateMemberships({ materialIds: [first.materialId, second.materialId], changes: [{ collectionId: a.id, included: true }] }));
    expect(value(await api.materials.get({ materialId: second.materialId })).collectionIds).toEqual(expect.arrayContaining([a.id, b.id]));
    value(await api.materialCollections.updateMemberships({ materialIds: [first.materialId, second.materialId], changes: [{ collectionId: a.id, included: false }] }));
    expect(value(await api.materials.get({ materialId: second.materialId })).collectionIds).toEqual([b.id]);
    const page = value(await api.materials.search({}));
    value(await api.materials.remove({ materialIds: [second.materialId], expectedBasketRevision: page.basketRevision }));
    expect(value(await api.materialCollections.list({})).find(group => group.id === b.id)?.materialCount).toBe(0);
    expect(value(await api.materials.search({ collectionId: b.id })).items).toEqual([]);
  } finally { library.close(); await rm(root, { recursive: true, force: true }); }
});

test('version-nine migration preserves material names, annotations, saved references and image files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-material-groups-migrate-')); let library = await openLibrary({ selectedRoot: root });
  try {
    const api = library.connect('old'), image = value(await library.importCaptured({ importId: randomUUID(), bytes: await sharp({ create: { width: 3, height: 2, channels: 3, background: '#fff' } }).png().toBuffer() }));
    const beforeName = value(await api.materials.get({ materialId: image.materialId }));
    value(await api.materials.rename({ materialId: image.materialId, expectedName: beforeName.name, name: '已有名称' }));
    value(await api.materials.updateAnnotations({ materialId: image.materialId, expectedEditSeq: 0, source: {}, annotations: { schemaVersion: 1, crops: [], items: [{ id: randomUUID(), kind: 'question', text: '保留问题' }] } }));
    const draft = value(await api.drafts.open({ intent: 'create' })), editor = value(await api.drafts.acquireEditor({ draftId: draft.id }));
    value(await api.drafts.save({ draftId: draft.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: `# 保留笔记\n\n![图片](../assets/${image.asset.assetId}.png)`, attachmentAssetIds: [] } }));
    const saved = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 1 }));
    const before = value(await api.materials.get({ materialId: image.materialId })), note = value(await api.notes.read({ noteId: saved.noteId! })); library.close();
    const db = new Database(join(root, 'library.sqlite')); db.exec('DROP TABLE material_organizations; DROP TABLE pending_captures; ALTER TABLE note_deletions DROP COLUMN expected_hash; DROP TABLE external_edits; DROP TABLE note_files; DROP TABLE material_collection_memberships; DROP TABLE material_collections; DROP INDEX materials_created_order; PRAGMA user_version=9;'); db.close();
    library = await openLibrary({ selectedRoot: root, expectedExisting: true }); const next = library.connect('new');
    expect(value(await next.materials.get({ materialId: image.materialId }))).toEqual(before);
    expect(value(await next.notes.read({ noteId: note.id }))).toEqual(note);
    expect(value(await next.materialCollections.list({}))).toEqual([]);
    expect(value(await library.inspectAsset({ assetId: image.asset.assetId })).availability).toBe('ready');
  } finally { library.close(); await rm(root, { recursive: true, force: true }); }
});
