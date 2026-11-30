import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { expect, test } from 'vitest';
import { openLibrary } from '../src/service/library';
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
