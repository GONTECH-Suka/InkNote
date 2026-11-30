import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { expect, test } from 'vitest';
import { openLibrary } from '../src/service/library';
import { disk } from '../src/service/storage/files';
import type { Result } from '../src/shared/contracts';
function value<T>(result: Result<T>): T { if (!result.ok) throw Error(result.error.code); return result.value; }
test('failed image cleanup is reported and retried after reopening the library', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-cleanup-retry-'));
  let library = await openLibrary({ selectedRoot: root, fileSystem: { ...disk, async remove() { throw Error('locked image'); } } });
  try {
    const api = library.connect('window');
    const image = value(await library.importCaptured({ importId: randomUUID(), bytes: await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer() }));
    const page = value(await api.basket.list({ usage: 'all' }));
    expect(value(await api.materials.remove({ materialIds: [image.materialId], expectedBasketRevision: page.basketRevision }))).toMatchObject({ removed: 1, pendingCount: 1 });
    expect(value(await api.basket.list({ usage: 'all' })).items).toEqual([]);
    expect((await library.readAsset({ assetId: image.asset.assetId })).ok).toBe(true);
    library.close(); library = await openLibrary({ selectedRoot: root });
    await expect(stat(join(root, 'assets', `${image.asset.assetId}.png`))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(value(await library.connect('reopened').basket.list({ usage: 'all' })).items).toEqual([]);
  } finally { library.close(); await rm(root, { recursive: true, force: true }); }
});
test('material usage comes from saved note image references and lists all materials regardless of old basket states', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-catalog-')); const library = await openLibrary({ selectedRoot: root }); const api = library.connect('window');
  try {
    const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer();
    const first = value(await library.importCaptured({ importId: randomUUID(), bytes }));
    const second = value(await library.importCaptured({ importId: randomUUID(), bytes }));
    const file = value(await api.drafts.open({ intent: 'create' })); const editor = value(await api.drafts.acquireEditor({ draftId: file.id }));
    value(await api.drafts.save({ draftId: file.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: '# 图片笔记', attachmentAssetIds: [first.asset.assetId] } }));
    expect(value(await api.materials.get({ materialId: first.materialId }))).toMatchObject({ used: false });
    value(await api.notes.save({ draftId: file.id, expectedEditSeq: 1 }));
    expect(value(await api.basket.list({ usage: 'used' })).items.map(item => item.id)).toEqual([first.materialId]);
    expect(value(await api.basket.list({ usage: 'unused' })).items.map(item => item.id)).toEqual([second.materialId]);
    const current = value(await api.drafts.get({ draftId: file.id }));
    value(await api.drafts.save({ draftId: file.id, leaseId: editor.leaseId, editSeq: current.editSeq + 1, content: { bodyMarkdown: '# 已移除图片', attachmentAssetIds: [] } }));
    value(await api.notes.save({ draftId: file.id, expectedEditSeq: current.editSeq + 1 }));
    expect(value(await api.basket.list({ usage: 'unused' })).items).toHaveLength(2);
  } finally { library.close(); await rm(root, { recursive: true, force: true }); }
});

test('a crop marks its original material used until the last referencing note is deleted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-crop-usage-')); const library = await openLibrary({ selectedRoot: root }); const api = library.connect('window');
  try {
    const image = value(await library.importCaptured({ importId: randomUUID(), bytes: await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer() }));
    const cropId = randomUUID();
    value(await api.materials.updateAnnotations({ materialId: image.materialId, expectedEditSeq: 0, source: {}, annotations: { schemaVersion: 1, items: [], crops: [{ cropId, rect: { x: 0, y: 0, width: 1, height: 1 } }] } }));
    const output = value(await api.images.prepareOutput({ spec: { materialId: image.materialId, editSeq: 1, range: { cropId }, includeAnnotations: false } }));
    if (output.kind !== 'ready') throw Error('expected crop');
    const ids = [];
    for (let i = 0; i < 2; i++) {
      const file = value(await api.drafts.open({ intent: 'create' })), editor = value(await api.drafts.acquireEditor({ draftId: file.id }));
      value(await api.drafts.save({ draftId: file.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: '# 裁剪笔记', attachmentAssetIds: [output.asset.assetId] } }));
      ids.push(value(await api.notes.save({ draftId: file.id, expectedEditSeq: 1 })).noteId!);
    }
    for (const [index, id] of ids.entries()) {
      expect(value(await api.materials.get({ materialId: image.materialId })).used).toBe(true);
      const note = value(await api.notes.read({ noteId: id })); value(await api.notes.remove({ noteId: id, expectedUpdatedAt: note.updatedAt }));
      expect(value(await api.materials.get({ materialId: image.materialId })).used).toBe(index === 0);
    }
    const page = value(await api.basket.list({ usage: 'all' })); value(await api.materials.remove({ materialIds: [image.materialId], expectedBasketRevision: page.basketRevision }));
    expect(value(await api.basket.list({ usage: 'all' })).items).toEqual([]);
  } finally { library.close(); await rm(root, { recursive: true, force: true }); }
});

test('referenced materials cannot be deleted, while unused materials can be deleted without breaking open-file resources', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-material-delete-')); let library = await openLibrary({ selectedRoot: root });
  try {
    const api = library.connect('window'); const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer();
    const images = [];
    for (let i = 0; i < 3; i++) images.push(value(await library.importCaptured({ importId: randomUUID(), bytes })));
    const file = value(await api.drafts.open({ intent: 'create' })); const editor = value(await api.drafts.acquireEditor({ draftId: file.id }));
    value(await api.drafts.save({ draftId: file.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: '# 保留笔记', attachmentAssetIds: [images[0].asset.assetId] } }));
    const saved = value(await api.notes.save({ draftId: file.id, expectedEditSeq: 1 }));
    const page = value(await api.basket.list({ usage: 'all' }));
    expect(await api.materials.remove({ materialIds: images.map(image => image.materialId), expectedBasketRevision: page.basketRevision })).toMatchObject({ ok: false, error: { code: 'MATERIAL_IN_USE' } });
    value(await api.materials.remove({ materialIds: images.slice(1).map(image => image.materialId), expectedBasketRevision: page.basketRevision, retainedAssetIds: [images[2].asset.assetId] }));
    expect(value(await api.basket.list({ usage: 'all' })).items.map(item => item.id)).toEqual([images[0].materialId]);
    expect((await library.readAsset({ assetId: images[0].asset.assetId })).ok).toBe(true);
    expect((await library.readAsset({ assetId: images[2].asset.assetId })).ok).toBe(true);
    await expect(stat(join(root, 'assets', `${images[1].asset.assetId}.png`))).rejects.toMatchObject({ code: 'ENOENT' });
    library.close(); library = await openLibrary({ selectedRoot: root });
    expect(value(await library.connect('reopened').basket.list({ usage: 'all' })).items.map(item => item.id)).toEqual([images[0].materialId]);
    expect(value(await library.connect('reopened').notes.read({ noteId: saved.noteId! })).images[0].availability).toBe('ready');
  } finally { library.close(); await rm(root, { recursive: true, force: true }); }
});
