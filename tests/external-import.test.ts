import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import sharp from 'sharp';
import { openLibrary } from '../src/service/library';
import type { Result } from '../src/shared/contracts';
import { sourceDocument } from '../src/shared/composition';
import { generationFixture } from './support/generation-fixture';

function value<T>(result: Result<T>): T {
  if (!result.ok) throw Error(result.error.code);
  return result.value;
}

test('opening a workspace discovers root and nested notes, then discovers files pasted while it is open', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-pasted-'));
  let library: Awaited<ReturnType<typeof openLibrary>> | undefined;
  try {
    await mkdir(join(root, 'notes', '课题'), { recursive: true });
    await writeFile(join(root, 'README-notes.md'), '# Root note');
    const nested = join(root, 'notes', '课题', 'Existing.md');
    await writeFile(nested, '# Nested note\n\nOriginal text');
    library = await openLibrary({ selectedRoot: root });
    await library.startWatchingNotes();
    const api = library.connect('editor');
    const search = async () => value(await api.notes.search({ query: '' })).items;
    const initial = await search();
    expect(initial.map(note => note.title).sort()).toEqual(['Nested note', 'Root note']);
    const id = initial.find(note => note.title === 'Nested note')!.id;
    expect(value(await library.locateNoteFile({ noteId: id })).path).toBe(nested);
    expect(await readFile(nested, 'utf8')).toBe('# Nested note\n\nOriginal text');
    await writeFile(join(root, 'notes', 'pasted.md'), 'No heading in this file');
    await expect.poll(async () => (await search()).map(note => note.title).sort(), { timeout: 4500 })
      .toEqual(['Nested note', 'Root note', 'pasted']);
    value(await library.reconcileNotes());
    expect((await search()).filter(note => note.title === 'Nested note').map(note => note.id)).toEqual([id]);
  } finally {
    library?.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('an image copied after its notes is registered once and shared by both original relative links', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-pasted-image-'));
  let library: Awaited<ReturnType<typeof openLibrary>> | undefined;
  try {
    await mkdir(join(root, 'notes', 'nested'), { recursive: true });
    const rootBody = '# Root\n\n![Shared](<assets/screens/错误 图.png>)';
    const nestedBody = '# Nested\n\n![Shared][shared]\n\n[shared]: ../../assets/screens/%E9%94%99%E8%AF%AF%20%E5%9B%BE.png';
    await writeFile(join(root, 'Root.md'), rootBody);
    await writeFile(join(root, 'notes', 'nested', 'Nested.md'), nestedBody);
    library = await openLibrary({ selectedRoot: root });
    await library.startWatchingNotes();
    const api = library.connect('editor');
    const notes = value(await api.notes.search({ query: '' })).items;
    expect(notes).toHaveLength(2);
    const imageDir = join(root, 'assets', 'screens'); await mkdir(imageDir);
    const imagePath = join(imageDir, '错误 图.png');
    const bytes = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#335577' } }).png().toBuffer();
    await writeFile(imagePath, bytes);
    const search = async () => value(await api.materials.search({ usage: 'used' })).items;
    await expect.poll(async () => (await search()).map(item => item.name), { timeout: 4500 }).toEqual(['错误 图']);
    const material = (await search())[0];
    const basket = value(await api.basket.list({}));
    expect(await api.materials.remove({ materialIds: [material.id], expectedBasketRevision: basket.basketRevision }))
      .toMatchObject({ ok: false, error: { code: 'MATERIAL_IN_USE' } });
    for (const note of notes) {
      const view = value(await api.notes.read({ noteId: note.id }));
      expect(view.bodyMarkdown).toBe(note.title === 'Root' ? rootBody : nestedBody);
      expect(view.images).toMatchObject([{ assetId: material.originalAssetId, availability: 'ready' }]);
    }
    const group = value(await api.materialCollections.create({ name: 'Imported' }));
    value(await api.materialCollections.updateMemberships({ materialIds: [material.id], changes: [{ collectionId: group.id, included: true }] }));
    await rm(imagePath);
    await expect.poll(async () => value(await api.materials.search({ usage: 'all' })).items, { timeout: 4000 }).toEqual([]);
    expect(await api.materials.get({ materialId: material.id })).toMatchObject({ ok: false, error: { code: 'MATERIAL_NOT_FOUND' } });
    expect(value(await api.materialCollections.list({}))).toMatchObject([{ id: group.id, materialCount: 0 }]);
    for (const note of notes) {
      const view = value(await api.notes.read({ noteId: note.id }));
      expect(view.bodyMarkdown).toBe(note.title === 'Root' ? rootBody : nestedBody);
      expect(view.images).toEqual([]);
    }
    await writeFile(imagePath, bytes);
    value(await library.reconcileNotes());
    const [restored] = await search();
    expect(restored.id).not.toBe(material.id);
    expect(value(await api.images.inspect({ assetId: restored.originalAssetId })).availability).toBe('ready');
    expect(await readFile(imagePath)).toEqual(bytes);
  } finally {
    library?.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('AI uses the image linked by a selected external note block while leaving the approval and source file intact', async () => {
  const f = await generationFixture();
  try {
    const body = '# Imported note\n\n![Diagram][d]\n\n[d]: assets/original.png\n[d]: assets/unsent.png';
    await writeFile(join(f.folder, 'Imported.md'), body);
    await sharp({ create: { width: 3, height: 2, channels: 3, background: '#113366' } }).png().toFile(join(f.folder, 'assets', 'original.png'));
    value(await f.library.reconcileNotes());
    const [note] = value(await f.api.notes.search({ query: 'Imported note' })).items;
    const draft = value(await f.api.drafts.open({ intent: 'edit', noteId: note.id }));
    value(await f.api.drafts.acquireEditor({ draftId: draft.id }));
    expect(draft.selectedAssetIds).toHaveLength(1);
    const imageBlock = sourceDocument(body).blocks.find(block => block.label === 'Diagram')!;
    const preview = value(await f.api.generation.prepare({ draftId: draft.id, expectedDraftSeq: draft.editSeq, configRevision: f.revision,
      purpose: 'screenshot', taskText: '', selectedBlockIds: [imageBlock.id], assetIds: draft.selectedAssetIds }));
    expect(preview.markdown).toBe('![Diagram][d]');
    expect(preview.images).toHaveLength(1);
    const job = value(await f.api.generation.start({ previewId: preview.previewId }));
    expect((await f.wait(job.jobId)).state).toBe('completed');
    const parts = JSON.parse(f.requests[0]).messages[1].content;
    expect(parts[2].text).toContain('![Diagram](image_1)');
    expect(parts.filter((part: { type: string }) => part.type === 'image_url')).toHaveLength(1);
    expect(await readFile(join(f.folder, 'Imported.md'), 'utf8')).toBe(body);
  } finally { await f.close(); }
});
