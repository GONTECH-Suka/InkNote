import { mkdtemp, mkdir, readdir, readFile, realpath, rename, rmdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { openLibrary, type Library } from '../src/service/library';
import type { Result } from '../src/shared/contracts';
import { disk } from '../src/service/storage/files';
import { importWorkspaceBackup } from '../src/service/storage/backup';
import { createHash, randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import sharp from 'sharp';
import Database from 'better-sqlite3';
import { generationFixture } from './support/generation-fixture';
import { sourceDocument } from '../src/shared/composition';

test('a save refuses a replaced workspace path and retries in the reopened original workspace', async () => {
  const { a, folder, dataRoot } = await fixture();
  const moved = join(folder, 'moved-during-save');
  let moveOnStage = false;
  const library = await openLibrary({ selectedRoot: a, dataRoot, fileSystem: { ...disk, async writeAtomic(path, bytes) {
    await disk.writeAtomic(path, bytes);
    if (moveOnStage && path.includes(join('.staging', 'save'))) {
      moveOnStage = false;
      await rename(a, moved);
      await mkdir(a);
    }
  } } });
  cleanups.push(async () => library.close());
  const api = library.connect('window'), body = '# Save on the correct drive';
  const draft = value(await api.drafts.open({ intent: 'create' }));
  const editor = value(await api.drafts.acquireEditor({ draftId: draft.id }));
  value(await api.drafts.save({ draftId: draft.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: body, attachmentAssetIds: [] } }));
  moveOnStage = true;
  const pending = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 1 }));
  expect(pending).toMatchObject({ state: 'pendingRecovery', errorCode: 'WORKSPACE_DISCONNECTED' });
  expect(await readdir(a)).toEqual([]);
  library.close();
  const reopened = (await open(moved, dataRoot)).connect('reopened');
  value(await reopened.drafts.acquireEditor({ draftId: draft.id }));
  const saved = value(await reopened.notes.recover({ operationId: pending.operationId, expectedAttempt: pending.attemptNo, action: 'retry' }));
  expect(saved.state).toBe('applied');
  expect(value(await reopened.notes.read({ noteId: saved.noteId! })).bodyMarkdown).toBe(body);
  expect(await readdir(a)).toEqual([]);
});

test('a workspace remains backupable after its empty assets directory is removed', async () => {
  const { a, b, folder, dataRoot } = await fixture(), library = await open(a, dataRoot);
  const noteId = await save(library, '# Retained note');
  await rmdir(join(a, 'assets'));
  const destination = join(folder, 'retained.inknote');
  value(await library.backup({ destination }));
  expect(await readdir(a)).not.toContain('assets');
  await importWorkspaceBackup({ source: destination, targetRoot: b, dataRoot });
  expect(value(await (await open(b, dataRoot)).connect('restored').notes.read({ noteId })).bodyMarkdown).toBe('# Retained note');
});

test('a backup with a large workspace asset can be restored byte for byte', async () => {
  const { a, b, dataRoot, folder } = await fixture(), library = await open(a, dataRoot);
  const source = join(folder, 'large-asset.inknote'), name = 'large-local-image.bmp';
  const width = 4_480, height = 3_920, pixels = width * height * 3;
  const image = Buffer.alloc(pixels + 54);
  image.write('BM'); image.writeUInt32LE(image.length, 2); image.writeUInt32LE(54, 10);
  image.writeUInt32LE(40, 14); image.writeUInt32LE(width, 18); image.writeUInt32LE(height, 22);
  image.writeUInt16LE(1, 26); image.writeUInt16LE(24, 28); image.writeUInt32LE(pixels, 34);
  image[image.length - 1] = 255;
  await writeFile(join(a, 'assets', name), image);
  value(await library.backup({ destination: source }));
  await importWorkspaceBackup({ source, targetRoot: b, dataRoot });
  expect((await readFile(join(b, 'assets', name))).equals(image)).toBe(true);
}, 15_000);

test('a previous schema-ten backup imports after adding external editing metadata', async () => {
  const { a, b, dataRoot, folder } = await fixture(), library = await open(a, dataRoot);
  const noteId = await save(library, '# Older backup');
  const source = join(folder, 'old-format.inknote'); value(await library.backup({ destination: source }));
  const records = gunzipSync(await readFile(source)).toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line));
  records[0].version = 1;
  records[0].schemaVersion = 10;
  const name = (await readdir(join(a, 'notes')))[0], ref = `notes/${name}`, bytes = await readFile(join(a, ref));
  const legacyFile = { type: 'file', ref, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.toString('base64') };
  const metadata = records.filter(row => row.type === 'header' || row.type === 'row' && !['external_edits','note_files'].includes(row.table));
  const body = [...metadata, legacyFile].map(row => `${JSON.stringify(row)}\n`).join('');
  await writeFile(source, gzipSync(body + JSON.stringify({ type: 'end', sha256: createHash('sha256').update(body).digest('hex') }) + '\n'));
  await importWorkspaceBackup({ source, targetRoot: b, dataRoot });
  expect(value(await (await open(b, dataRoot, true)).connect('read').notes.read({ noteId })).bodyMarkdown).toBe('# Older backup');
});
test('restoring a backup preserves modification dates when the files are reconciled', async () => {
  const { a, b, dataRoot, folder } = await fixture(), library = await open(a, dataRoot);
  const noteId = await save(library, '# Timestamp');
  const name = (await readdir(join(a, 'notes')))[0], time = 1_700_000_000;
  await utimes(join(a, 'notes', name), time, time);
  const source = join(folder, 'dated.inknote'); value(await library.backup({ destination: source }));
  await importWorkspaceBackup({ source, targetRoot: b, dataRoot });
  const restored = await open(b, dataRoot, true);
  value(await restored.reconcileNotes());
  expect(value(await restored.connect('read').notes.read({ noteId })).updatedAt).toBe(time * 1000);
});
test('backup restores an adopted external note larger than the editor input limit', async () => {
  const { a, b, dataRoot, folder } = await fixture(), library = await open(a, dataRoot), api = library.connect('window');
  const noteId = await save(library, '# Long note');
  const draft = value(await api.drafts.open({ intent: 'edit', noteId }));
  value(await api.drafts.acquireEditor({ draftId: draft.id }));
  const ref = join('notes', (await readdir(join(a, 'notes')))[0]);
  const body = '# Long note\n\n' + 'word '.repeat(400_001);
  await writeFile(join(a, ref), body);
  const state = value(await api.notes.getExternalState({ draftId: draft.id }));
  value(await api.notes.resolveExternalChange({ draftId: draft.id, expectedEditSeq: draft.editSeq, diskRevision: state.diskRevision, resolutionId: randomUUID(), action: 'adopt' }));
  const source = join(folder, 'long-note.inknote');
  value(await library.backup({ destination: source }));
  await importWorkspaceBackup({ source, targetRoot: b, dataRoot });
  expect((await readFile(join(b, ref), 'utf8')) === body).toBe(true);
}, 15_000);
test('malformed recovery metadata is rejected even with valid archive checksums', async () => {
  const { a, b, dataRoot, folder } = await fixture(), library = await open(a, dataRoot), api = library.connect('window');
  const noteId = await save(library, '# Recovery source');
  const draft = value(await api.drafts.open({ intent: 'edit', noteId })); value(await api.drafts.acquireEditor({ draftId: draft.id }));
  const path = join(a, 'notes', (await readdir(join(a, 'notes')))[0]); await writeFile(path, '# Agent');
  const state = value(await api.notes.getExternalState({ draftId: draft.id }));
  value(await api.notes.resolveExternalChange({ draftId: draft.id, expectedEditSeq: draft.editSeq, diskRevision: state.diskRevision, resolutionId: randomUUID(), action: 'adopt' }));
  const source = join(folder, 'bad-recovery.inknote'); value(await library.backup({ destination: source }));
  const records = gunzipSync(await readFile(source)).toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line));
  const row = records.find(row => row.table === 'external_edits' && row.row.resolution_json);
  const journal = JSON.parse(row.row.resolution_json); journal.before.attachmentAssetIds = {}; row.row.resolution_json = JSON.stringify(journal);
  const body = records.slice(0, -1).map(row => `${JSON.stringify(row)}\n`).join('');
  await writeFile(source, gzipSync(body + JSON.stringify({ type: 'end', sha256: createHash('sha256').update(body).digest('hex') }) + '\n'));
  await expect(importWorkspaceBackup({ source, targetRoot: b, dataRoot })).rejects.toThrow('BACKUP_INVALID');
  expect(await readdir(b)).toEqual([]);
});

const value = <T>(r: Result<T>): T => { if (!r.ok) throw Error(r.error.code); return r.value; };
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function fixture() {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-central-'));
  cleanups.push(() => rm(folder, { recursive: true, force: true }));
  const dataRoot = join(folder, 'app-data'), a = join(folder, '工作区甲'), b = join(folder, '工作区乙');
  await mkdir(a); await mkdir(b);
  return { folder, dataRoot, a, b };
}
async function open(selectedRoot: string, dataRoot: string, expectedExisting = false) {
  const library = await openLibrary({ selectedRoot, dataRoot, expectedExisting });
  cleanups.push(async () => library.close()); return library;
}
async function save(library: Library, text: string) {
  const api = library.connect('window'), draft = value(await api.drafts.open({ intent: 'create' }));
  const lease = value(await api.drafts.acquireEditor({ draftId: draft.id }));
  value(await api.drafts.save({ draftId: draft.id, leaseId: lease.leaseId, editSeq: 1,
    content: { bodyMarkdown: text, attachmentAssetIds: [] } }));
  return value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 1 })).noteId!;
}

test('two workspaces share one database, keep their content isolated and reopen without workspace caches', async () => {
  const { a, b, dataRoot } = await fixture();
  const first = await open(a, dataRoot), second = await open(b, dataRoot);
  const noteId = await save(first, '# 工作区甲的笔记');
  await save(second, '# 工作区乙的笔记');
  expect(value(await first.connect('read').notes.search({ query: '' })).items.map(n => n.title)).toEqual(['工作区甲的笔记']);
  expect(value(await second.connect('read').notes.search({ query: '' })).items.map(n => n.title)).toEqual(['工作区乙的笔记']);
  expect(await second.connect('read').notes.read({ noteId })).toMatchObject({ ok: false, error: { code: 'NOTE_NOT_FOUND' } });
  first.close(); second.close();
  const reopened = await open(a, dataRoot, true);
  expect(value(await reopened.connect('read').notes.read({ noteId })).bodyMarkdown).toBe('# 工作区甲的笔记');
  for (const root of [a, b]) for (const name of ['library.sqlite', 'cache', '.staging']) expect(await readdir(root)).not.toContain(name);
  expect((await readdir(dataRoot)).filter(name => name.endsWith('.sqlite'))).toEqual(['library.sqlite']);
});

test('opening a moved directory keeps note and collection identity, while the old path fails without erasing data', async () => {
  const { a, b, folder, dataRoot } = await fixture();
  const original = await open(a, dataRoot);
  const noteId = await save(original, '# 移动后保留');
  const api = original.connect('window');
  const collection = value(await api.collections.create({ name: '学习笔记' }));
  value(await api.collections.updateMemberships({ noteIds: [noteId], changes: [{ collectionId: collection.id, included: true }] }));
  original.close();
  const moved = join(folder, '新位置'); await rename(a, moved);
  await expect(open(a, dataRoot, true)).rejects.toMatchObject({ code: 'ENOENT' });
  const reopened = await open(moved, dataRoot);
  expect(value(await reopened.connect('read').notes.read({ noteId })).bodyMarkdown).toBe('# 移动后保留');
  expect(value(await reopened.connect('read').collections.list({}))).toEqual([{ ...collection, noteCount: 1 }]);
  const other = await open(b, dataRoot);
  expect(value(await other.connect('read').collections.list({}))).toEqual([]);
});

test('import into an empty path registered to a moved workspace leaves the target empty', async () => {
  const { a, b, folder, dataRoot } = await fixture();
  const source = await open(a, dataRoot);
  const original = await open(b, dataRoot);
  const noteId = await save(original, '# Retain the moved workspace');
  await save(source, '# Backup contents');
  const backup = join(folder, 'workspace.inknote');
  value(await source.backup({ destination: backup }));
  original.close();
  const moved = join(folder, 'moved');
  await rename(b, moved); await mkdir(b);
  await expect(importWorkspaceBackup({ source: backup, targetRoot: b, dataRoot })).rejects.toThrow('WORKSPACE_TARGET_REGISTERED');
  expect(await readdir(b)).toEqual([]);
  expect(value(await (await open(moved, dataRoot)).connect('read').notes.read({ noteId })).bodyMarkdown).toBe('# Retain the moved workspace');
});

test('upgrading an old workspace preserves notes and classifications, backs up first and removes its old database and caches', async () => {
  const { a, dataRoot } = await fixture();
  const legacy = await openLibrary({ selectedRoot: a }); cleanups.push(async () => legacy.close());
  const noteId = await save(legacy, '# 原文逐字保留');
  const group = value(await legacy.connect('legacy').collections.create({ name: '原分类' }));
  await writeFile(join(a, 'cache', 'old-cache'), 'temporary'); legacy.close();
  const upgraded = await open(a, dataRoot, true);
  expect(value(await upgraded.connect('new').notes.read({ noteId })).bodyMarkdown).toBe('# 原文逐字保留');
  expect(value(await upgraded.connect('new').collections.list({}))).toEqual([group]);
  for (const name of ['library.sqlite', 'library.sqlite-wal', 'library.sqlite-shm', 'cache', '.staging']) expect(await readdir(a)).not.toContain(name);
  const backups = await readdir(join(dataRoot, 'migration-backups'), { recursive: true });
  expect(backups.some(name => name.endsWith('library.sqlite'))).toBe(true);
  upgraded.close();
  expect(value(await (await open(a, dataRoot, true)).connect('again').notes.read({ noteId })).bodyMarkdown).toBe('# 原文逐字保留');
});

test('a failed migration backup leaves the old workspace readable and a retry imports its real content', async () => {
  const { a, dataRoot } = await fixture();
  const legacy = await openLibrary({ selectedRoot: a }); cleanups.push(async () => legacy.close());
  const noteId = await save(legacy, '# 备份失败不能丢失'); legacy.close();
  await expect(openLibrary({ selectedRoot: a, dataRoot, expectedExisting: true, fileSystem: {
    ...disk, async writeAtomic(path, bytes) { if (path.includes('migration-backups')) throw Error('disk full'); await disk.writeAtomic(path, bytes); },
  } })).rejects.toThrow('disk full');
  expect(await readdir(a)).toContain('library.sqlite');
  const stillOld = await openLibrary({ selectedRoot: a, expectedExisting: true }); cleanups.push(async () => stillOld.close());
  expect(value(await stillOld.connect('old').notes.read({ noteId })).bodyMarkdown).toBe('# 备份失败不能丢失'); stillOld.close();
  const upgraded = await open(a, dataRoot, true);
  expect(value(await upgraded.connect('new').notes.read({ noteId })).bodyMarkdown).toBe('# 备份失败不能丢失');
});

test('a workspace backup restores notes, image bytes, material names and collections as an independent workspace', async () => {
  const { a, b, folder, dataRoot } = await fixture();
  const original = await open(a, dataRoot), api = original.connect('window');
  const png = await sharp({ create: { width: 4, height: 3, channels: 3, background: '#fff' } }).png().toBuffer();
  const material = value(await original.importCaptured({ importId: randomUUID(), bytes: png }));
  const info = value(await api.materials.get({ materialId: material.materialId }));
  value(await api.materials.rename({ materialId: info.id, expectedName: info.name, name: '自定义图片名' }));
  const noteId = await save(original, `# 完整迁移\n\n![图片](../assets/${material.asset.assetId}.png)`);
  const group = value(await api.collections.create({ name: '迁移笔记集' }));
  value(await api.collections.updateMemberships({ noteIds: [noteId], changes: [{ collectionId: group.id, included: true }] }));
  const backupPath = join(folder, '工作区.inknote');
  value(await original.backup({ destination: backupPath }));
  await importWorkspaceBackup({ source: backupPath, targetRoot: b, dataRoot });
  const restored = await open(b, dataRoot, true), restoredApi = restored.connect('new');
  expect(value(await restoredApi.notes.read({ noteId })).bodyMarkdown).toContain('# 完整迁移');
  expect(value(await restoredApi.materials.get({ materialId: info.id })).name).toBe('自定义图片名');
  expect(value(await restoredApi.collections.list({}))).toEqual([{ ...group, noteCount: 1 }]);
  expect(Buffer.from(value(await restored.readAsset({ assetId: material.asset.assetId })).bytes)).toEqual(png);
  value(await restoredApi.collections.rename({ collectionId: group.id, name: '独立副本' }));
  expect(value(await api.collections.list({}))[0].name).toBe('迁移笔记集');
  for (const name of ['library.sqlite', 'cache', '.staging']) expect(await readdir(b)).not.toContain(name);
});

test('a corrupt backup and a nonempty import directory never replace existing files or existing workspaces', async () => {
  const { a, b, folder, dataRoot } = await fixture();
  const library = await open(a, dataRoot), noteId = await save(library, '# 不得覆盖');
  const source = join(folder, 'backup.inknote'); value(await library.backup({ destination: source }));
  await writeFile(join(b, 'user.txt'), '保留文件');
  await expect(importWorkspaceBackup({ source, targetRoot: b, dataRoot })).rejects.toThrow('WORKSPACE_TARGET_NOT_EMPTY');
  expect(await readFile(join(b, 'user.txt'), 'utf8')).toBe('保留文件');
  await rm(join(b, 'user.txt'));
  const bytes = await readFile(source); await writeFile(source, bytes.subarray(0, bytes.length - 12));
  await expect(importWorkspaceBackup({ source, targetRoot: b, dataRoot })).rejects.toThrow('BACKUP_INVALID');
  expect(await readdir(b)).toEqual([]);
  expect(value(await library.connect('read').notes.read({ noteId })).bodyMarkdown).toBe('# 不得覆盖');
});

test('an incompatible central database is rejected without changing it or creating a workspace identity', async () => {
  const { a, dataRoot } = await fixture(); await mkdir(dataRoot);
  const path = join(dataRoot, 'library.sqlite'), foreign = new Database(path);
  foreign.exec('CREATE TABLE other_application(secret TEXT)'); foreign.close();
  const before = await readFile(path);
  await expect(open(a, dataRoot)).rejects.toThrow('LIBRARY_NOT_COMPATIBLE');
  expect(await readFile(path)).toEqual(before);
  expect(await readdir(a)).toEqual([]);
});

test('import works when the selected workspace is on a different drive from application data', async () => {
  const { a, dataRoot, folder } = await fixture();
  const library = await open(a, dataRoot), noteId = await save(library, '# 跨盘导入');
  const source = join(folder, 'backup.inknote'); value(await library.backup({ destination: source }));
  const scratch = join(process.cwd(), '.cache'); await mkdir(scratch, { recursive: true });
  const target = await mkdtemp(join(scratch, 'cross-drive-import-'));
  cleanups.push(() => rm(target, { recursive: true, force: true }));
  await importWorkspaceBackup({ source, targetRoot: target, dataRoot });
  expect(value(await (await open(target, dataRoot, true)).connect('read').notes.read({ noteId })).bodyMarkdown).toBe('# 跨盘导入');
});

test('backup includes completed unadopted AI results and editable material annotations without requiring model credentials to restore', async () => {
  const { folder, b, dataRoot } = await fixture();
  const generated = await generationFixture({ dataRoot }); cleanups.push(() => generated.close());
  const material = value(await generated.api.materials.get({ materialId: generated.image.materialId }));
  value(await generated.api.materials.updateAnnotations({ materialId: material.id, expectedEditSeq: material.editSeq,
    annotations: { schemaVersion: 1, items: [{ id: randomUUID(), kind: 'question', text: '这部分为什么重要？' }], crops: [] }, source: {} }));
  const preview = value(await generated.prepare()), job = value(await generated.api.generation.start({ previewId: preview.previewId }));
  expect((await generated.wait(job.jobId)).state).toBe('completed');
  const before = value(await generated.api.generation.getCandidate({ jobId: job.jobId }));
  const source = join(folder, 'ai-backup.inknote'); value(await generated.library.backup({ destination: source }));
  await importWorkspaceBackup({ source, targetRoot: b, dataRoot });
  const restored = await open(b, dataRoot, true), api = restored.connect('different-owner');
  value(await api.drafts.acquireEditor({ draftId: generated.file.id }));
  expect(value(await api.generation.getCandidate({ jobId: job.jobId }))).toEqual(before);
  expect(value(await api.materials.get({ materialId: material.id })).annotations.items[0]).toMatchObject({ text: '这部分为什么重要？' });
});

test('a material organization backup restores its approved selection and unadopted result', async () => {
  const { folder, b, dataRoot } = await fixture();
  const f = await generationFixture({ dataRoot }); cleanups.push(() => f.close());
  const material = value(await f.api.materials.get({ materialId: f.image.materialId }));
  value(await f.api.materials.updateAnnotations({ materialId: material.id, expectedEditSeq: 0, source: {}, annotations: {
    schemaVersion: 1, items: [{ id: randomUUID(), kind: 'question', text: '备份后也要保留这个问题。' }], crops: [],
  } }));
  const seed = value(await f.api.materials.prepareDraft({ orderedMaterialIds: [material.id], expectedEditSeqs: [1], selectedAssetIds: [f.image.asset.assetId] }));
  const draft = value(await f.api.drafts.open({ intent: 'create', seedId: seed.seedId, organizeMaterials: true }));
  value(await f.api.drafts.acquireEditor({ draftId: draft.id }));
  const blockIds = sourceDocument(draft.bodyMarkdown).blocks.map(block => block.id);
  const preview = value(await f.api.generation.prepare({ draftId: draft.id, expectedDraftSeq: 0, configRevision: f.revision,
    selectedBlockIds: blockIds, assetIds: [f.image.asset.assetId], taskText: '比较这段变化' }));
  const job = value(await f.api.generation.start({ previewId: preview.previewId }));
  expect((await f.wait(job.jobId)).state).toBe('completed');
  const source = join(folder, 'material-organization.inknote');
  value(await f.library.backup({ destination: source }));
  await importWorkspaceBackup({ source, targetRoot: b, dataRoot });
  const restored = (await open(b, dataRoot, true)).connect('restored');
  const active = value(await restored.drafts.getMaterialOrganization({}));
  expect(active?.draft?.materialSelection).toEqual({ blockIds, assetIds: [f.image.asset.assetId], taskText: '比较这段变化' });
  value(await restored.drafts.acquireEditor({ draftId: draft.id }));
  expect(value(await restored.generation.getCandidate({ jobId: job.jobId })).bodyMarkdown).toContain('备份后也要保留这个问题。');
});

test('migration verifies backup file bytes before it removes the old database', async () => {
  const { a, dataRoot } = await fixture();
  const legacy = await openLibrary({ selectedRoot: a }); cleanups.push(async () => legacy.close());
  const noteId = await save(legacy, '# 备份必须逐字一致'); legacy.close();
  await expect(openLibrary({ selectedRoot: a, dataRoot, expectedExisting: true, fileSystem: {
    ...disk, async writeAtomic(path, bytes) { await disk.writeAtomic(path, path.includes('migration-backups') && path.endsWith('.md') ? Buffer.from('损坏写入') : bytes); },
  } })).rejects.toThrow('COPY_VERIFICATION_FAILED');
  expect(await readdir(a)).toContain('library.sqlite');
  const old = await openLibrary({ selectedRoot: a, expectedExisting: true }); cleanups.push(async () => old.close());
  expect(value(await old.connect('old').notes.read({ noteId })).bodyMarkdown).toBe('# 备份必须逐字一致');
});

test('a new workspace with existing Markdown indexes its files and keeps them in place', async () => {
  const { a, dataRoot } = await fixture(); await mkdir(join(a, 'notes'));
  await writeFile(join(a, 'notes', 'existing.md'), '# 不能当成空库');
  const library = await open(a, dataRoot);
  await library.startWatchingNotes();
  expect(value(await library.connect('editor').notes.search({ query: '' })).items.map(note => note.title)).toEqual(['不能当成空库']);
  expect(await readFile(join(a, 'notes', 'existing.md'), 'utf8')).toBe('# 不能当成空库');
  expect(await readdir(a)).toContain('.inknote-workspace.json');
});

test('backup discovers and restores an external root note with its linked original image', async () => {
  const { a, b, folder, dataRoot } = await fixture(), library = await open(a, dataRoot);
  const source = join(folder, 'external-note.inknote');
  const markdown = '# External root note\n\n![Reference](assets/original.png)';
  const image = await sharp({ create: { width: 2, height: 1, channels: 3, background: '#fafafa' } }).png().toBuffer();
  await writeFile(join(a, 'External Note.md'), markdown);
  await writeFile(join(a, 'assets', 'original.png'), image);
  value(await library.backup({ destination: source }));
  await importWorkspaceBackup({ source, targetRoot: b, dataRoot });
  const restored = await open(b, dataRoot, true), api = restored.connect('restored');
  const [note] = value(await api.notes.search({ query: 'External root note' })).items;
  const [asset] = value(await api.notes.read({ noteId: note.id })).images;
  expect(asset.availability).toBe('ready');
  expect(await readFile(join(b, 'External Note.md'), 'utf8')).toBe(markdown);
  expect(await readFile(join(b, 'assets', 'original.png'))).toEqual(image);
});

test('retrying an interrupted migration never reimports a leftover old database over newer central edits', async () => {
  const { a, dataRoot } = await fixture();
  const legacy = await openLibrary({ selectedRoot: a }); cleanups.push(async () => legacy.close());
  const noteId = await save(legacy, '# 旧版本'); legacy.close();
  const oldBytes = await readFile(join(a, 'library.sqlite'));
  await expect(openLibrary({ selectedRoot: a, dataRoot, expectedExisting: true, fileSystem: {
    ...disk, async writeAtomic(path, bytes) { if (path.endsWith('.inknote-workspace.json')) throw Error('identity write failed'); await disk.writeAtomic(path, bytes); },
  } })).rejects.toThrow('identity write failed');
  expect(await readdir(a)).toContain('library.sqlite');
  const retry = await open(a, dataRoot, true), api = retry.connect('new');
  const draft = value(await api.drafts.open({ intent: 'edit', noteId })), editor = value(await api.drafts.acquireEditor({ draftId: draft.id }));
  value(await api.drafts.save({ draftId: draft.id, leaseId: editor.leaseId, editSeq: draft.editSeq + 1, content: { bodyMarkdown: '# 中央库最新修改', attachmentAssetIds: [] } }));
  value(await api.notes.save({ draftId: draft.id, expectedEditSeq: draft.editSeq + 1 })); retry.close();
  await writeFile(join(a, 'library.sqlite'), oldBytes);
  const reopened = await open(a, dataRoot, true);
  expect(value(await reopened.connect('read').notes.read({ noteId })).bodyMarkdown).toBe('# 中央库最新修改');
});

test('missing image files fail a full backup without replacing an earlier valid backup', async () => {
  const { a, dataRoot, folder } = await fixture(), library = await open(a, dataRoot);
  const material = value(await library.importCaptured({ importId: randomUUID(), bytes: await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer() }));
  const destination = join(folder, 'backup.inknote'); value(await library.backup({ destination }));
  const before = await readFile(destination);
  await rm(join(a, 'assets', 'screenshots', `${material.asset.assetId}.png`));
  expect(await library.backup({ destination })).toMatchObject({ ok: false, error: { code: 'BACKUP_SOURCE_CHANGED' } });
  expect(await readFile(destination)).toEqual(before);
});

test('recreating the old empty path after a move cannot capture the original workspace identity', async () => {
  const { a, folder, dataRoot } = await fixture();
  const original = await open(a, dataRoot), noteId = await save(original, '# 工作区身份不能被空目录占用');
  const moved = join(folder, 'moved'); await rename(a, moved); await mkdir(a);
  expect(value(await original.reconcileNotes())).toEqual([]);
  const [indexed] = value(await original.connect('active').notes.search({ query: '' })).items;
  expect(indexed.id).toBe(noteId);
  expect(indexed.availability).toBeUndefined();
  original.close();
  await expect(open(a, dataRoot)).rejects.toThrow('WORKSPACE_IDENTITY_MISSING');
  const reopened = await open(moved, dataRoot);
  expect(value(await reopened.connect('read').notes.read({ noteId })).bodyMarkdown).toBe('# 工作区身份不能被空目录占用');
});

test('explicitly resetting a cleared path purges only the replaced workspace metadata', async () => {
  const { a, folder, dataRoot } = await fixture();
  const original = await open(a, dataRoot), originalNote = await save(original, '# 原工作区笔记');
  const group = value(await original.connect('original').collections.create({ name: '学习' }));
  value(await original.connect('original').collections.updateMemberships({ noteIds: [originalNote], changes: [{ collectionId: group.id, included: true }] }));
  original.close();
  const moved = join(folder, 'moved'); await rename(a, moved); await mkdir(join(a, 'notes'), { recursive: true });
  await expect(open(a, dataRoot, true)).rejects.toThrow('WORKSPACE_IDENTITY_MISSING');
  await expect(open(a, dataRoot)).rejects.toThrow('WORKSPACE_IDENTITY_MISSING');

  const replacement = await openLibrary({ selectedRoot: a, dataRoot, reuseClearedPath: true });
  cleanups.push(async () => replacement.close());
  const api = replacement.connect('replacement');
  expect(value(await api.notes.search({ query: '' })).items).toEqual([]);
  expect(value(await api.collections.list({}))).toEqual([]);
  const newNote = await save(replacement, '# 新工作区笔记'); replacement.close();
  await expect(open(moved, dataRoot)).rejects.toThrow('WORKSPACE_METADATA_MISSING');
  expect(await readdir(join(dataRoot, 'workspaces'))).toHaveLength(1);
  expect(await readdir(join(moved, 'notes'))).toHaveLength(1);
  expect(value(await (await open(a, dataRoot, true)).connect('new').notes.read({ noteId: newNote })).bodyMarkdown).toBe('# 新工作区笔记');
});

test('a reused path rejects newly added files and a failed identity write leaves the old path registered', async () => {
  const { a, folder, dataRoot } = await fixture();
  const original = await open(a, dataRoot), noteId = await save(original, '# Original'); original.close();
  const moved = join(folder, 'moved'); await rename(a, moved); await mkdir(a);
  const options = { selectedRoot: a, dataRoot, reuseClearedPath: true };
  const marker = '.inknote-workspace.json', addedFile = join(a, 'new.md');
  await writeFile(addedFile, '# Added while the confirmation was open');
  await expect(openLibrary(options)).rejects.toThrow('WORKSPACE_REUSE_CHANGED');
  expect(await readdir(a)).toEqual(['new.md']);
  await rm(addedFile);
  const before = await readdir(join(dataRoot, 'workspaces'));
  await expect(openLibrary({ ...options, fileSystem: { ...disk, async writeAtomic(path, bytes) {
    if (path.endsWith(marker)) throw Object.assign(Error('disk full'), { code: 'ENOSPC' });
    await disk.writeAtomic(path, bytes);
  } } })).rejects.toMatchObject({ code: 'ENOSPC' });
  expect(await readdir(join(dataRoot, 'workspaces'))).toEqual(before);
  expect(await readdir(a)).not.toContain(marker);
  await expect(open(a, dataRoot, true)).rejects.toThrow('WORKSPACE_IDENTITY_MISSING');
  expect(value(await (await open(moved, dataRoot)).connect('old').notes.read({ noteId })).bodyMarkdown).toBe('# Original');
});

test('a selected path replaced by a junction cannot reset the workspace at its target', async () => {
  const { a, b, folder, dataRoot } = await fixture();
  const target = await open(b, dataRoot), noteId = await save(target, '# Other workspace'); target.close();
  const moved = join(folder, 'other-workspace-copy');
  await rename(b, moved); await mkdir(b);
  await rmdir(a); await symlink(b, a, 'junction');
  await expect(openLibrary({ selectedRoot: a, dataRoot, reuseClearedPath: true })).rejects.toThrow('WORKSPACE_REUSE_CHANGED');
  expect(value(await (await open(moved, dataRoot)).connect('reader').notes.read({ noteId })).bodyMarkdown).toBe('# Other workspace');
});

test('reset resumes an unpublished workspace instead of leaking its staged storage after a crash', async () => {
  const { a, b, dataRoot } = await fixture();
  const original = await open(a, dataRoot); original.close();
  const staged = await open(b, dataRoot); staged.close();
  const marker = join(a, '.inknote-workspace.json');
  const sourceId = (JSON.parse(await readFile(marker, 'utf8')) as { id: string }).id;
  const pendingMarker = join(b, '.inknote-workspace.json');
  const pendingId = (JSON.parse(await readFile(pendingMarker, 'utf8')) as { id: string }).id;
  await rm(marker);
  await rm(pendingMarker);
  const database = new Database(join(dataRoot, 'library.sqlite'));
  try {
    database.prepare('UPDATE inknote_workspaces SET root=?,identity_published=0,root_claimed=0 WHERE id=?').run(await realpath(a), pendingId);
    database.prepare('INSERT INTO inknote_workspace_resets(id,previous_id) VALUES (?,?)').run(pendingId, sourceId);
  } finally { database.close(); }
  const replacement = await openLibrary({ selectedRoot: a, dataRoot, reuseClearedPath: true }); cleanups.push(async () => replacement.close());
  expect(value(await replacement.connect('new').notes.search({ query: '' })).items).toEqual([]);
  expect(await readdir(join(dataRoot, 'workspaces'))).toEqual([pendingId]);
});

test('reset keeps a workspace marker restored while the replacement marker is being staged', async () => {
  const { a, dataRoot } = await fixture();
  const original = await open(a, dataRoot);
  const group = value(await original.connect('old').collections.create({ name: 'Existing' })); original.close();
  const marker = join(a, '.inknote-workspace.json'), bytes = await readFile(marker);
  await rm(marker);
  await expect(openLibrary({ selectedRoot: a, dataRoot, reuseClearedPath: true, fileSystem: { ...disk, async writeAtomic(path, content) {
    await writeFile(marker, bytes);
    await disk.writeAtomic(path, content);
  } } })).rejects.toThrow('WORKSPACE_REUSE_CHANGED');
  expect(await readFile(marker)).toEqual(bytes);
  expect(value(await (await open(a, dataRoot, true)).connect('reader').collections.list({}))).toMatchObject([{ id: group.id }]);
});

test('reset never overwrites a marker restored at the moment of publication', async () => {
  const { a, dataRoot } = await fixture();
  const original = await open(a, dataRoot); original.close();
  const marker = join(a, '.inknote-workspace.json'), bytes = await readFile(marker);
  await rm(marker);
  await expect(openLibrary({ selectedRoot: a, dataRoot, reuseClearedPath: true, fileSystem: { ...disk, async publishExclusive(staged, target) {
    await writeFile(target, bytes);
    await disk.publishExclusive!(staged, target);
  } } })).rejects.toThrow('WORKSPACE_REUSE_CHANGED');
  expect(await readFile(marker)).toEqual(bytes);
  expect(await readdir(join(dataRoot, 'workspaces'))).toHaveLength(1);
});

test('restoring the old marker after publication prevents the pending reset from purging its data', async () => {
  const { a, dataRoot } = await fixture();
  const original = await open(a, dataRoot);
  const group = value(await original.connect('old').collections.create({ name: 'Keep this collection' })); original.close();
  const marker = join(a, '.inknote-workspace.json'), bytes = await readFile(marker);
  await rm(marker);
  const attempt = openLibrary({ selectedRoot: a, dataRoot, reuseClearedPath: true, fileSystem: { ...disk, async publishExclusive(staged, target) {
    await disk.publishExclusive!(staged, target);
    await rm(target); await writeFile(target, bytes);
  } } }).then(library => { library.close(); });
  await expect(attempt).rejects.toThrow('WORKSPACE_REUSE_CHANGED');
  expect(value(await (await open(a, dataRoot, true)).connect('reader').collections.list({}))).toMatchObject([{ id: group.id }]);
});

test('a reported write error after marker publication does not discard the replacement database', async () => {
  const { a, dataRoot } = await fixture();
  const original = await open(a, dataRoot); original.close();
  await rm(join(a, '.inknote-workspace.json'));
  const replacement = await openLibrary({ selectedRoot: a, dataRoot, reuseClearedPath: true, fileSystem: { ...disk, async publishExclusive(staged, target) {
    await disk.publishExclusive!(staged, target);
    throw Object.assign(Error('acknowledgement lost'), { code: 'EIO' });
  } } });
  cleanups.push(async () => replacement.close());
  const noteId = await save(replacement, '# After reset'); replacement.close();
  expect(value(await (await open(a, dataRoot, true)).connect('reader').notes.read({ noteId })).bodyMarkdown).toBe('# After reset');
  expect(await readdir(join(dataRoot, 'workspaces'))).toHaveLength(1);
});

test('reset preserves the original metadata if the workspace is located at its moved path during reset', async () => {
  const { a, folder, dataRoot } = await fixture();
  const original = await open(a, dataRoot), noteId = await save(original, '# Moved workspace'); original.close();
  const moved = join(folder, 'moved'); await rename(a, moved); await mkdir(a);
  const replacement = await openLibrary({ selectedRoot: a, dataRoot, reuseClearedPath: true, fileSystem: { ...disk, async publishExclusive(staged, target) {
    const found = await open(moved, dataRoot); found.close();
    await disk.publishExclusive!(staged, target);
  } } });
  cleanups.push(async () => replacement.close());
  expect(value(await replacement.connect('new').notes.search({ query: '' })).items).toEqual([]);
  expect(value(await (await open(moved, dataRoot, true)).connect('found').notes.read({ noteId })).bodyMarkdown).toBe('# Moved workspace');
});

test('a note restored during the last deletion check keeps its identity and collection', async () => {
  const { a, dataRoot } = await fixture();
  let markerReads = 0, restore = false, notePath = '';
  const body = '# Original note';
  const library = await openLibrary({ selectedRoot: a, dataRoot, fileSystem: { ...disk, async read(path) {
    const bytes = await disk.read(path);
    if (restore && path.endsWith('.inknote-workspace.json') && ++markerReads === 2) await writeFile(notePath, body);
    return bytes;
  } } });
  cleanups.push(async () => library.close());
  const noteId = await save(library, body), api = library.connect('collections');
  const group = value(await api.collections.create({ name: 'Research' }));
  value(await api.collections.updateMemberships({ noteIds: [noteId], changes: [{ collectionId: group.id, included: true }] }));
  library.disconnect('window');
  notePath = value(await library.locateNoteFile({ noteId })).path;
  await rm(notePath);
  value(await library.reconcileNotes([noteId]));
  await new Promise(resolve => setTimeout(resolve, 1050));
  restore = true;
  value(await library.reconcileNotes([noteId]));
  expect(await readFile(notePath, 'utf8')).toBe(body);
  expect(value(await api.notes.read({ noteId })).bodyMarkdown).toBe(body);
  expect(value(await api.collections.list({}))).toMatchObject([{ id: group.id, noteCount: 1 }]);
});

test('reconciliation keeps a note when its workspace moves during the final marker read', async () => {
  const { a, folder, dataRoot } = await fixture();
  const moved = join(folder, 'moved-during-reconciliation');
  const body = '# Moving during reconciliation';
  let markerReads = 0, move = false, noteName = '';
  const library = await openLibrary({ selectedRoot: a, dataRoot, fileSystem: { ...disk, async read(path) {
    const bytes = await disk.read(path);
    if (move && path.endsWith('.inknote-workspace.json') && ++markerReads === 2) {
      await rename(a, moved); await mkdir(a);
      await writeFile(join(moved, 'notes', noteName), body);
    }
    return bytes;
  } } });
  cleanups.push(async () => library.close());
  const noteId = await save(library, body);
  library.disconnect('window');
  [noteName] = await readdir(join(a, 'notes'));
  await rm(join(a, 'notes', noteName));
  value(await library.reconcileNotes([noteId]));
  await new Promise(resolve => setTimeout(resolve, 1050));
  move = true;
  value(await library.reconcileNotes([noteId]));
  library.close();
  expect(value(await (await open(moved, dataRoot)).connect('reader').notes.read({ noteId })).bodyMarkdown).toBe(body);
});

test.each([1, 2])('upgrading a version %i workspace registry keeps existing workspace records and notes', async version => {
  const { a, dataRoot } = await fixture();
  const library = await open(a, dataRoot), noteId = await save(library, '# Existing workspace'); library.close();
  const database = new Database(join(dataRoot, 'library.sqlite'));
  const column = version === 2 ? ', identity_published INTEGER NOT NULL DEFAULT 0' : '';
  try {
    database.exec(`ALTER TABLE inknote_workspaces RENAME TO registry_fixture;
      CREATE TABLE inknote_workspaces(id TEXT PRIMARY KEY, root TEXT NOT NULL UNIQUE, schema_version INTEGER NOT NULL,
        migration_backup TEXT${column});
      INSERT INTO inknote_workspaces SELECT id,root,schema_version,migration_backup${version === 2 ? ',identity_published' : ''} FROM registry_fixture;
      DROP TABLE registry_fixture; PRAGMA user_version=${version};`);
  } finally { database.close(); }
  expect(value(await (await open(a, dataRoot, true)).connect('upgraded').notes.read({ noteId })).bodyMarkdown).toBe('# Existing workspace');
});

test('a backup destination through a directory junction cannot overwrite a note', async () => {
  const { a, folder, dataRoot } = await fixture();
  const library = await open(a, dataRoot), noteId = await save(library, '# 正文不得被备份覆盖');
  const alias = join(folder, 'alias'); await symlink(join(a, 'notes'), alias, 'junction');
  const [filename] = await readdir(join(a, 'notes'));
  expect(await library.backup({ destination: join(alias, filename) })).toMatchObject({ ok: false, error: { code: 'BACKUP_DESTINATION_INVALID' } });
  expect(value(await library.connect('read').notes.read({ noteId })).bodyMarkdown).toBe('# 正文不得被备份覆盖');
});

test('a checksummed archive missing essential metadata is rejected before publishing an unusable workspace', async () => {
  const { b, folder, dataRoot } = await fixture();
  const header = `${JSON.stringify({ type: 'header', format: 'InkNoteBackup', version: 1, schemaVersion: 10 })}\n`;
  const end = `${JSON.stringify({ type: 'end', sha256: createHash('sha256').update(header).digest('hex') })}\n`;
  const source = join(folder, 'incomplete.inknote'); await writeFile(source, gzipSync(header + end));
  await expect(importWorkspaceBackup({ source, targetRoot: b, dataRoot })).rejects.toThrow('BACKUP_INVALID');
  expect(await readdir(b)).toEqual([]);
});

test('a failed identity write during import removes temporary workspace data and permits a clean retry', async () => {
  const { a, b, dataRoot, folder } = await fixture(), library = await open(a, dataRoot);
  const noteId = await save(library, '# 导入失败后保留原库'), source = join(folder, 'backup.inknote'); value(await library.backup({ destination: source }));
  const before = await readdir(join(dataRoot, 'workspaces'));
  await expect(importWorkspaceBackup({ source, targetRoot: b, dataRoot, fileSystem: {
    ...disk, async writeAtomic(path, bytes) { if (path.endsWith('.inknote-workspace.json')) throw Object.assign(Error('disk full'), { code: 'ENOSPC' }); await disk.writeAtomic(path, bytes); },
  } })).rejects.toThrow('ENOSPC');
  expect(await readdir(b)).toEqual([]);
  expect(await readdir(join(dataRoot, 'workspaces'))).toEqual(before);
  await importWorkspaceBackup({ source, targetRoot: b, dataRoot });
  expect(value(await (await open(b, dataRoot, true)).connect('read').notes.read({ noteId })).bodyMarkdown).toBe('# 导入失败后保留原库');
});

test('invalid annotation metadata is rejected even when file hashes and the archive checksum are valid', async () => {
  const { a, b, dataRoot, folder } = await fixture(), library = await open(a, dataRoot);
  value(await library.importCaptured({ importId: randomUUID(), bytes: await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer() }));
  const source = join(folder, 'backup.inknote'); value(await library.backup({ destination: source }));
  const records = gunzipSync(await readFile(source)).toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line));
  records.find(row => row.type === 'row' && row.table === 'materials').row.annotations_json = '{}';
  const body = records.slice(0, -1).map(record => `${JSON.stringify(record)}\n`).join('');
  await writeFile(source, gzipSync(body + JSON.stringify({ type: 'end', sha256: createHash('sha256').update(body).digest('hex') }) + '\n'));
  await expect(importWorkspaceBackup({ source, targetRoot: b, dataRoot })).rejects.toThrow('BACKUP_INVALID');
  expect(await readdir(b)).toEqual([]);
});

test('normal deletion of an unused material does not make an untouched workspace fail backup', async () => {
  const { a, b, dataRoot, folder } = await fixture(), library = await open(a, dataRoot), api = library.connect('window');
  const material = value(await library.importCaptured({ importId: randomUUID(), bytes: await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer() }));
  const basket = value(await api.basket.list({}));
  value(await api.materials.remove({ materialIds: [material.materialId], expectedBasketRevision: basket.basketRevision }));
  const backup = await library.backup({ destination: join(folder, 'backup.inknote') });
  expect(backup.ok, backup.ok ? '' : backup.error.code).toBe(true);
  await importWorkspaceBackup({ source: join(folder, 'backup.inknote'), targetRoot: b, dataRoot });
  const restored = await open(b, dataRoot, true);
  expect(value(await restored.connect('read').basket.list({})).items).toEqual([]);
  expect(await restored.connect('read').materials.get({ materialId: material.materialId })).toMatchObject({ ok: false, error: { code: 'MATERIAL_NOT_FOUND' } });
});

test('backup after deleting a material preserves live images and collections in the imported workspace', async () => {
  const { a, b, dataRoot, folder } = await fixture(), library = await open(a, dataRoot), api = library.connect('window');
  const png = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#fff' } }).png().toBuffer();
  const removed = value(await library.importCaptured({ importId: randomUUID(), bytes: png }));
  const kept = value(await library.importCaptured({ importId: randomUUID(), bytes: png }));
  const noteId = await save(library, `# 保留的笔记\n\n![保留](../assets/${kept.asset.assetId}.png)`);
  const group = value(await api.materialCollections.create({ name: '保留的素材集' }));
  value(await api.materialCollections.updateMemberships({ materialIds: [kept.materialId], changes: [{ collectionId: group.id, included: true }] }));
  value(await api.materials.remove({ materialIds: [removed.materialId], expectedBasketRevision: value(await api.basket.list({})).basketRevision }));
  const source = join(folder, 'backup.inknote'); value(await library.backup({ destination: source }));
  await importWorkspaceBackup({ source, targetRoot: b, dataRoot });
  const restored = await open(b, dataRoot, true), read = restored.connect('read');
  expect(value(await read.notes.read({ noteId })).images[0].availability).toBe('ready');
  expect(value(await read.materials.get({ materialId: kept.materialId })).collectionIds).toEqual([group.id]);
  expect(Buffer.from(value(await restored.readAsset({ assetId: kept.asset.assetId })).bytes)).toEqual(png);
});

test('a deleted material image still referenced by an open draft must not be silently omitted from backup', async () => {
  const { a, dataRoot, folder } = await fixture(), library = await open(a, dataRoot), api = library.connect('window');
  const image = value(await library.importCaptured({ importId: randomUUID(), bytes: await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer() }));
  const draft = value(await api.drafts.open({ intent: 'create' })), editor = value(await api.drafts.acquireEditor({ draftId: draft.id }));
  value(await api.drafts.save({ draftId: draft.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: '# 保留中的内容', attachmentAssetIds: [image.asset.assetId] } }));
  value(await api.materials.remove({ materialIds: [image.materialId], expectedBasketRevision: value(await api.basket.list({})).basketRevision }));
  const destination = join(folder, 'backup.inknote'); value(await library.backup({ destination }));
  await rm(join(a, 'assets', 'screenshots', `${image.asset.assetId}.png`));
  expect(await library.backup({ destination })).toMatchObject({ ok: false, error: { code: 'BACKUP_SOURCE_CHANGED' } });
});
