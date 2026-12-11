import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import sharp from 'sharp';
import { expect, test } from 'vitest';
import { openLibrary } from '../src/service/library';
import type { Result } from '../src/shared/contracts';

function value<T>(result: Result<T>): T { if (!result.ok) throw Error(result.error.code); return result.value; }

test('registered images cannot read a notes directory through an assets junction inside the library', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-assets-boundary-'));
  const library = await openLibrary({ selectedRoot: folder }); let junction = false;
  try {
    const bytes = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#ff0000' } }).png().toBuffer();
    const imported = await library.importCaptured({ importId: randomUUID(), bytes });
    if (!imported.ok) throw new Error(imported.error.code);
    const assetId = imported.value.asset.assetId;
    expect(await library.inspectAsset({ assetId })).toMatchObject({ ok: true, value: { availability: 'ready' } });
    const movedAssets = join(folder, 'original-assets');
    const rel = relative(folder, movedAssets);
    if (isAbsolute(rel) || rel.startsWith('..')) throw new Error('invalid test directory');
    await rename(join(folder, 'assets'), movedAssets);
    await symlink(join(folder, 'notes'), join(folder, 'assets'), 'junction'); junction = true;
    expect(await library.inspectAsset({ assetId })).toMatchObject({ ok: true, value: { availability: 'unreadable' } });
    await mkdir(join(folder, 'notes', 'screenshots'));
    await writeFile(join(folder, 'notes', 'screenshots', `${assetId}.png`), bytes);
    expect(await library.readAsset({ assetId })).toMatchObject({ ok: false });
  } finally {
    library.close(); if (junction) await unlink(join(folder, 'assets'));
    await rm(folder, { recursive: true, force: true });
  }
});

test('a note cannot read or remove a file behind a notes junction redirected into assets', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-notes-boundary-'));
  const library = await openLibrary({ selectedRoot: folder });
  let junction = false;
  try {
    const api = library.connect('workbench'), draft = value(await api.drafts.open({ intent: 'create' }));
    const { leaseId } = value(await api.drafts.acquireEditor({ draftId: draft.id }));
    const body = '# Original note';
    value(await api.drafts.save({ draftId: draft.id, leaseId, editSeq: 1, content: { bodyMarkdown: body, attachmentAssetIds: [] } }));
    const saved = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 1 }));
    const original = value(await api.notes.read({ noteId: saved.noteId! }));
    const assetPath = join(folder, 'assets', (await readdir(join(folder, 'notes')))[0]);
    await writeFile(assetPath, body);
    await rename(join(folder, 'notes'), join(folder, 'moved-notes'));
    await symlink(join(folder, 'assets'), join(folder, 'notes'), 'junction'); junction = true;
    expect((await api.notes.read({ noteId: original.id })).ok).toBe(false);
    expect((await api.notes.remove({ noteId: original.id, expectedUpdatedAt: original.updatedAt })).ok).toBe(false);
    expect(await readFile(assetPath, 'utf8')).toBe(body);
  } finally {
    library.close(); if (junction) await unlink(join(folder, 'notes'));
    await rm(folder, { recursive: true, force: true });
  }
});
