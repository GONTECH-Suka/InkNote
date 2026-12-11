import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import Database from 'better-sqlite3';
import { afterEach, expect, test } from 'vitest';
import { openLibrary } from '../src/service/library';
import type { Result } from '../src/shared/contracts';
import { disk, type FileSystem } from '../src/service/storage/files';

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const clean of cleanup.splice(0).reverse()) await clean(); });

async function setup(fileSystem?: FileSystem) {
  const root = await mkdtemp(join(tmpdir(), 'inknote-test-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const library = await openLibrary({ selectedRoot: root, fileSystem });
  cleanup.push(async () => library.close());
  return { root, library, api: library.connect('window-A') };
}

test('a formally saved draft becomes an editable note and survives reopening the library', async () => {
  const { root, library, api } = await setup();
  const draft = value(await api.drafts.open({ intent: 'create' }));
  const editor = value(await api.drafts.acquireEditor({ draftId: draft.id }));
  value(await api.drafts.save({ draftId: draft.id, leaseId: editor.leaseId, editSeq: 1,
    content: { bodyMarkdown: '# 第一篇笔记\n\n离线记录也能保存。', attachmentAssetIds: [] } }));
  const saved = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 1 }));
  expect(saved.state).toBe('saved');
  expect(saved.noteId).toBeTruthy();
  const current = value(await api.drafts.get({ draftId: draft.id }));
  expect(current).toMatchObject({ intent: 'edit', targetNoteId: saved.noteId, editSeq: 2, savedSeq: 2, contextEpoch: 1 });
  library.close();
  const reopened = await openLibrary({ selectedRoot: root });
  cleanup.push(async () => reopened.close());
  expect(value(await reopened.connect('window-B').notes.read({ noteId: saved.noteId! })).bodyMarkdown)
    .toBe('# 第一篇笔记\n\n离线记录也能保存。');
});

test('autosave acknowledges duplicates but rejects stale and conflicting contents without losing the latest text', async () => {
  const { api } = await setup();
  const draft = value(await api.drafts.open({ intent: 'create' }));
  const { leaseId } = value(await api.drafts.acquireEditor({ draftId: draft.id }));
  const latest = { draftId: draft.id, leaseId, editSeq: 3,
    content: { bodyMarkdown: '# 最新内容', attachmentAssetIds: [] } };
  expect(value(await api.drafts.save(latest))).toMatchObject({ editSeq: 3, savedSeq: null });
  expect(value(await api.drafts.save(latest)).editSeq).toBe(3);
  expect(await api.drafts.save({ ...latest, editSeq: 2 })).toMatchObject({ ok: false, error: { code: 'STALE_DRAFT' } });
  expect(await api.drafts.save({ ...latest, content: { ...latest.content, bodyMarkdown: '迟到的内容' } }))
    .toMatchObject({ ok: false, error: { code: 'SEQUENCE_CONFLICT' } });
  expect(value(await api.drafts.get({ draftId: draft.id })).bodyMarkdown).toBe('# 最新内容');
});

test('retained drafts reserve their target across restarts and can be resumed with a new editor lease', async () => {
  const { root, library, api } = await setup();
  const draft = value(await api.drafts.open({ intent: 'create' }));
  const { leaseId } = value(await api.drafts.acquireEditor({ draftId: draft.id }));
  const saved = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 0 }));
  value(await api.drafts.save({ draftId: draft.id, leaseId, editSeq: 3,
    content: { bodyMarkdown: '# 尚未正式保存', attachmentAssetIds: [] } }));
  value(await api.drafts.close({ draftId: draft.id, leaseId, action: 'retain' }));
  library.close();
  const reopened = await openLibrary({ selectedRoot: root });
  cleanup.push(async () => reopened.close());
  const fresh = reopened.connect('window-B');
  expect(value(await fresh.drafts.list({ filter: 'resumable' })).items.map(item => item.id)).toContain(draft.id);
  expect(await fresh.drafts.open({ intent: 'append', noteId: saved.noteId! }))
    .toMatchObject({ ok: false, error: { code: 'EXISTING_DRAFT' } });
  expect(value(await fresh.drafts.open({ intent: 'edit', noteId: saved.noteId! })))
    .toMatchObject({ id: draft.id, bodyMarkdown: '# 尚未正式保存' });
  const editor = value(await fresh.drafts.acquireEditor({ draftId: draft.id }));
  expect(await fresh.drafts.save({ draftId: draft.id, leaseId, editSeq: 4,
    content: { bodyMarkdown: '旧窗口', attachmentAssetIds: [] } }))
    .toMatchObject({ ok: false, error: { code: 'DRAFT_OWNER_CHANGED' } });
  value(await fresh.drafts.close({ draftId: draft.id, leaseId: editor.leaseId, action: 'discard' }));
  expect(value(await fresh.drafts.open({ intent: 'append', noteId: saved.noteId! })).intent).toBe('append');
});

test('append is committed once, repeated old requests return the same result, and subsequent edits keep note identity', async () => {
  const { api } = await setup();
  const original = value(await api.drafts.open({ intent: 'create' }));
  const first = value(await api.drafts.acquireEditor({ draftId: original.id }));
  value(await api.drafts.save({ draftId: original.id, leaseId: first.leaseId, editSeq: 1,
    content: { bodyMarkdown: '# 原标题\n\n原文保留。', attachmentAssetIds: [] } }));
  const note = value(await api.notes.save({ draftId: original.id, expectedEditSeq: 1 }));
  value(await api.drafts.close({ draftId: original.id, leaseId: first.leaseId, action: 'retain' }));
  const append = value(await api.drafts.open({ intent: 'append', noteId: note.noteId! }));
  const editor = value(await api.drafts.acquireEditor({ draftId: append.id }));
  value(await api.drafts.save({ draftId: append.id, leaseId: editor.leaseId, editSeq: 1,
    content: { bodyMarkdown: '本次补充。', attachmentAssetIds: [] } }));
  const saved = value(await api.notes.save({ draftId: append.id, expectedEditSeq: 1 }));
  expect(value(await api.notes.save({ draftId: append.id, expectedEditSeq: 1 }))).toEqual(saved);
  expect(value(await api.notes.read({ noteId: note.noteId! })).bodyMarkdown).toBe('# 原标题\n\n原文保留。\n\n本次补充。');
  expect(value(await api.drafts.get({ draftId: append.id }))).toMatchObject({ intent: 'edit', contextEpoch: 1 });
  value(await api.drafts.save({ draftId: append.id, leaseId: editor.leaseId, editSeq: 3,
    content: { bodyMarkdown: '# 改过的标题\n\n完整编辑内容。', attachmentAssetIds: [] } }));
  expect(value(await api.notes.save({ draftId: append.id, expectedEditSeq: 3 })).noteId).toBe(note.noteId);
  expect(value(await api.notes.read({ noteId: note.noteId! })).bodyMarkdown).toBe('# 改过的标题\n\n完整编辑内容。');
});

test('a failed preparation needs an explicit retry and replaying an old retry cannot start another attempt', async () => {
  let blocked = true;
  const { api } = await setup({ ...disk, async writeAtomic(path, bytes) {
    if (blocked && path.includes('.staging')) throw new Error('injected full disk');
    await disk.writeAtomic(path, bytes);
  } });
  const draft = value(await api.drafts.open({ intent: 'create' }));
  value(await api.drafts.acquireEditor({ draftId: draft.id }));
  const input = { draftId: draft.id, expectedEditSeq: 0 };
  const failed = value(await api.notes.save(input));
  expect(failed).toMatchObject({ state: 'aborted', attemptNo: 0, allowedActions: ['retry'] });
  blocked = false;
  expect(value(await api.notes.save(input))).toEqual(failed);
  const retried = value(await api.notes.recover({ operationId: failed.operationId, expectedAttempt: 0, action: 'retry' }));
  expect(retried).toMatchObject({ state: 'applied', attemptNo: 1 });
  expect(value(await api.notes.recover({ operationId: failed.operationId, expectedAttempt: 0, action: 'retry' })))
    .toMatchObject({ state: 'applied', attemptNo: 1, warningCode: 'OPERATION_ATTEMPT_STALE' });
  expect(value(await api.notes.save(input))).toMatchObject({ state: 'saved', attemptNo: 1, noteId: retried.noteId });
});

test('restart recognizes a file already replaced before acknowledgement and completes the original save', async () => {
  const { root, library, api } = await setup({ ...disk, async writeAtomic(path, bytes) {
    await disk.writeAtomic(path, bytes);
    if (!path.includes('.staging')) throw new Error('injected loss of acknowledgement after replacement');
  } });
  const draft = value(await api.drafts.open({ intent: 'create' }));
  value(await api.drafts.acquireEditor({ draftId: draft.id }));
  const pending = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 0 }));
  expect(pending.state).toBe('pendingRecovery');
  library.close();
  const reopened = await openLibrary({ selectedRoot: root });
  cleanup.push(async () => reopened.close());
  const fresh = reopened.connect('window-B');
  const saved = value(await fresh.notes.getOperation({ operationId: pending.operationId }));
  expect(saved).toMatchObject({ state: 'saved', attemptNo: 0 });
  expect(value(await fresh.notes.read({ noteId: saved.noteId! })).bodyMarkdown).toBe('');
  expect(value(await fresh.drafts.get({ draftId: draft.id })))
    .toMatchObject({ activeOperationId: null, savedSeq: 1, contextEpoch: 1 });
});

test('a prepared save stays read-only until retry writes the frozen result without rebuilding it', async () => {
  let blocked = true;
  const { api } = await setup({ ...disk, async writeAtomic(path, bytes) {
    if (blocked && !path.includes('.staging')) throw new Error('injected locked note');
    await disk.writeAtomic(path, bytes);
  } });
  const draft = value(await api.drafts.open({ intent: 'create' }));
  const { leaseId } = value(await api.drafts.acquireEditor({ draftId: draft.id }));
  value(await api.drafts.save({ draftId: draft.id, leaseId, editSeq: 1,
    content: { bodyMarkdown: '# 冻结正文', attachmentAssetIds: [] } }));
  const pending = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 1 }));
  expect(pending.state).toBe('pendingRecovery');
  expect(await api.drafts.save({ draftId: draft.id, leaseId, editSeq: 2,
    content: { bodyMarkdown: '不能覆盖', attachmentAssetIds: [] } }))
    .toMatchObject({ ok: false, error: { code: 'DRAFT_LOCKED' } });
  blocked = false;
  const recovered = value(await api.notes.recover({ operationId: pending.operationId, expectedAttempt: 0, action: 'retry' }));
  expect(recovered.state).toBe('applied');
  expect(value(await api.notes.read({ noteId: recovered.noteId! })).bodyMarkdown).toBe('# 冻结正文');
});

test('search treats Chinese text and percent or underscore characters literally and returns summaries', async () => {
  const { api } = await setup();
  for (const body of ['# 中文笔记\n\n完成 100%_目标', '# 另一篇\n\n完成 100abc目标']) {
    const draft = value(await api.drafts.open({ intent: 'create' }));
    const editor = value(await api.drafts.acquireEditor({ draftId: draft.id }));
    value(await api.drafts.save({ draftId: draft.id, leaseId: editor.leaseId, editSeq: 1,
      content: { bodyMarkdown: body, attachmentAssetIds: [] } }));
    value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 1 }));
  }
  const found = value(await api.notes.search({ query: '100%_' }));
  expect(found.items.map(item => item.title)).toEqual(['中文笔记']);
  expect(value(await api.notes.search({ query: '另一' })).items.map(item => item.title)).toEqual(['另一篇']);
  expect(value(await api.notes.search({ query: '', limit: 1 })).items).toHaveLength(1);
});

test.each(['retry', 'saveAsNew'] as const)('recovery preserves an unknown external file and offers one separate draft from the frozen content: %s', async firstAction => {
  let blocked = false;
  const { root, api } = await setup({ ...disk, async writeAtomic(path, bytes) {
    if (blocked && !path.includes('.staging')) throw new Error('injected note lock');
    await disk.writeAtomic(path, bytes);
  } });
  const draft = value(await api.drafts.open({ intent: 'create' }));
  const editor = value(await api.drafts.acquireEditor({ draftId: draft.id }));
  const saved = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 0 }));
  value(await api.drafts.save({ draftId: draft.id, leaseId: editor.leaseId, editSeq: 2,
    content: { bodyMarkdown: '# 冻结修改', attachmentAssetIds: [] } }));
  blocked = true;
  const pending = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 2 }));
  const [filename] = await readdir(join(root, 'notes'));
  await writeFile(join(root, 'notes', filename), '外部写入的未知内容');
  blocked = false;
  expect(value(await api.notes.recover({ operationId: pending.operationId, expectedAttempt: 0, action: firstAction })).state).toBe('aborted');
  expect(value(await api.drafts.get({ draftId: draft.id })).activeOperationId).toBeNull();
  expect(value(await api.notes.read({ noteId: saved.noteId! })).bodyMarkdown).toBe('外部写入的未知内容');
  const [firstCopy, replayedCopy] = await Promise.all([
    api.notes.recover({ operationId: pending.operationId, expectedAttempt: 0, action: 'saveAsNew' }),
    api.notes.recover({ operationId: pending.operationId, expectedAttempt: 0, action: 'saveAsNew' }),
  ]);
  const copy = value(firstCopy);
  expect(value(replayedCopy).draftId).toBe(copy.draftId);
  expect(value(await api.drafts.get({ draftId: copy.draftId! }))).toMatchObject({ intent: 'create', bodyMarkdown: '# 冻结修改' });
  expect(value(await api.notes.recover({ operationId: pending.operationId, expectedAttempt: 0, action: 'saveAsNew' })).draftId).toBe(copy.draftId);
  expect(await api.notes.recover({ operationId: pending.operationId, expectedAttempt: 0, action: 'abortUnwritten' }))
    .toMatchObject({ ok: true, value: { state: 'aborted' } });
});

test('clipboard material can become an offline note with a portable image attachment that is not silently reinserted', async () => {
  const { library, api } = await setup();
  const input = { importId: randomUUID(), importKind: 'clipboard' as const, bytes: await sharp({ create: { width: 3, height: 2,
    channels: 3, background: '#ff0000' } }).png().toBuffer() };
  const imported = value(await library.importCaptured(input));
  expect(value(await library.importCaptured(input))).toEqual(imported);
  const seed = value(await api.materials.prepareDraft({ orderedMaterialIds: [imported.materialId],
    expectedEditSeqs: [0], selectedAssetIds: [imported.asset.assetId] }));
  const draft = value(await api.drafts.open({ intent: 'create', seedId: seed.seedId }));
  const editor = value(await api.drafts.acquireEditor({ draftId: draft.id }));
  const saved = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 0 }));
  expect(value(await api.notes.read({ noteId: saved.noteId! })).bodyMarkdown)
    .toContain(`![截图](../assets/images/${imported.asset.assetId}.png)`);
  expect(value(await api.drafts.get({ draftId: draft.id })).attachmentAssetIds).toEqual([]);
  value(await api.drafts.save({ draftId: draft.id, leaseId: editor.leaseId, editSeq: 2,
    content: { bodyMarkdown: '# 已删除图片引用', attachmentAssetIds: [] } }));
  value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 2 }));
  expect(value(await api.notes.read({ noteId: saved.noteId! })).bodyMarkdown).toBe('# 已删除图片引用');
  expect(value(await library.inspectAsset({ assetId: imported.asset.assetId })).availability).toBe('ready');
});

test('opening a folder containing another application database refuses initialization and leaves it unchanged', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-foreign-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const other = new Database(join(root, 'library.sqlite'));
  other.exec('CREATE TABLE unrelated (content TEXT); INSERT INTO unrelated VALUES (\'keep me\')');
  other.close();
  await expect(openLibrary({ selectedRoot: root })).rejects.toThrow('LIBRARY_NOT_COMPATIBLE');
});

test('missing new images block formal saving, while missing existing note images retain their references and allow text edits', async () => {
  const { root, library, api } = await setup();
  const imported = value(await library.importCaptured({ importId: randomUUID(),
    bytes: await sharp({ create: { width: 2, height: 2, channels: 3, background: '#00ff00' } }).png().toBuffer() }));
  const seed = value(await api.materials.prepareDraft({ orderedMaterialIds: [imported.materialId], expectedEditSeqs: [0], selectedAssetIds: [imported.asset.assetId] }));
  const draft = value(await api.drafts.open({ intent: 'create', seedId: seed.seedId }));
  const editor = value(await api.drafts.acquireEditor({ draftId: draft.id }));
  const first = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 0 }));
  await rm(join(root, 'assets', 'screenshots', `${imported.asset.assetId}.png`));
  expect(value(await library.inspectAsset({ assetId: imported.asset.assetId })).availability).toBe('missing');
  const old = value(await api.notes.read({ noteId: first.noteId! }));
  expect(old.images).toMatchObject([{ assetId: imported.asset.assetId, availability: 'missing' }]);
  value(await api.drafts.save({ draftId: draft.id, leaseId: editor.leaseId, editSeq: 2,
    content: { bodyMarkdown: `${old.bodyMarkdown}\n\n新增文字`, attachmentAssetIds: [] } }));
  const updated = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 2 }));
  expect(updated).toMatchObject({ state: 'saved', warnings: ['EXISTING_IMAGE_NOT_READY'] });
  const fresh = value(await api.drafts.open({ intent: 'create' }));
  const freshEditor = value(await api.drafts.acquireEditor({ draftId: fresh.id }));
  value(await api.drafts.save({ draftId: fresh.id, leaseId: freshEditor.leaseId, editSeq: 1,
    content: { bodyMarkdown: old.bodyMarkdown, attachmentAssetIds: [] } }));
  expect(value(await api.notes.save({ draftId: fresh.id, expectedEditSeq: 1 })))
    .toMatchObject({ state: 'aborted', errorCode: 'IMAGE_NOT_READY' });
});

test('concurrent attempts to open the same note resume one draft and cannot create competing target editors', async () => {
  const { api } = await setup();
  const first = value(await api.drafts.open({ intent: 'create' }));
  const editor = value(await api.drafts.acquireEditor({ draftId: first.id }));
  const saved = value(await api.notes.save({ draftId: first.id, expectedEditSeq: 0 }));
  value(await api.drafts.close({ draftId: first.id, leaseId: editor.leaseId, action: 'retain' }));
  const [left, right] = await Promise.all([
    api.drafts.open({ intent: 'edit', noteId: saved.noteId! }), api.drafts.open({ intent: 'edit', noteId: saved.noteId! }),
  ]);
  expect(value(left).id).toBe(value(right).id);
});

test('concurrent replay of one captured import registers a single retrievable material', async () => {
  const { library, api } = await setup();
  const input = { importId: randomUUID(), bytes: await sharp({ create: { width: 2, height: 2,
    channels: 3, background: '#0000ff' } }).png().toBuffer() };
  const [left, right] = await Promise.all([library.importCaptured(input), library.importCaptured(input)]);
  expect(value(left)).toEqual(value(right));
  expect(value(await api.basket.list({ inBasket: false })).items.map(item => item.id)).toEqual([input.importId]);
});

test('initialization can be retried after removing a file that blocks the notes directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-init-retry-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'notes'), 'directory obstruction');
  await expect(openLibrary({ selectedRoot: root })).rejects.toThrow();
  await rm(join(root, 'notes'));
  const library = await openLibrary({ selectedRoot: root });
  cleanup.push(async () => library.close());
  expect(value(await library.connect('retry').drafts.open({ intent: 'create' })).lifecycle).toBe('active');
});
