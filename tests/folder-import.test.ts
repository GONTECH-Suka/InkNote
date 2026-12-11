import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import { openLibrary } from '../src/service/library';
import { importWorkspaceBackup } from '../src/service/storage/backup';
import type { Result } from '../src/shared/contracts';

function value<T>(result: Result<T>): T {
  if (!result.ok) throw Error(result.error.code);
  return result.value;
}

test.each(['png', 'svg'])('a Markdown folder keeps its hierarchy and one shared %s image through backup and restore', async extension => {
  const base = await mkdtemp(join(tmpdir(), 'inknote-folder-'));
  const root = join(base, 'workspace'), source = join(root, '课程');
  await mkdir(join(source, 'chapter'), { recursive: true });
  const original = `\uFEFF# Intro\r\n\r\n[Chapter](chapter/Part.md)\r\n\r\n![Diagram](<chapter/概念 图.${extension}>)`;
  await writeFile(join(source, 'Intro.md'), original);
  await writeFile(join(source, 'chapter', 'Part.md'), `# Part\n\n![Shared &amp;copy;][d]\n\n[d]: <%E6%A6%82%E5%BF%B5%20%E5%9B%BE.${extension}> "Caption &amp;copy;"`);
  const image = extension === 'svg' ? Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="3" height="2"><rect width="3" height="2" fill="#335577"/></svg>')
    : await sharp({ create: { width: 3, height: 2, channels: 3, background: '#335577' } }).png().toBuffer();
  await writeFile(join(source, 'chapter', `概念 图.${extension}`), image);
  const library = await openLibrary({ selectedRoot: root, dataRoot: join(base, 'data') });
  try {
    const api = library.connect('editor');
    const preview = value(await library.folderImport.prepare('editor', source));
    expect(preview).toMatchObject({ name: '课程', noteCount: 2, imageCount: 1, issues: [] });
    expect(value(await api.notes.search({ query: '' })).items).toEqual([]);
    const result = value(await library.folderImport.confirm('editor', { id: preview.id, createCollection: true, copyAgain: false }));
    expect(result).toMatchObject({ kind: 'imported', noteCount: 2, imageCount: 1 });
    const notes = value(await api.notes.search({ query: '' })).items;
    expect(notes.map(note => note.title).sort()).toEqual(['Intro', 'Part']);
    const assets = value(await api.materials.search({ usage: 'used' })).items;
    expect(assets).toHaveLength(1);
    for (const note of notes) expect(value(await api.notes.read({ noteId: note.id })).images)
      .toMatchObject([{ assetId: assets[0].originalAssetId, availability: 'ready' }]);
    expect(value(await api.collections.list({}))).toMatchObject([{ name: '课程', noteCount: 2 }]);
    expect(await readFile(join(root, 'notes', '课程', 'Intro.md'), 'utf8')).toMatch(/^\uFEFF# Intro\r\n\r\n\[Chapter\]\(chapter\/Part\.md\)\r\n\r\n!\[Diagram\]/);
    expect(await readFile(join(root, 'notes', '课程', 'chapter', 'Part.md'), 'utf8')).toMatch(/!\[Shared &amp;copy;\].+"Caption &amp;copy;"/);
    expect(await readFile(join(source, 'Intro.md'), 'utf8')).toBe(original);
    const archive = join(base, 'copy.inknote'), restoredRoot = join(base, 'restored');
    await mkdir(restoredRoot);
    value(await library.backup({ destination: archive }));
    await importWorkspaceBackup({ source: archive, targetRoot: restoredRoot, dataRoot: join(base, 'data') });
    const restored = await openLibrary({ selectedRoot: restoredRoot, dataRoot: join(base, 'data') });
    try {
      const imported = restored.connect('restored');
      expect(value(await imported.collections.list({}))).toMatchObject([{ name: '课程', noteCount: 2 }]);
      expect(value(await imported.notes.read({ noteId: notes[0].id })).images).toMatchObject([{ availability: 'ready' }]);
      expect(await readFile(join(restoredRoot, 'assets', extension === 'svg' ? 'svg' : 'images', '课程', 'chapter', `概念 图.${extension}`))).toEqual(image);
    } finally { restored.close(); }
  } finally {
    library.close();
    await rm(base, { recursive: true, force: true });
  }
});

test('SVGs referenced in footnotes are imported, reusable by their escaped path and protected from deletion', async () => {
  const base = await mkdtemp(join(tmpdir(), 'inknote-folder-footnote-'));
  const root = join(base, 'workspace'), source = join(base, 'source');
  await mkdir(root); await mkdir(source);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="6"><rect width="8" height="6"/></svg>');
  await writeFile(join(source, 'diagram).svg'), svg);
  await writeFile(join(source, 'note.md'), '# Original\n\nSee diagram[^d].\n\n[^d]: ![Diagram](<diagram).svg>)');
  const library = await openLibrary({ selectedRoot: root });
  try {
    const api = library.connect('editor');
    const preview = value(await library.folderImport.prepare('editor', source));
    expect(preview).toMatchObject({ noteCount: 1, imageCount: 1, issues: [] });
    const imported = value(await library.folderImport.confirm('editor', { id: preview.id, createCollection: false, copyAgain: false }));
    if (imported.kind !== 'imported') throw Error('Expected a completed import');
    const noteId = imported.notes[0].id, note = value(await api.notes.read({ noteId }));
    const image = note.images[0];
    expect(note.bodyMarkdown).toContain('[^d]: ![Diagram](../../assets/svg/source/diagram%29.svg)');
    expect(image).toMatchObject({ mime: 'image/svg+xml', availability: 'ready' });
    const [material] = value(await api.materials.search({ usage: 'used' })).items;
    const seed = value(await api.materials.prepareDraft({ orderedMaterialIds: [material.id], expectedEditSeqs: [material.editSeq],
      selectedAssetIds: [image.assetId], trackUsageOnly: true }));
    expect(seed.insertionMarkdown).toContain('../assets/svg/source/diagram%29.svg');
    const draft = value(await api.drafts.open({ intent: 'create' }));
    const editor = value(await api.drafts.acquireEditor({ draftId: draft.id }));
    value(await api.drafts.save({ draftId: draft.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: seed.insertionMarkdown, attachmentAssetIds: [] } }));
    const saved = value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 1 }));
    const reused = value(await api.notes.read({ noteId: saved.noteId! }));
    expect(reused.images).toMatchObject([{ assetId: image.assetId, availability: 'ready' }]);
    value(await api.drafts.close({ draftId: draft.id, leaseId: editor.leaseId, action: 'retain' }));
    value(await api.notes.remove({ noteId: reused.id, expectedUpdatedAt: reused.updatedAt }));

    value(await library.reconcileNotes());
    // Reproduce a note indexed by the former parser without changing its file.
    const db = new Database(join(root, 'library.sqlite'));
    try { db.prepare('DELETE FROM note_assets WHERE note_id=?').run(noteId); } finally { db.close(); }
    const basket = value(await api.basket.list({ usage: 'all' }));
    expect(basket.items[0]?.used).toBe(false);
    expect(await api.materials.remove({ materialIds: [material.id], expectedBasketRevision: basket.basketRevision }))
      .toMatchObject({ ok: false, error: { code: 'MATERIAL_IN_USE' } });
    expect(await readFile(join(root, 'assets', 'svg', 'source', 'diagram).svg'))).toEqual(svg);
  } finally { library.close(); await rm(base, { recursive: true, force: true }); }
});

test('moving a workspace during publication resumes rollback when the moved workspace is reopened', async () => {
  const base = await mkdtemp(join(tmpdir(), 'inknote-folder-moved-'));
  const root = join(base, 'workspace'), moved = join(base, 'moved'), source = join(base, 'source'), dataRoot = join(base, 'data');
  await mkdir(root); await mkdir(source);
  await writeFile(join(source, 'one.md'), '# Import\n\n![Image](image.png)\n\n![Vector](diagram.svg)');
  await sharp({ create: { width: 3, height: 2, channels: 3, background: '#fff' } }).png().toFile(join(source, 'image.png'));
  await writeFile(join(source, 'diagram.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="3" height="2"><rect width="3" height="2" fill="#335577"/></svg>');
  let library = await openLibrary({ selectedRoot: root, dataRoot });
  try {
    const preview = value(await library.folderImport.prepare('editor', source));
    expect(preview).toMatchObject({ noteCount: 1, imageCount: 2 });
    const result = await library.folderImport.confirm('editor', { id: preview.id, createCollection: true, copyAgain: false }, progress => {
      if (progress.phase === 'publish' && progress.done === 1) renameSync(root, moved);
    });
    expect(result.ok).toBe(false);
    library.close();
    library = await openLibrary({ selectedRoot: moved, dataRoot });
    await library.startWatchingNotes();
    const api = library.connect('editor');
    expect(value(await api.notes.search({ query: '' })).items).toEqual([]);
    expect(value(await api.collections.list({}))).toEqual([]);
    expect(value(await api.materials.search({})).items).toEqual([]);
    expect((await readdir(moved)).some(name => name.startsWith('.inknote-import-'))).toBe(false);
    const retry = value(await library.folderImport.prepare('editor', source));
    const imported = value(await library.folderImport.confirm('editor', { id: retry.id, createCollection: true, copyAgain: false }));
    expect(imported).toMatchObject({ kind: 'imported', noteCount: 1, imageCount: 2 });
    const body = await readFile(join(moved, 'notes', retry.name, 'one.md'), 'utf8');
    expect(body).toContain(`![Image](../../assets/images/${retry.name}/image.png)`);
    expect(body).toContain(`![Vector](../../assets/svg/${retry.name}/diagram.svg)`);
  } finally { library.close(); await rm(base, { recursive: true, force: true }); }
});

test('a changed source requires confirmation again and a completed import is recognized after reopening', async () => {
  const base = await mkdtemp(join(tmpdir(), 'inknote-folder-changed-'));
  const target = join(base, 'workspace'), source = join(base, 'source'), dataRoot = join(base, 'central');
  await mkdir(target); await mkdir(source);
  const note = join(source, 'one.md');
  await writeFile(note, '# Before');
  let library = await openLibrary({ selectedRoot: target, dataRoot });
  try {
    const first = value(await library.folderImport.prepare('editor', source));
    await writeFile(note, '# After\n\n![Out](../outside.png)\n\n![Missing](Pics/diagram.png)');
    const input = { id: first.id, createCollection: false, copyAgain: false };
    const refreshed = value(await library.folderImport.confirm('editor', input));
    expect(refreshed).toMatchObject({ kind: 'review', preview: { imageCount: 0, issueCount: 2 } });
    expect(value(await library.connect('editor').notes.search({ query: '' })).items).toEqual([]);
    const imported = value(await library.folderImport.confirm('editor', input));
    expect(imported).toMatchObject({ kind: 'imported', noteCount: 1 });
    const copy = await readFile(join(target, 'notes', 'source', 'one.md'), 'utf8');
    expect(copy).toContain('![Missing](../../assets/images/source/Pics/diagram.png)');
    expect(copy).not.toContain('![Out](../outside.png)');
    library.close(); library = await openLibrary({ selectedRoot: target, dataRoot });
    expect(value(await library.folderImport.prepare('editor', source)).previous).toEqual(imported);
    expect(value(await library.folderImport.confirm('editor', input))).toEqual(imported);
    const api = library.connect('editor');
    const [old] = value(await api.notes.search({ query: '' })).items;
    value(await api.notes.remove({ noteId: old.id, expectedUpdatedAt: old.updatedAt }));
    await writeFile(join(target, 'notes', 'source', 'one.md'), '# Unrelated replacement');
    value(await library.reconcileNotes());
    expect(value(await library.folderImport.prepare('editor', source)).previous).toBeUndefined();
  } finally { library.close(); await rm(base, { recursive: true, force: true }); }
});

test('reimporting after deleting a collection reuses its name even when the old note files occupy the folder name', async () => {
  const base = await mkdtemp(join(tmpdir(), 'inknote-folder-collection-name-'));
  const root = join(base, 'workspace'), source = join(base, '课程');
  await mkdir(root); await mkdir(source);
  await writeFile(join(source, 'one.md'), '# Intro');
  const library = await openLibrary({ selectedRoot: root, dataRoot: join(base, 'data') });
  try {
    const api = library.connect('editor');
    const first = value(await library.folderImport.prepare('editor', source));
    value(await library.folderImport.confirm('editor', { id: first.id, createCollection: true, copyAgain: false }));
    const [previous] = value(await api.collections.list({}));
    const conflict = value(await library.folderImport.prepare('editor', source));
    expect(conflict.collectionName).toBe('课程 (2)');
    await library.folderImport.cancel('editor', conflict.id);
    value(await api.collections.remove({ collectionId: previous.id }));
    expect(value(await api.collections.list({}))).toEqual([]);
    const second = value(await library.folderImport.prepare('editor', source));
    expect(second).toMatchObject({ name: '课程 (2)', collectionName: '课程' });
    expect(value(await library.folderImport.confirm('editor', { id: second.id, createCollection: true, copyAgain: true })).kind).toBe('imported');
    expect(value(await api.collections.list({}))).toMatchObject([{ name: '课程', noteCount: 1 }]);
    expect(value(await api.notes.search({ query: '' })).items).toHaveLength(2);
  } finally { library.close(); await rm(base, { recursive: true, force: true }); }
});

test('a source addition or deletion during copy sends the changed plan back for review', async () => {
  const base = await mkdtemp(join(tmpdir(), 'inknote-folder-source-update-'));
  const root = join(base, 'workspace'), source = join(base, 'source');
  await mkdir(root); await mkdir(source);
  await writeFile(join(source, 'first.md'), '# First');
  const library = await openLibrary({ selectedRoot: root, dataRoot: join(base, 'data') });
  try {
    const preview = value(await library.folderImport.prepare('editor', source));
    const input = { id: preview.id, createCollection: false, copyAgain: false };
    const addition = await library.folderImport.confirm('editor', input, progress => {
      if (progress.phase === 'copy' && progress.done === 0) writeFileSync(join(source, 'second.md'), '# Second');
    });
    expect(value(addition)).toMatchObject({ kind: 'review', preview: { noteCount: 2 } });
    const deletion = await library.folderImport.confirm('editor', input, progress => {
      if (progress.phase === 'copy' && progress.done === 1) unlinkSync(join(source, 'second.md'));
    });
    expect(value(deletion)).toMatchObject({ kind: 'review', preview: { noteCount: 1 } });
    expect(value(await library.connect('editor').notes.search({ query: '' })).items).toEqual([]);
    expect(value(await library.folderImport.confirm('editor', input))).toMatchObject({ kind: 'imported', noteCount: 1 });
  } finally { library.close(); await rm(base, { recursive: true, force: true }); }
});

test('import skips hidden folders and rejects lengths after rewrite while resolving Windows link case', async () => {
  const base = await mkdtemp(join(tmpdir(), 'inknote-folder-windows-paths-'));
  const root = join(base, 'workspace'), source = join(base, 'source');
  const hidden = join(source, process.platform === 'win32' ? 'Hidden' : '.hidden'), outside = join(base, 'outside');
  await mkdir(root); await mkdir(hidden, { recursive: true }); await mkdir(outside);
  await writeFile(join(hidden, 'secret.md'), '# Hidden note');
  if (process.platform === 'win32') execFileSync('attrib.exe', ['+H', hidden], { windowsHide: true });
  await symlink(outside, join(source, 'linked'), 'junction');
  await writeFile(join(source, 'Readme.md'), '# Readme\n\n[Chapter](chapter.md)\n\n![Outside](linked/p.png)');
  await writeFile(join(source, process.platform === 'win32' ? 'Chapter.md' : 'chapter.md'), '# Chapter');
  const tail = '\n\n![Image](p.png)';
  await writeFile(join(source, 'long.md'), 'a'.repeat(2_000_000 - tail.length) + tail);
  await sharp({ create: { width: 2, height: 2, channels: 3, background: '#335577' } }).png().toFile(join(source, 'p.png'));
  const library = await openLibrary({ selectedRoot: root, dataRoot: join(base, 'data') });
  try {
    const preview = value(await library.folderImport.prepare('editor', source));
    expect(preview).toMatchObject({ noteCount: 2, imageCount: 0, issueCount: 2, issues: expect.arrayContaining([
      { note: 'long.md', reason: 'noteTooLarge' }, { note: 'Readme.md', reason: 'outsideImage', reference: 'linked/p.png' },
    ]) });
    const result = value(await library.folderImport.confirm('editor', { id: preview.id, createCollection: false, copyAgain: false }));
    expect(result).toMatchObject({ kind: 'imported', noteCount: 2 });
    expect(await readFile(join(root, 'notes', preview.name, 'Readme.md'), 'utf8')).toContain('inknote-unavailable:linked%2Fp.png');
  } finally { library.close(); await rm(base, { recursive: true, force: true }); }
}, 15_000);

test('canceling during copy leaves no notes and a conflicting external file is preserved during rollback', async () => {
  const base = await mkdtemp(join(tmpdir(), 'inknote-folder-race-'));
  const root = join(base, 'workspace'), source = join(base, 'source');
  await mkdir(root); await mkdir(source);
  await writeFile(join(source, 'one.md'), '# First');
  await writeFile(join(source, 'two.md'), '# Second');
  const library = await openLibrary({ selectedRoot: root, dataRoot: join(base, 'data') });
  try {
    const api = library.connect('editor');
    const input = { id: value(await library.folderImport.prepare('editor', source)).id, createCollection: false, copyAgain: false };
    const canceled = await library.folderImport.confirm('editor', input, progress => {
      if (progress.phase === 'copy' && progress.done === 1) void library.folderImport.cancel('editor', input.id);
    });
    expect(canceled).toMatchObject({ ok: false, error: { code: 'CANCELLED' } });
    expect(value(await api.notes.search({ query: '' })).items).toEqual([]);
    const next = value(await library.folderImport.prepare('editor', source));
    const external = join(root, 'notes', 'source', 'two.md');
    const { writeFileSync } = await import('node:fs');
    const conflict = await library.folderImport.confirm('editor', { ...input, id: next.id }, progress => {
      if (progress.phase === 'publish' && progress.done === progress.total) writeFileSync(external, '# External');
    });
    expect(conflict).toMatchObject({ ok: false, error: { code: 'FOLDER_IMPORT_RECOVERY' } });
    expect(await readFile(external, 'utf8')).toBe('# External');
    await expect(readFile(join(root, 'notes', 'source', 'one.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(value(await api.notes.search({ query: '' })).items).toEqual([]);
    const retry = value(await library.folderImport.prepare('editor', source));
    expect(retry).toMatchObject({ name: 'source (2)', issues: expect.arrayContaining([{ note: 'notes/source/two.md', reason: 'recovery' }]) });
    expect(value(await library.folderImport.confirm('editor', { ...input, id: retry.id }))).toMatchObject({ kind: 'imported', noteCount: 2 });
  } finally { library.close(); await rm(base, { recursive: true, force: true }); }
});

test('a rollback preserves a published note that an external editor shortened in place', async () => {
  const base = await mkdtemp(join(tmpdir(), 'inknote-folder-external-edit-'));
  const root = join(base, 'workspace'), source = join(base, 'source');
  await mkdir(root); await mkdir(source);
  await writeFile(join(source, 'one.md'), '# First\n\noriginal ending');
  await writeFile(join(source, 'two.md'), '# Second');
  const library = await openLibrary({ selectedRoot: root, dataRoot: join(base, 'data') });
  try {
    const preview = value(await library.folderImport.prepare('editor', source));
    const first = join(root, 'notes', preview.name, 'one.md'), second = join(root, 'notes', preview.name, 'two.md');
    const { existsSync, writeFileSync } = await import('node:fs');
    let changed = false;
    const result = await library.folderImport.confirm('editor', { id: preview.id, createCollection: false, copyAgain: false }, progress => {
      if (progress.phase !== 'publish' || changed || !existsSync(first)) return;
      changed = true;
      writeFileSync(first, '# First');
      writeFileSync(second, '# External');
    });
    expect(changed).toBe(true);
    expect(result).toMatchObject({ ok: false, error: { code: 'FOLDER_IMPORT_RECOVERY' } });
    expect(await readFile(first, 'utf8')).toBe('# First');
    expect(await readFile(second, 'utf8')).toBe('# External');
  } finally { library.close(); await rm(base, { recursive: true, force: true }); }
});

test('a pending editor save waits for folder publication and writes the same revision afterwards', async () => {
  const base = await mkdtemp(join(tmpdir(), 'inknote-folder-save-'));
  const root = join(base, 'workspace'), source = join(base, 'source');
  await mkdir(root); await mkdir(source); await writeFile(join(source, 'one.md'), '# Imported');
  const library = await openLibrary({ selectedRoot: root, dataRoot: join(base, 'data') });
  try {
    const api = library.connect('editor'), draft = value(await api.drafts.open({ intent: 'create' }));
    const lease = value(await api.drafts.acquireEditor({ draftId: draft.id }));
    const preview = value(await library.folderImport.prepare('editor', source));
    let saved: ReturnType<typeof api.drafts.save> | undefined;
    const response = await library.folderImport.confirm('editor', { id: preview.id, createCollection: false, copyAgain: false }, progress => {
      if (progress.phase === 'publish' && progress.done === 0) saved = api.drafts.save({
        draftId: draft.id, leaseId: lease.leaseId, editSeq: 1, content: { bodyMarkdown: '# Edit while importing', attachmentAssetIds: [] },
      });
    });
    expect(value(response)).toMatchObject({ kind: 'imported', noteCount: 1 });
    expect(value(await saved!)).toMatchObject({ bodyMarkdown: '# Edit while importing' });
    expect(value(await api.notes.save({ draftId: draft.id, expectedEditSeq: 1 }))).toMatchObject({ state: 'saved' });
    expect(value(await api.notes.search({ query: 'Edit while importing' })).items).toHaveLength(1);
  } finally { library.close(); await rm(base, { recursive: true, force: true }); }
});
