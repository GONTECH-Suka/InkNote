import { randomUUID } from 'node:crypto';
import { mkdtemp, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import sharp from 'sharp';
import { expect, test } from 'vitest';
import { openLibrary } from '../src/service/library';

test('registered images cannot read a notes directory through an assets junction inside the library', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-assets-boundary-'));
  const library = await openLibrary({ selectedRoot: folder }); let junction = false;
  try {
    const bytes = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#ff0000' } }).png().toBuffer();
    const imported = await library.importCaptured({ importId: randomUUID(), bytes });
    if (!imported.ok) throw new Error(imported.error.code);
    const assetId = imported.value.asset.assetId;
    expect(await library.inspectAsset({ assetId })).toMatchObject({ ok: true, value: { availability: 'ready' } });
    await writeFile(join(folder, 'notes', `${assetId}.png`), bytes);
    const movedAssets = join(folder, 'original-assets');
    const rel = relative(folder, movedAssets);
    if (isAbsolute(rel) || rel.startsWith('..')) throw new Error('invalid test directory');
    await rename(join(folder, 'assets'), movedAssets);
    await symlink(join(folder, 'notes'), join(folder, 'assets'), 'junction'); junction = true;
    expect(await library.inspectAsset({ assetId })).toMatchObject({ ok: true, value: { availability: 'unreadable' } });
    expect(await library.readAsset({ assetId })).toMatchObject({ ok: false });
  } finally {
    library.close(); if (junction) await unlink(join(folder, 'assets'));
    await rm(folder, { recursive: true, force: true });
  }
});
