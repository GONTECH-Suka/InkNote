import { createCanvas, Image, loadImage } from '@napi-rs/canvas';
import Konva from 'konva';
import sharp from 'sharp';
import { expect, test } from 'vitest';
import { renderOutputCanvas } from '../src/renderer/src/images/scene';
import type { OutputTicket } from '../src/shared/images';
import { openLibrary } from '../src/service/library';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Result } from '../src/shared/contracts';

Konva.setCanvasBackend({ name: 'test-native-canvas',
  createCanvas: () => createCanvas(300, 300) as unknown as HTMLCanvasElement,
  createImage: () => new Image() as unknown as HTMLImageElement,
});
test('Konva exports original crop pixels independently of device pixel ratio and excludes crop selection guides', async () => {
  const bytes = await sharp({ create: { width: 100, height: 80, channels: 3, background: '#ffffff' } }).png().toBuffer();
  const image = await loadImage(bytes);
  const ticket: OutputTicket = { ticketId: 'test', sourceAsset: { assetId: 'source', width: 100, height: 80, mime: 'image/png', kind: 'original', availability: 'ready' },
    annotations: { schemaVersion: 1, items: [{ id: 'rect', kind: 'highlight', rect: { x: 10, y: 20, width: 30, height: 20 }, color: '#ff0000', widthPx: 1, opacity: 1 }],
      crops: [{ cropId: 'crop', rect: { x: 5, y: 15, width: 50, height: 40 } }] },
    rect: { x: 5, y: 15, width: 50, height: 40 }, targetWidth: 50, targetHeight: 40,
    spec: { materialId: 'material', editSeq: 1, range: { cropId: 'crop' }, includeAnnotations: true } };
  Konva.pixelRatio = 3;
  try {
    const canvas = renderOutputCanvas(ticket, image as unknown as CanvasImageSource);
    const png = Buffer.from(canvas.toDataURL('image/png').split(',')[1], 'base64');
    const metadata = await sharp(png).metadata();
    expect([metadata.width, metadata.height]).toEqual([50, 40]);
    const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
    expect(pixel(10, 10)).toEqual([255, 0, 0]);
    expect(pixel(0, 0)).toEqual([255, 255, 255]);
    expect(pixel(40, 30)).toEqual([255, 255, 255]);
  } finally { Konva.pixelRatio = 1; }
});

test('failed canvas allocation leaves the interactive canvas pixel ratio unchanged', () => {
  const ticket: OutputTicket = { ticketId: 'failure', sourceAsset: { assetId: 'source', width: 1, height: 1,
    mime: 'image/png', kind: 'original', availability: 'ready' }, annotations: { schemaVersion: 1, items: [], crops: [] },
    rect: { x: 0, y: 0, width: 1, height: 1 }, targetWidth: 1, targetHeight: 1,
    spec: { materialId: 'material', editSeq: 0, range: 'full', includeAnnotations: true } };
  Konva.pixelRatio = 3;
  Konva.setCanvasBackend({ name: 'failing-canvas', createCanvas: () => { throw new Error('CANVAS_ALLOCATION_FAILED'); } });
  try {
    expect(() => renderOutputCanvas(ticket, createCanvas(1, 1) as unknown as CanvasImageSource)).toThrow('CANVAS_ALLOCATION_FAILED');
    expect(Konva.pixelRatio).toBe(3);
  } finally {
    Konva.pixelRatio = 1;
    Konva.setCanvasBackend({ name: 'test-native-canvas', createCanvas: () => createCanvas(300, 300) as unknown as HTMLCanvasElement,
      createImage: () => new Image() as unknown as HTMLImageElement });
  }
});

test('a real Konva annotated image can be published and saved as a portable offline note without changing its original', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-canvas-note-'));
  const library = await openLibrary({ selectedRoot: folder });
  const value = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(result.error.code); return result.value; };
  try {
    const api = library.connect('canvas');
    const bytes = await sharp({ create: { width: 32, height: 24, channels: 3, background: '#ffffff' } }).png().toBuffer();
    const material = value(await library.importCaptured({ importId: randomUUID(), bytes }));
    value(await api.materials.updateAnnotations({ materialId: material.materialId, expectedEditSeq: 0, source: {}, annotations: {
      schemaVersion: 1, items: [{ id: randomUUID(), kind: 'highlight', rect: { x: 4, y: 4, width: 12, height: 12 }, color: '#ff0000', widthPx: 1, opacity: 1 }], crops: [],
    } }));
    const prepared = value(await api.images.prepareOutput({ spec: { materialId: material.materialId, editSeq: 1, range: 'full', includeAnnotations: true } }));
    if (prepared.kind !== 'render') throw new Error('render expected');
    const canvas = renderOutputCanvas(prepared.ticket, await loadImage(bytes) as unknown as CanvasImageSource);
    const png = Buffer.from(canvas.toDataURL('image/png').split(',')[1], 'base64');
    const asset = value(await api.images.completeOutput({ ticketId: prepared.ticket.ticketId, bytes: png }));
    const seed = value(await api.materials.prepareDraft({ orderedMaterialIds: [material.materialId], expectedEditSeqs: [1], selectedAssetIds: [asset.assetId] }));
    const draft = value(await api.drafts.open({ intent: 'create', seedId: seed.seedId }));
    value(await api.drafts.acquireEditor({ draftId: draft.id }));
    const saved = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 0 }));
    expect(saved.state).toBe('saved');
    expect(value(await api.notes.read({ noteId: saved.noteId! })).bodyMarkdown).toContain(`../assets/${asset.assetId}.png`);
    const output = value(await library.readAsset({ assetId: asset.assetId }));
    const pixel = await sharp(output.bytes).extract({ left: 8, top: 8, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
    expect([...pixel]).toEqual([255, 0, 0]);
    const original = value(await library.readAsset({ assetId: material.asset.assetId }));
    expect(Buffer.from(original.bytes)).toEqual(bytes);
  } finally { library.close(); await rm(folder, { recursive: true, force: true }); }
});
