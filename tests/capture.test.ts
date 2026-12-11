import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { expect, test } from 'vitest';
import { openLibrary } from '../src/service/library';
import { disk } from '../src/service/storage/files';
import type { Result } from '../src/shared/contracts';

function value<T>(result: Result<T>): T { if (!result.ok) throw new Error(result.error.code); return result.value; }
test('confirming a screenshot publishes only the selected pixels as an immutable material original', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-crop-'));
  const library = await openLibrary({ selectedRoot: folder });
  try {
    const red = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#ff0000' } }).png().toBuffer();
    const frame = await sharp({ create: { width: 8, height: 6, channels: 3, background: '#ffffff' } })
      .composite([{ input: red, left: 3, top: 2 }]).png().toBuffer();
    const input = { importId: randomUUID(), bytes: frame, selection: { x: 3.2, y: 2.2, width: 1.1, height: 1.2 }, source: { appName: 'Reader', capturedAt: 123 } };
    const captured = value(await library.importCaptured(input));
    expect(captured.asset).toMatchObject({ width: 2, height: 2, kind: 'original', availability: 'ready' });
    const image = value(await library.readAsset({ assetId: captured.asset.assetId }));
    const pixels = await sharp(image.bytes).removeAlpha().raw().toBuffer();
    expect([...pixels]).toEqual([255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0]);
    expect(value(await library.connect('workbench').materials.get({ materialId: captured.materialId })))
      .toMatchObject({ inBasket: false, source: { appName: 'Reader', capturedAt: 123 } });
    expect(value(await library.importCaptured(input))).toEqual(captured);
  } finally { library.close(); await rm(folder, { recursive: true, force: true }); }
});

test('reopening discards unfinished screenshots and preserves one explicitly written into a draft', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-pending-capture-'));
  let library = await openLibrary({ selectedRoot: folder });
  try {
    const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer();
    const untouched = value(await library.importCaptured({ importId: randomUUID(), bytes, pendingCapture: true }));
    const saved = value(await library.importCaptured({ importId: randomUUID(), bytes, pendingCapture: true }));
    const api = library.connect('overlay');
    expect(value(await api.materials.search({})).items).toEqual([]);
    const seed = value(await api.materials.prepareDraft({ orderedMaterialIds: [saved.materialId], expectedEditSeqs: [0],
      selectedAssetIds: [saved.asset.assetId], trackUsageOnly: true }));
    const draft = value(await api.drafts.open({ intent: 'create', seedId: seed.seedId }));
    library.close(); library = await openLibrary({ selectedRoot: folder });
    const reopened = library.connect('workbench');
    expect(value(await reopened.materials.search({})).items.map(item => item.id)).toEqual([saved.materialId]);
    expect(value(await reopened.drafts.get({ draftId: draft.id })).attachmentAssetIds).toEqual([saved.asset.assetId]);
    expect((await library.readAsset({ assetId: untouched.asset.assetId })).ok).toBe(false);
    expect(await readdir(join(folder, 'assets', 'screenshots'))).toEqual([`${saved.asset.assetId}.png`]);
  } finally { library.close(); await rm(folder, { recursive: true, force: true }); }
});

test('startup removes a capture file written before its material metadata was committed', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-capture-publish-'));
  let library = await openLibrary({ selectedRoot: folder, fileSystem: {
    ...disk,
    async writeAtomic(path, bytes) {
      await disk.writeAtomic(path, bytes);
      if (path.endsWith('.png')) throw Error('Interrupted after the write');
    },
  } });
  try {
    const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer();
    const id = randomUUID();
    expect((await library.importCaptured({ importId: id, bytes, pendingCapture: true })).ok).toBe(false);
    expect(await readdir(join(folder, 'assets', 'screenshots'))).toEqual([`${id}.png`]);
    library.close(); library = await openLibrary({ selectedRoot: folder });
    expect(await readdir(join(folder, 'assets', 'screenshots'))).toEqual([]);
  } finally { library.close(); await rm(folder, { recursive: true, force: true }); }
});
