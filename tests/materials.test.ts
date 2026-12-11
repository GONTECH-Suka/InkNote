import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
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
  const root = await mkdtemp(join(tmpdir(), 'inknote-materials-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const library = await openLibrary({ selectedRoot: root, fileSystem });
  cleanup.push(async () => library.close());
  const api = library.connect('workbench');
  const importImage = async () => value(await library.importCaptured({ importId: randomUUID(),
    bytes: await sharp({ create: { width: 4, height: 3, channels: 3, background: '#ffffff' } }).png().toBuffer() }));
  return { library, api, root, importImage };
}
test('editing an SVG validates the preview and saves its vector source at the original path', async () => {
  const { api, library, root } = await setup();
  const source = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="8"><rect width="16" height="8"/></svg>';
  const { materialId, asset } = value(await library.importCaptured({ importId: randomUUID(), bytes: Buffer.from(source), fileName: 'diagram.svg', importKind: 'file' }));
  const file = join(root, 'assets', 'svg', `${asset.assetId}.svg`);
  const baseline = value(await api.images.getSvgSource({ materialId }));
  expect(baseline.source).toBe(source);
  const edited = source.replace('width="16"', 'width="24"');
  const preview = value(await api.images.previewSvg({ source: edited }));
  expect(await sharp(preview).metadata()).toMatchObject({ format: 'png', width: 24, height: 8 });
  expect((await api.images.previewSvg({ source: '<svg' })).ok).toBe(false);
  expect((await api.images.saveSvg({ materialId, expectedRevision: baseline.revision, source: '<svg' })).ok).toBe(false);
  expect(await readFile(file, 'utf8')).toBe(source);

  const saved = value(await api.images.saveSvg({ materialId, expectedRevision: baseline.revision, source: edited }));
  expect(saved.material).toMatchObject({ originalAssetId: asset.assetId, mime: 'image/svg+xml', width: 24, height: 8, editSeq: 1 });
  expect(await readFile(file, 'utf8')).toBe(edited);
  expect(value(await api.images.getSvgSource({ materialId }))).toEqual({ revision: saved.revision, source: edited });
  const prepared = value(await api.materials.prepareDraft({ orderedMaterialIds: [materialId], expectedEditSeqs: [1], selectedAssetIds: [asset.assetId], trackUsageOnly: true }));
  expect(prepared.insertionMarkdown).toContain(`../assets/svg/${asset.assetId}.svg`);
  const external = edited.replace('height="8"', 'height="12"');
  await writeFile(file, external);
  expect(await api.images.saveSvg({ materialId, expectedRevision: saved.revision, source })).toMatchObject({ ok: false, error: { code: 'SVG_SOURCE_CHANGED' } });
  expect(await readFile(file, 'utf8')).toBe(external);
});

test('a registered SVG damaged on disk can be repaired in the source editor', async () => {
  const { api, library, root } = await setup();
  const source = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="8"><rect width="16" height="8"/></svg>';
  const { materialId, asset } = value(await library.importCaptured({ importId: randomUUID(), bytes: Buffer.from(source), fileName: 'diagram.svg', importKind: 'file' }));
  const file = join(root, 'assets', 'svg', `${asset.assetId}.svg`);
  const damaged = source.slice(0, -6);
  await writeFile(file, damaged);
  const baseline = value(await api.images.getSvgSource({ materialId }));
  expect(baseline.source).toBe(damaged);
  expect((await api.images.previewSvg({ source: damaged })).ok).toBe(false);
  expect((await api.images.saveSvg({ materialId, expectedRevision: baseline.revision, source: damaged })).ok).toBe(false);
  expect((await api.images.saveSvg({ materialId, expectedRevision: baseline.revision, source })).ok).toBe(true);
  expect(await readFile(file, 'utf8')).toBe(source);
});

test('saving an SVG preserves external edits made while the replacement is staged', async () => {
  const source = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="8"></svg>';
  const external = source.replace('height="8"', 'height="12"');
  let writeCompetingEdit: (() => Promise<void>) | undefined = undefined;
  const { api, library, root } = await setup({
    ...disk,
    async writeAtomic(path, bytes, beforeReplace) {
      await writeCompetingEdit?.();
      await disk.writeAtomic(path, bytes, beforeReplace);
    },
  });
  const { materialId, asset } = value(await library.importCaptured({ importId: randomUUID(), bytes: Buffer.from(source), fileName: 'diagram.svg', importKind: 'file' }));
  const baseline = value(await api.images.getSvgSource({ materialId }));
  const file = join(root, 'assets', 'svg', `${asset.assetId}.svg`);
  writeCompetingEdit = () => writeFile(file, external);
  const result = await api.images.saveSvg({ materialId, expectedRevision: baseline.revision, source: source.replace('width="16"', 'width="24"') });
  expect(result).toMatchObject({ ok: false, error: { code: 'SVG_SOURCE_CHANGED' } });
  expect(await readFile(file, 'utf8')).toBe(external);
});

test('SVG inspection, save retries and reconciliation use the dimensions of the current file', async () => {
  const { api, library, root } = await setup();
  const source = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="8"></svg>';
  const { materialId, asset } = value(await library.importCaptured({ importId: randomUUID(), bytes: Buffer.from(source), fileName: 'diagram.svg', importKind: 'file' }));
  const file = join(root, 'assets', 'svg', `${asset.assetId}.svg`);
  const baseline = value(await api.images.getSvgSource({ materialId }));
  const edited = source.replace('width="16"', 'width="24"');
  await writeFile(file, edited);
  expect(value(await api.images.inspect({ assetId: asset.assetId }))).toMatchObject({ width: 24, height: 8 });
  const saved = value(await api.images.saveSvg({ materialId, expectedRevision: baseline.revision, source: edited }));
  expect(saved.material).toMatchObject({ width: 24, height: 8, editSeq: 1 });
  expect(value(await api.images.saveSvg({ materialId, expectedRevision: baseline.revision, source: edited }))).toEqual(saved);
  await writeFile(file, edited.replace('height="8"', 'height="12"'));
  value(await library.reconcileNotes());
  expect(value(await api.materials.get({ materialId }))).toMatchObject({ width: 24, height: 12 });
});
test('multiple questions share one Markdown heading and use numbered entries that identify their image regions', async () => {
  const { api, importImage } = await setup(); const image = await importImage();
  value(await api.materials.updateAnnotations({ materialId: image.materialId, expectedEditSeq: 0, source: {}, annotations: {
    schemaVersion: 1, crops: [], items: [
      { id: randomUUID(), kind: 'pen', points: [0,0,1,1], color: '#ff0000', widthPx: 1 },
      { id: randomUUID(), kind: 'question', text: '框内为什么这样设计？', rect: { x: 0, y: 0, width: 2, height: 2 } },
      { id: randomUUID(), kind: 'comment', text: '这是我的理解' },
      { id: randomUUID(), kind: 'question', text: '与整张图有什么关系？' },
      { id: randomUUID(), kind: 'question', text: '请解释圈画的连接', rect: { x: 1, y: 1, width: 2, height: 1 } },
    ],
  } }));
  const seed = value(await api.materials.prepareDraft({ orderedMaterialIds: [image.materialId], expectedEditSeqs: [1], selectedAssetIds: [image.asset.assetId], trackUsageOnly: true }));
  const file = value(await api.drafts.open({ intent: 'create', seedId: seed.seedId }));
  expect(file.bodyMarkdown.match(/^### 用户问题$/gm)).toHaveLength(1);
  expect(file.bodyMarkdown.match(/^### 用户批注$/gm)).toHaveLength(1);
  expect(file.bodyMarkdown).toContain('Q1 · 所选区域'); expect(file.bodyMarkdown).toContain('Q2 · 整张图片'); expect(file.bodyMarkdown).toContain('Q3 · 所选区域'); expect(file.bodyMarkdown).toContain('C1 · 整张图片');
  const editor = value(await api.drafts.acquireEditor({ draftId: file.id })); const saved = value(await api.notes.save({ draftId: file.id, expectedEditSeq: editor.draft.editSeq }));
  expect(value(await api.notes.read({ noteId: saved.noteId! })).bodyMarkdown.match(/^### 用户问题$/gm)).toHaveLength(1);
});

test('existing-note insertion groups each image with its own annotations and keeps the next image outside that section', async () => {
  const { api, importImage } = await setup(), first = await importImage(), second = await importImage();
  value(await api.materials.updateAnnotations({ materialId: first.materialId, expectedEditSeq: 0, source: {}, annotations: {
    schemaVersion: 1, crops: [], items: [{ id: randomUUID(), kind: 'comment', text: '仅属于第一张图片' }],
  } }));
  const prepared = value(await api.materials.prepareDraft({ orderedMaterialIds: [first.materialId, second.materialId], expectedEditSeqs: [1, 0],
    selectedAssetIds: [second.asset.assetId, first.asset.assetId], trackUsageOnly: true }));
  expect(prepared.insertionMarkdown).toBe(`## 素材 1\n\n![素材 1](../assets/screenshots/${first.asset.assetId}.png)\n\n### 用户批注\n\n1. **C1 · 整张图片**\n\n   仅属于第一张图片\n\n## 素材 2\n\n![素材 2](../assets/screenshots/${second.asset.assetId}.png)`);
});

test('an unfinished material organization groups its inputs and can be resumed without creating a note', async () => {
  const { api, library, root, importImage } = await setup();
  const first = await importImage(), second = await importImage();
  for (const [material, text] of [[first, '第一张图为什么下降？'], [second, '第二张图的观察']] as const) {
    value(await api.materials.updateAnnotations({ materialId: material.materialId, expectedEditSeq: 0, source: {}, annotations: {
      schemaVersion: 1, crops: [], items: [{ id: randomUUID(), kind: 'question', text }],
    } }));
  }
  const seed = value(await api.materials.prepareDraft({ orderedMaterialIds: [first.materialId, second.materialId], expectedEditSeqs: [1, 1],
    selectedAssetIds: [first.asset.assetId, second.asset.assetId], trackUsageOnly: true }));
  const source = value(await api.drafts.open({ intent: 'create', seedId: seed.seedId, organizeMaterials: true }));
  expect(source).toMatchObject({ materialOrganization: true, targetNoteId: null, attachmentAssetIds: [],
    selectedAssetIds: [first.asset.assetId, second.asset.assetId] });
  expect(source.bodyMarkdown).toMatch(/素材 1[\s\S]*第一张图为什么下降？[\s\S]*素材 2[\s\S]*第二张图的观察/);
  const { leaseId } = value(await api.drafts.acquireEditor({ draftId: source.id }));
  expect(await api.notes.save({ draftId: source.id, expectedEditSeq: 0 })).toMatchObject({ ok: false });
  value(await api.drafts.close({ draftId: source.id, leaseId, action: 'retain' }));
  library.close();
  const reopened = await openLibrary({ selectedRoot: root }); cleanup.push(async () => reopened.close());
  const restored = reopened.connect('workbench');
  expect(value(await restored.drafts.list({ filter: 'resumable' })).items).toEqual([expect.objectContaining({ id: source.id, materialOrganization: true })]);
  expect(value(await restored.drafts.resume({ draftId: source.id })).bodyMarkdown).toBe(source.bodyMarkdown);
  expect(value(await restored.notes.search({ query: '' })).items).toEqual([]);
  value(await restored.drafts.acquireEditor({ draftId: source.id }));
  const destination = value(await restored.drafts.open({ intent: 'create' }));
  value(await restored.drafts.acquireEditor({ draftId: destination.id }));
  const input = { draftId: source.id, targetDraftId: destination.id, expectedTargetEditSeq: 0, markdown: '采用这段结果。' };
  const [firstAdoption, retry] = await Promise.all([restored.drafts.adoptMaterialOrganization(input), restored.drafts.adoptMaterialOrganization(input)]);
  expect(value(firstAdoption)).toEqual(value(retry));
  expect(value(retry).bodyMarkdown).toBe('采用这段结果。');
  expect(value(await restored.drafts.list({ filter: 'resumable' })).items.map(item => item.id)).toEqual([destination.id]);
});

test('saving a recovery copy clears the original material decisions before the original operation is retried', async () => {
  let blocked = true;
  const { api, importImage } = await setup({ ...disk, async writeAtomic(path, bytes) {
    if (blocked && !path.includes('.staging') && path.endsWith('.md')) throw new Error('locked');
    await disk.writeAtomic(path, bytes);
  } });
  const image = await importImage();
  const seed = value(await api.materials.prepareDraft({ orderedMaterialIds: [image.materialId], expectedEditSeqs: [0], selectedAssetIds: [image.asset.assetId] }));
  const draft = value(await api.drafts.open({ intent: 'create', seedId: seed.seedId }));
  const editor = value(await api.drafts.acquireEditor({ draftId: draft.id }));
  value(await api.drafts.save({ draftId: draft.id, leaseId: editor.leaseId, editSeq: 1, content: {
    bodyMarkdown: draft.bodyMarkdown, attachmentAssetIds: draft.attachmentAssetIds,
    decisions: [{ materialId: image.materialId, decision: 'adopt', expectedEditSeq: 0, expectedStateSeq: 0 }],
  } }));
  const operation = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 1 }));
  expect(operation.state).toBe('pendingRecovery');
  const copy = value(await api.notes.recover({ operationId: operation.operationId, expectedAttempt: 0, action: 'saveAsNew' }));
  expect(value(await api.drafts.get({ draftId: draft.id })).decisions).toEqual([]);
  expect(value(await api.drafts.get({ draftId: copy.draftId! })).decisions).toEqual([]);
  blocked = false;
  expect(value(await api.notes.recover({ operationId: operation.operationId, expectedAttempt: 0, action: 'retry' })).state).toBe('applied');
  expect(value(await api.materials.get({ materialId: image.materialId }))).toMatchObject({ status: 'pending', stateSeq: 0 });
});

test('materials can be included, ignored and removed independently, and their images survive a library restart', async () => {
  const { library, api, root, importImage } = await setup();
  const imported = await importImage();
  expect(value(await api.materials.get({ materialId: imported.materialId })))
    .toMatchObject({ status: 'pending', inBasket: false, editSeq: 0, stateSeq: 0 });
  const initial = value(await api.basket.list({}));
  expect(initial.items).toEqual([]);
  const included = value(await api.basket.update({ action: 'include', materialIds: [imported.materialId], expectedBasketRevision: initial.basketRevision }));
  value(await api.materials.setStatus({ materialId: imported.materialId, expectedEditSeq: 0, expectedStateSeq: 0, status: 'ignored' }));
  value(await api.basket.update({ action: 'remove', materialIds: [imported.materialId], expectedBasketRevision: included.basketRevision }));
  library.close();
  const reopened = await openLibrary({ selectedRoot: root, expectedExisting: true });
  cleanup.push(async () => reopened.close());
  const fresh = reopened.connect('new-window');
  expect(value(await fresh.basket.list({ status: 'ignored', inBasket: false })).items)
    .toMatchObject([{ id: imported.materialId, status: 'ignored', stateSeq: 1 }]);
  expect(value(await reopened.inspectAsset({ assetId: imported.asset.assetId })).availability).toBe('ready');
});

test('filtered reordering preserves unselected slots and rejects an outdated revision after another image is included', async () => {
  const { api, importImage } = await setup();
  const a = await importImage(); const b = await importImage(); const c = await importImage();
  const first = value(await api.basket.update({ action: 'include', materialIds: [a.materialId, b.materialId, c.materialId], expectedBasketRevision: 0 }));
  value(await api.materials.setStatus({ materialId: b.materialId, expectedEditSeq: 0, expectedStateSeq: 0, status: 'ignored' }));
  const d = await importImage();
  const latest = value(await api.basket.update({ action: 'include', materialIds: [d.materialId], expectedBasketRevision: first.basketRevision }));
  const reorder = { action: 'reorder' as const, materialIds: [a.materialId, c.materialId], orderedIds: [c.materialId, a.materialId], expectedBasketRevision: first.basketRevision };
  expect(await api.basket.update(reorder)).toMatchObject({ ok: false, error: { code: 'BASKET_STALE' } });
  value(await api.basket.update({ ...reorder, expectedBasketRevision: latest.basketRevision }));
  const all = await Promise.all([a, b, c, d].map(async entry => value(await api.materials.get({ materialId: entry.materialId }))));
  expect(all.sort((left, right) => left.basketOrder - right.basketOrder).map(entry => entry.id))
    .toEqual([c.materialId, b.materialId, a.materialId, d.materialId]);
  const page = value(await api.basket.list({ limit: 2 }));
  expect(page.items.map(item => item.id)).toEqual([c.materialId, a.materialId]);
  expect(value(await api.basket.list({ limit: 2, cursor: page.nextCursor })).items.map(item => item.id)).toEqual([d.materialId]);
});

test('editing ignored material makes its new content pending and a repeated edit cannot advance sequences twice', async () => {
  const { api, importImage } = await setup();
  const imported = await importImage();
  value(await api.materials.setStatus({ materialId: imported.materialId, expectedEditSeq: 0, expectedStateSeq: 0, status: 'ignored' }));
  const input = { materialId: imported.materialId, expectedEditSeq: 0, source: { appName: 'Reader' },
    annotations: { schemaVersion: 1 as const, items: [{ id: randomUUID(), kind: 'question' as const, text: '这一部分如何理解？' }], crops: [] } };
  const updated = value(await api.materials.updateAnnotations(input));
  expect(updated).toMatchObject({ status: 'pending', editSeq: 1, stateSeq: 2, annotations: input.annotations });
  expect(value(await api.materials.updateAnnotations(input))).toEqual(updated);
  expect(await api.materials.updateAnnotations({ ...input, source: { appName: 'Another reader' } }))
    .toMatchObject({ ok: false, error: { code: 'STALE_MATERIAL' } });
  expect(await api.materials.updateAnnotations({ ...input, expectedEditSeq: 1,
    annotations: { ...input.annotations, crops: [{ cropId: randomUUID(), rect: { x: 0, y: 0, width: 100, height: 100 } }] } }))
    .toMatchObject({ ok: false, error: { code: 'INVALID_ANNOTATIONS' } });
});

test('offline input is frozen and material decisions apply only after formal success without adopting newer content', async () => {
  let blocked = true;
  const { api, importImage } = await setup({ ...disk, async writeAtomic(path, bytes) {
    if (blocked && path.includes('.staging')) throw new Error('injected full disk');
    await disk.writeAtomic(path, bytes);
  } });
  const a = await importImage(); const b = await importImage(); const unselected = await importImage();
  const questionId = randomUUID();
  const content = { schemaVersion: 1 as const, items: [{ id: questionId, kind: 'question' as const, text: '原始问题原文' }], crops: [] };
  value(await api.materials.updateAnnotations({ materialId: a.materialId, expectedEditSeq: 0, annotations: content, source: {} }));
  const seed = value(await api.materials.prepareDraft({ orderedMaterialIds: [a.materialId, b.materialId], expectedEditSeqs: [1, 0], selectedAssetIds: [a.asset.assetId, b.asset.assetId] }));
  value(await api.materials.updateAnnotations({ materialId: a.materialId, expectedEditSeq: 1,
    annotations: { ...content, items: [{ ...content.items[0], text: '较新问题原文' }] }, source: {} }));
  const draft = value(await api.drafts.open({ intent: 'create', seedId: seed.seedId }));
  expect(draft.bodyMarkdown).toContain('原始问题原文');
  expect(draft.bodyMarkdown).not.toContain('较新问题原文');
  const editor = value(await api.drafts.acquireEditor({ draftId: draft.id }));
  value(await api.drafts.save({ draftId: draft.id, leaseId: editor.leaseId, editSeq: 1, content: {
    bodyMarkdown: draft.bodyMarkdown, attachmentAssetIds: draft.attachmentAssetIds, decisions: [
      { materialId: a.materialId, decision: 'adopt', expectedEditSeq: 2, expectedStateSeq: 0 },
      { materialId: b.materialId, decision: 'ignore', expectedEditSeq: 0, expectedStateSeq: 0 },
    ],
  } }));
  const failed = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 1 }));
  expect(failed.state).toBe('aborted');
  expect(value(await api.materials.get({ materialId: b.materialId }))).toMatchObject({ status: 'pending', stateSeq: 0 });
  blocked = false;
  expect(value(await api.notes.recover({ operationId: failed.operationId, expectedAttempt: 0, action: 'retry' })).state).toBe('applied');
  const saved = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 1 }));
  expect(saved.warnings).toContain('MATERIAL_CONTENT_CHANGED');
  expect(value(await api.materials.get({ materialId: a.materialId }))).toMatchObject({ status: 'pending', stateSeq: 0 });
  expect(value(await api.materials.get({ materialId: b.materialId }))).toMatchObject({ status: 'ignored', stateSeq: 1 });
  expect(value(await api.materials.get({ materialId: unselected.materialId }))).toMatchObject({ status: 'pending', stateSeq: 0 });
  expect(value(await api.drafts.get({ draftId: draft.id }))).toMatchObject({ decisions: [], inputMaterialSeqs: [] });
});

test('save recovery adopts unchanged material once and preserves a newer independent ignore decision', async () => {
  let blockNotes = false;
  const { api, importImage } = await setup({ ...disk, async writeAtomic(path, bytes) {
    if (blockNotes && path.includes(`${join('notes', '')}`) && !path.includes('.staging')) throw new Error('injected file lock');
    await disk.writeAtomic(path, bytes);
  } });
  const a = await importImage(); const b = await importImage();
  const seed = value(await api.materials.prepareDraft({ orderedMaterialIds: [a.materialId, b.materialId], expectedEditSeqs: [0, 0], selectedAssetIds: [a.asset.assetId, b.asset.assetId] }));
  const draft = value(await api.drafts.open({ intent: 'create', seedId: seed.seedId }));
  const editor = value(await api.drafts.acquireEditor({ draftId: draft.id }));
  value(await api.drafts.save({ draftId: draft.id, leaseId: editor.leaseId, editSeq: 1, content: {
    bodyMarkdown: draft.bodyMarkdown, attachmentAssetIds: draft.attachmentAssetIds,
    decisions: [a, b].map(item => ({ materialId: item.materialId, decision: 'adopt' as const, expectedEditSeq: 0, expectedStateSeq: 0 })),
  } }));
  blockNotes = true;
  const pending = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 1 }));
  expect(pending.state).toBe('pendingRecovery');
  value(await api.materials.setStatus({ materialId: b.materialId, expectedEditSeq: 0, expectedStateSeq: 0, status: 'ignored' }));
  blockNotes = false;
  expect(value(await api.notes.recover({ operationId: pending.operationId, expectedAttempt: 0, action: 'retry' })).state).toBe('applied');
  expect(value(await api.materials.get({ materialId: a.materialId }))).toMatchObject({ status: 'adopted', stateSeq: 1 });
  expect(value(await api.materials.get({ materialId: b.materialId }))).toMatchObject({ status: 'ignored', stateSeq: 1 });
  const replay = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 1 }));
  expect(replay.warnings).toContain('MATERIAL_DECISION_CHANGED');
  expect(value(await api.materials.get({ materialId: a.materialId })).stateSeq).toBe(1);
});
