import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import Database from 'better-sqlite3';
import { afterEach, expect, test } from 'vitest';
import { openLibrary } from '../src/service/library';
import type { Result } from '../src/shared/contracts';

function value<T>(result: Result<T>): T { if (!result.ok) throw new Error(result.error.code); return result.value; }
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const clean of cleanup.splice(0).reverse()) await clean(); });
async function setup() {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-output-')); cleanup.push(() => rm(folder, { recursive: true, force: true }));
  const library = await openLibrary({ selectedRoot: folder }); cleanup.push(async () => library.close());
  const bytes = await sharp({ create: { width: 8, height: 6, channels: 3, background: '#ffffff' } }).png().toBuffer();
  const imported = value(await library.importCaptured({ importId: randomUUID(), bytes }));
  return { folder, library, api: library.connect('window-A'), imported, bytes };
}

test('concurrent identical preparations share one output and leave only referenced files', async () => {
  const {folder,api,imported}=await setup();
  const input={spec:{materialId:imported.materialId,editSeq:0,range:'full' as const,includeAnnotations:false,confirmedSize:{width:4,height:3}}};
  const prepared=(await Promise.all(Array.from({length:8},()=>api.images.prepareOutput(input)))).map(value);
  const ids=prepared.map(output=>{if(output.kind!=='ready')throw Error('Expected ready output');return output.asset.assetId;});
  expect(new Set(ids).size).toBe(1);
  expect(await readdir(join(folder,'assets','screenshots'))).toEqual([`${imported.asset.assetId}.png`]);
  expect(await readdir(join(folder,'assets','images'))).toEqual([`${ids[0]}.png`]);
  value(await api.materials.remove({materialIds:[imported.materialId],expectedBasketRevision:value(await api.materials.search({})).basketRevision}));
  expect((await readdir(join(folder,'assets'),{recursive:true,withFileTypes:true})).filter(entry=>entry.isFile())).toEqual([]);
});

test('an existing library regenerates legacy question labels while preserving old note images and reusing current outputs', async () => {
  const { folder, library, api, imported, bytes } = await setup();
  value(await api.materials.updateAnnotations({ materialId: imported.materialId, expectedEditSeq: 0, source: {}, annotations: {
    schemaVersion: 1, crops: [], items: [{ id: randomUUID(), kind: 'question', text: 'Why?', rect: { x: 1, y: 1, width: 4, height: 3 } }],
  } }));
  const spec = { materialId: imported.materialId, editSeq: 1, range: 'full' as const, includeAnnotations: true };
  const first = value(await api.images.prepareOutput({ spec }));
  if (first.kind !== 'render') throw Error('render expected');
  const legacy = value(await api.images.completeOutput({ ticketId: first.ticket.ticketId, bytes }));
  library.close();
  // Compatibility fixture: the previous application stored unversioned output specs.
  const fixture = new Database(join(folder, 'library.sqlite'));
  try { fixture.prepare('UPDATE assets SET output_spec=? WHERE id=?').run(JSON.stringify(spec), legacy.assetId); }
  finally { fixture.close(); }
  const reopened = await openLibrary({ selectedRoot: folder }); cleanup.push(async () => reopened.close());
  const nextApi = reopened.connect('window-A');
  const next = value(await nextApi.images.prepareOutput({ spec }));
  expect(next.kind).toBe('render'); if (next.kind !== 'render') throw Error('legacy labels were reused');
  const current = value(await nextApi.images.completeOutput({ ticketId: next.ticket.ticketId, bytes }));
  expect(current.assetId).not.toBe(legacy.assetId);
  expect(value(await nextApi.images.prepareOutput({ spec }))).toEqual({ kind: 'ready', asset: current });
  expect(Buffer.from(value(await reopened.readAsset({ assetId: legacy.assetId })).bytes)).toEqual(bytes);
});

test('a plain crop is published at original pixel dimensions, reusable, and selectable for an offline draft', async () => {
  const { library, api, imported } = await setup();
  const cropId = randomUUID();
  value(await api.materials.updateAnnotations({ materialId: imported.materialId, expectedEditSeq: 0, source: {},
    annotations: { schemaVersion: 1, items: [], crops: [{ cropId, rect: { x: 2, y: 1, width: 3, height: 2 } }] } }));
  const input = { spec: { materialId: imported.materialId, editSeq: 1, range: { cropId }, includeAnnotations: true } };
  const output = value(await api.images.prepareOutput(input));
  expect(output.kind).toBe('ready'); if (output.kind !== 'ready') throw new Error('render was unnecessary');
  expect(output.asset).toMatchObject({ width: 3, height: 2, kind: 'crop' });
  expect(output.asset.originalAssetId).toBe(imported.asset.assetId);
  expect(value(await api.images.prepareOutput(input))).toEqual(output);
  const seed = value(await api.materials.prepareDraft({ orderedMaterialIds: [imported.materialId], expectedEditSeqs: [1], selectedAssetIds: [output.asset.assetId] }));
  expect(value(await api.drafts.open({ intent: 'create', seedId: seed.seedId })).attachmentAssetIds).toEqual([output.asset.assetId]);
  expect(value(await library.inspectAsset({ assetId: imported.asset.assetId }))).toMatchObject({ width: 8, height: 6, kind: 'original' });
});

test('annotated output needs a window-bound ticket, validates pixel dimensions, and cannot be replayed after completion', async () => {
  const { library, api, imported, bytes } = await setup();
  value(await api.materials.updateAnnotations({ materialId: imported.materialId, expectedEditSeq: 0, source: {}, annotations: {
    schemaVersion: 1, items: [{ id: randomUUID(), kind: 'rect', rect: { x: 1, y: 1, width: 3, height: 2 }, color: '#ff0000', widthPx: 1, opacity: 1 }], crops: [],
  } }));
  const spec = { materialId: imported.materialId, editSeq: 1, range: 'full' as const, includeAnnotations: true };
  const output = value(await api.images.prepareOutput({ spec }));
  expect(output.kind).toBe('render'); if (output.kind !== 'render') throw new Error('annotation rendering was skipped');
  expect(output.ticket).toMatchObject({ targetWidth: 8, targetHeight: 6, rect: { x: 0, y: 0, width: 8, height: 6 } });
  expect(await library.connect('other-window').images.completeOutput({ ticketId: output.ticket.ticketId, bytes }))
    .toMatchObject({ ok: false, error: { code: 'OUTPUT_TICKET_INVALID' } });
  const wrongSize = await sharp({ create: { width: 4, height: 3, channels: 3, background: '#ffffff' } }).png().toBuffer();
  expect(await api.images.completeOutput({ ticketId: output.ticket.ticketId, bytes: wrongSize }))
    .toMatchObject({ ok: false, error: { code: 'OUTPUT_DIMENSIONS_INVALID' } });
  const completed = value(await api.images.completeOutput({ ticketId: output.ticket.ticketId, bytes }));
  expect(completed).toMatchObject({ kind: 'rendered', width: 8, height: 6 });
  expect(await api.images.completeOutput({ ticketId: output.ticket.ticketId, bytes }))
    .toMatchObject({ ok: false, error: { code: 'OUTPUT_TICKET_INVALID' } });
  expect(value(await api.images.prepareOutput({ spec }))).toEqual({ kind: 'ready', asset: completed });
});

test('a ticket cannot publish an old annotation revision or survive its owner disconnecting', async () => {
  const { library, api, imported, bytes } = await setup();
  const annotations = { schemaVersion: 1 as const, items: [{ id: randomUUID(), kind: 'pen' as const,
    points: [1, 1, 5, 4], color: '#ff0000', widthPx: 1 }], crops: [] };
  value(await api.materials.updateAnnotations({ materialId: imported.materialId, expectedEditSeq: 0, annotations, source: {} }));
  const first = value(await api.images.prepareOutput({ spec: { materialId: imported.materialId, editSeq: 1, range: 'full', includeAnnotations: true } }));
  if (first.kind !== 'render') throw new Error('render expected');
  value(await api.materials.updateAnnotations({ materialId: imported.materialId, expectedEditSeq: 1,
    annotations: { ...annotations, items: [{ ...annotations.items[0], color: '#0000ff' }] }, source: {} }));
  expect(await api.images.completeOutput({ ticketId: first.ticket.ticketId, bytes }))
    .toMatchObject({ ok: false, error: { code: 'STALE_MATERIAL' } });
  const second = value(await api.images.prepareOutput({ spec: { materialId: imported.materialId, editSeq: 2, range: 'full', includeAnnotations: true } }));
  if (second.kind !== 'render') throw new Error('render expected');
  library.disconnect('window-A');
  expect(await api.images.completeOutput({ ticketId: second.ticket.ticketId, bytes }))
    .toMatchObject({ ok: false, error: { code: 'OUTPUT_TICKET_INVALID' } });
});

test('cropping cannot silently treat a question region outside the crop as a complete in-crop question', async () => {
  const { api, imported } = await setup(); const cropId = randomUUID();
  value(await api.materials.updateAnnotations({ materialId: imported.materialId, expectedEditSeq: 0, source: {}, annotations: {
    schemaVersion: 1, items: [{ id: randomUUID(), kind: 'question', text: '关注这里', rect: { x: 4, y: 2, width: 3, height: 3 } }],
    crops: [{ cropId, rect: { x: 0, y: 0, width: 5, height: 4 } }],
  } }));
  expect(await api.images.prepareOutput({ spec: { materialId: imported.materialId, editSeq: 1, range: { cropId }, includeAnnotations: true } }))
    .toMatchObject({ ok: false, error: { code: 'CROP_REGIONS_OUTSIDE' } });
});
