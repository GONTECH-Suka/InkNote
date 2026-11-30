import Database from 'better-sqlite3';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { openLibrary, type Library } from '../src/service/library';
import sharp from 'sharp';

test('opening the delivered v1 format preserves the real Markdown file and recoverable draft while enabling the basket', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-upgrade-'));
  let library: Library | undefined;
  try {
    await mkdir(join(root, 'notes'));
    await writeFile(join(root, 'notes/legacy.md'), '# 升级前笔记\n\n旧正文逐字保留。');
    const fixture = new Database(join(root, 'library.sqlite'));
    fixture.exec(await readFile('tests/fixtures/library-v1.sql', 'utf8'));
    fixture.close();
    library = await openLibrary({ selectedRoot: root, expectedExisting: true });
    const api = library.connect('after-upgrade');
    expect(await api.notes.read({ noteId: '11111111-1111-4111-8111-111111111111' }))
      .toMatchObject({ ok: true, value: { bodyMarkdown: '# 升级前笔记\n\n旧正文逐字保留。' } });
    expect(await api.drafts.resume({ draftId: '22222222-2222-4222-8222-222222222222' }))
      .toMatchObject({ ok: true, value: { bodyMarkdown: '# 未正式保存的旧草稿', editSeq: 2, savedSeq: 1, decisions: [], inputMaterialSeqs: [] } });
    expect(await api.basket.list({})).toMatchObject({ ok: true, value: { basketRevision: 0, items: [] } });
    library.close();
    library = await openLibrary({ selectedRoot: root, expectedExisting: true });
    expect(await library.connect('reopened').drafts.list({ filter: 'resumable' }))
      .toMatchObject({ ok: true, value: { items: [{ id: '22222222-2222-4222-8222-222222222222' }] } });
  } finally { library?.close(); await rm(root, { recursive: true, force: true }); }
});

test('the delivered v2 library keeps material states and original images while gaining derived image outputs', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-upgrade-v2-')); let library: Library | undefined;
  try {
    await mkdir(join(folder, 'assets')); await mkdir(join(folder, 'notes'));
    await writeFile(join(folder, 'notes/legacy.md'), '# 升级前笔记\n\n旧正文');
    const png = await sharp({ create: { width: 4, height: 3, channels: 3, background: '#ffffff' } }).png().toBuffer();
    await writeFile(join(folder, 'assets/33333333-3333-4333-8333-333333333333.png'), png);
    const fixture = new Database(join(folder, 'library.sqlite'));
    fixture.exec(await readFile('tests/fixtures/library-v1.sql', 'utf8'));
    fixture.exec(await readFile('tests/fixtures/library-v2.sql', 'utf8')); fixture.close();
    library = await openLibrary({ selectedRoot: folder, expectedExisting: true });
    const api = library.connect('upgraded');
    expect(await api.materials.get({ materialId: '44444444-4444-4444-8444-444444444444' })).toMatchObject({ ok: true, value: {
      status: 'ignored', editSeq: 7, stateSeq: 4, source: { appName: 'Legacy reader' }, width: 4, height: 3,
    } });
    expect(await api.basket.list({ status: 'ignored' })).toMatchObject({ ok: true, value: { basketRevision: 9 } });
    expect(await api.images.prepareOutput({ spec: { materialId: '44444444-4444-4444-8444-444444444444', editSeq: 7,
      range: { cropId: '55555555-5555-4555-8555-555555555555' }, includeAnnotations: false } }))
      .toMatchObject({ ok: true, value: { kind: 'ready', asset: { kind: 'crop', width: 2, height: 2 } } });
    const original = await library.readAsset({ assetId: '33333333-3333-4333-8333-333333333333' });
    if (!original.ok) throw new Error(original.error.code);
    expect(Buffer.from(original.value.bytes)).toEqual(png);
  } finally { library?.close(); await rm(folder, { recursive: true, force: true }); }
});
