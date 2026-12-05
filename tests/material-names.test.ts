import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import Database from 'better-sqlite3';
import { expect, test, vi } from 'vitest';
import { openLibrary } from '../src/service/library';
import type { Result } from '../src/shared/contracts';
const value = <T,>(result: Result<T>): T => { if (!result.ok) throw Error(result.error.code); return result.value; };

test('material names persist across reopening without changing the image or annotation revision', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-material-name-'));
  let library = await openLibrary({ selectedRoot: root });
  try {
    const api = library.connect('first');
    const image = value(await library.importCaptured({ importId: randomUUID(), bytes: await sharp({ create: { width: 4, height: 3, channels: 3, background: '#fff' } }).png().toBuffer() }));
    const before = value(await api.materials.get({ materialId: image.materialId }));
    expect(before.name).toMatch(/^Screenshot \d{4}-\d{2}-\d{2} \d{2}-\d{2}-\d{2}$/);
    const renamed = value(await api.materials.rename({ materialId: before.id, name: '  数学课 · 导数图解  ', expectedName: before.name }));
    expect(renamed.name).toBe('数学课 · 导数图解');
    expect(renamed).toMatchObject({ originalAssetId: before.originalAssetId, editSeq: before.editSeq, stateSeq: before.stateSeq, annotations: before.annotations });
    library.close(); library = await openLibrary({ selectedRoot: root, expectedExisting: true });
    const next = library.connect('next');
    expect(value(await next.materials.get({ materialId: before.id })).name).toBe('数学课 · 导数图解');
    expect(value(await next.basket.list({ usage: 'all' })).items[0].name).toBe('数学课 · 导数图解');
    expect(value(await library.inspectAsset({ assetId: before.originalAssetId })).availability).toBe('ready');
  } finally { library.close(); await rm(root, { recursive: true, force: true }); }
});

test('default names describe capture time and clipboard origin and survive idempotent import', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-material-default-name-')), library = await openLibrary({ selectedRoot: root });
  const clock = vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 11, 3, 14, 30, 25).getTime());
  try {
    const api = library.connect('test'), bytes = await sharp({ create: { width: 4, height: 3, channels: 3, background: '#fff' } }).png().toBuffer();
    const image = value(await library.importCaptured({ importId: randomUUID(), bytes }));
    expect(value(await api.materials.get({ materialId: image.materialId })).name).toBe('Screenshot 2026-12-03 14-30-25');
    const pasted = value(await library.importCaptured({ importId: randomUUID(), bytes, importKind: 'clipboard' }));
    expect(value(await api.materials.get({ materialId: pasted.materialId })).name).toBe('Clipboard Image 2026-12-03 14-30-25');
    clock.mockReturnValue(new Date(2026, 11, 4).getTime());
    value(await library.importCaptured({ importId: image.materialId, bytes }));
    expect(value(await api.materials.get({ materialId: image.materialId })).name).toBe('Screenshot 2026-12-03 14-30-25');
  } finally { clock.mockRestore(); library.close(); await rm(root, { recursive: true, force: true }); }
});

test('invalid names and stale renames do not overwrite the material name', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-material-name-validate-')), library = await openLibrary({ selectedRoot: root });
  try {
    const api = library.connect('first');
    const bytes = await sharp({ create: { width: 4, height: 3, channels: 3, background: '#fff' } }).png().toBuffer();
    const first = value(await library.importCaptured({ importId: randomUUID(), bytes }));
    const original = value(await api.materials.get({ materialId: first.materialId }));
    const basket = value(await api.basket.list({ usage: 'all' }));
    value(await api.basket.update({ action: 'include', materialIds: [original.id], expectedBasketRevision: basket.basketRevision }));
    expect(value(await api.materials.get({ materialId: original.id })).name).toBe(original.name);
    for (const name of ['', '  ', 'x'.repeat(81), '两行\n名称', '两段\u2028名称', '控制\u0000字符']) {
      expect(await api.materials.rename({ materialId: original.id, name, expectedName: original.name })).toMatchObject({ ok: false, error: { code: 'INVALID_MATERIAL_NAME' } });
    }
    expect(value(await api.materials.get({ materialId: original.id })).name).toBe(original.name);
    value(await api.materials.rename({ materialId: original.id, name: '课程资料', expectedName: original.name }));
    expect(await library.connect('other').materials.rename({ materialId: original.id, name: '过期修改', expectedName: original.name })).toMatchObject({ ok: false, error: { code: 'MATERIAL_NAME_CHANGED' } });
    expect(value(await api.materials.rename({ materialId: original.id, name: '课程资料', expectedName: original.name })).name).toBe('课程资料');
    const second = value(await library.importCaptured({ importId: randomUUID(), bytes })), other = value(await api.materials.get({ materialId: second.materialId }));
    expect(value(await api.materials.rename({ materialId: other.id, name: '课程资料', expectedName: other.name })).name).toBe('课程资料');
  } finally { library.close(); await rm(root, { recursive: true, force: true }); }
});

test('upgrading a version-eight library keeps material annotations, note references and images', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-material-name-migrate-')); let library = await openLibrary({ selectedRoot: root });
  try {
    const api = library.connect('old'), image = value(await library.importCaptured({ importId: randomUUID(), bytes: await sharp({ create: { width: 4, height: 3, channels: 3, background: '#fff' } }).png().toBuffer() }));
    const imported = value(await api.materials.get({ materialId: image.materialId })); value(await api.materials.rename({ materialId: imported.id, expectedName: imported.name, name: '图片素材 1' }));
    value(await api.materials.updateAnnotations({ materialId: image.materialId, expectedEditSeq: 0, source: {}, annotations: { schemaVersion: 1, crops: [], items: [{ id: randomUUID(), kind: 'question', text: '升级后保留问题' }] } }));
    const draft = value(await api.drafts.open({ intent: 'create' })), editor = value(await api.drafts.acquireEditor({ draftId: draft.id }));
    value(await api.drafts.save({ draftId: draft.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: `# 旧笔记\n\n![图片](../assets/${image.asset.assetId}.png)`, attachmentAssetIds: [] } }));
    const saved = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 1 })), before = value(await api.materials.get({ materialId: image.materialId }));
    const note = value(await api.notes.read({ noteId: saved.noteId! })); library.close();
    const old = new Database(join(root, 'library.sqlite')); old.exec('DROP TABLE material_organizations; DROP TABLE pending_captures; ALTER TABLE note_deletions DROP COLUMN expected_hash; DROP TABLE external_edits; DROP TABLE note_files; DROP TABLE material_collection_memberships; DROP TABLE material_collections; DROP INDEX materials_created_order; ALTER TABLE materials DROP COLUMN name; PRAGMA user_version=8;'); old.close();
    library = await openLibrary({ selectedRoot: root, expectedExisting: true }); const next = library.connect('new');
    expect(value(await next.materials.get({ materialId: before.id }))).toEqual(before);
    expect(value(await next.notes.read({ noteId: note.id }))).toEqual(note);
    expect(value(await library.inspectAsset({ assetId: image.asset.assetId })).availability).toBe('ready');
    expect(value(await next.materials.rename({ materialId: before.id, expectedName: before.name, name: '旧素材的新名称' })).name).toBe('旧素材的新名称');
  } finally { library.close(); await rm(root, { recursive: true, force: true }); }
});
