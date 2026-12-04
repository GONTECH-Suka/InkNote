const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { mkdir, mkdtemp, readdir, readFile, realpath, rename, writeFile, rm } = require('node:fs/promises');
const Database = require('better-sqlite3');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

function launch(folder, existing = false, dataRoot, importSource) {
  const epoch = randomUUID(); let stderr = '';
  const child = fork(resolve('scripts/utility-node-harness.cjs'), [resolve(process.env.INKNOTE_SERVICE_BUNDLE || 'out/main/service.js'), folder, epoch, existing ? '1' : '0', ...(dataRoot ? [dataRoot] : []), ...(importSource ? [importSource] : [])],
    { windowsHide: true, serialization: 'advanced', stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  child.stderr.on('data', bytes => { stderr += bytes; }); child.stdout.resume();
  const requests = new Map();
  const ready = new Promise((resolveReady, reject) => {
    const timer = setTimeout(() => reject(new Error('built service startup timed out')), 5000);
    child.on('message', message => {
      if (message.type === 'ready') { clearTimeout(timer); resolveReady(); return; }
      if (message.type === 'startupFailed') { clearTimeout(timer); reject(new Error(message.error.code)); return; }
      const request = requests.get(message.requestId);
      if (request) { clearTimeout(request.timer); requests.delete(message.requestId); request.resolve(message.result); }
    });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`built service exited ${code}: ${stderr}`)); });
    child.once('error', cause => { clearTimeout(timer); reject(cause); });
  });
  return {
    ready,
    async call(command, payload) {
      const requestId = randomUUID();
      const result = await new Promise((resolveRequest, reject) => {
        const timer = setTimeout(() => reject(new Error('built service command timed out')), 5000);
        requests.set(requestId, { resolve: resolveRequest, timer });
        child.send({ requestId, epoch, owner: 'compiled-test', command, payload });
      });
      assert.equal(result.ok, true, JSON.stringify(result)); return result.value;
    },
    async stop() {
      for (const request of requests.values()) clearTimeout(request.timer);
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, 'exit'); child.kill(); await exited;
    },
  };
}

test('the packaged worker detects external edits and commits an explicitly reviewed merge', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-built-external-')); let service;
  try {
    service = launch(folder); await service.ready;
    const draft = await service.call('drafts.open', { intent: 'create' });
    const editor = await service.call('drafts.acquireEditor', { draftId: draft.id });
    await service.call('drafts.save', { draftId: draft.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: '# Original', attachmentAssetIds: [] } });
    const saved = await service.call('notes.save', { draftId: draft.id, expectedEditSeq: 1 });
    const path = join(folder, 'notes', (await readdir(join(folder, 'notes')))[0]);
    assert.equal((await service.call('locateNoteFile', { noteId: saved.noteId })).path, await realpath(path));
    await writeFile(path, '# Agent');
    await service.call('drafts.save', { draftId: draft.id, leaseId: editor.leaseId, editSeq: 3, content: { bodyMarkdown: '# Local', attachmentAssetIds: [] } });
    await assert.rejects(() => service.call('notes.save', { draftId: draft.id, expectedEditSeq: 3 }), /EXTERNAL_CHANGE/);
    assert.equal(await readFile(path, 'utf8'), '# Agent');
    const state = await service.call('notes.getExternalState', { draftId: draft.id });
    await service.call('notes.resolveExternalChange', { draftId: draft.id, expectedEditSeq: 3, diskRevision: state.diskRevision, resolutionId: randomUUID(), action: 'merge', bodyMarkdown: '# Merged' });
    assert.equal((await service.call('notes.read', { noteId: saved.noteId })).bodyMarkdown, '# Merged');
    assert.equal((await service.call('notes.getExternalRecovery', { draftId: draft.id })).bodyMarkdown, '# Local');
  } finally { await service?.stop(); await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('the production service build saves, reopens and deletes a note in a Chinese path', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-built-中文-')); let service;
  try {
    service = launch(folder); await service.ready;
    const draft = await service.call('drafts.open', { intent: 'create' });
    const editor = await service.call('drafts.acquireEditor', { draftId: draft.id });
    await service.call('drafts.save', { draftId: draft.id, leaseId: editor.leaseId, editSeq: 1,
      content: { bodyMarkdown: '# 构建回归\n\n独立服务可读写中文目录。', attachmentAssetIds: [] } });
    const saved = await service.call('notes.save', { draftId: draft.id, expectedEditSeq: 1 });
    assert.equal(saved.state, 'saved');
    await service.stop(); service = launch(folder, true); await service.ready;
    const note = await service.call('notes.read', { noteId: saved.noteId });
    assert.equal(note.bodyMarkdown, '# 构建回归\n\n独立服务可读写中文目录。');
    await service.call('notes.remove', { noteId: note.id, expectedUpdatedAt: note.updatedAt });
    await service.stop(); service = launch(folder, true); await service.ready;
    assert.deepEqual((await service.call('notes.search', { query: '' })).items, []);
  } finally { await service?.stop(); await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('the production worker uses central storage, reopens a moved workspace and imports its backup independently', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-built-central-'));
  const data = join(folder, 'data'), original = join(folder, 'original'), moved = join(folder, 'moved'), imported = join(folder, 'imported');
  let service;
  try {
    await mkdir(original); await mkdir(imported);
    service = launch(original, false, data); await service.ready;
    const draft = await service.call('drafts.open', { intent: 'create' });
    const editor = await service.call('drafts.acquireEditor', { draftId: draft.id });
    await service.call('drafts.save', { draftId: draft.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: '# 安装版数据回归', attachmentAssetIds: [] } });
    const saved = await service.call('notes.save', { draftId: draft.id, expectedEditSeq: 1 });
    const backup = join(folder, 'backup.inknote'); await service.call('backupWorkspace', { destination: backup });
    assert.equal((await readdir(original)).includes('library.sqlite'), false);
    await service.stop(); await rename(original, moved);
    service = launch(moved, false, data); await service.ready;
    assert.equal((await service.call('notes.read', { noteId: saved.noteId })).bodyMarkdown, '# 安装版数据回归');
    await service.stop(); service = launch(imported, false, data, backup); await service.ready;
    assert.equal((await service.call('notes.read', { noteId: saved.noteId })).bodyMarkdown, '# 安装版数据回归');
    assert.equal((await readdir(data)).filter(name => name.endsWith('.sqlite')).length, 1);
  } finally { await service?.stop(); await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('the shipped native image libraries can import, crop and read an image', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-built-image-')); let service;
  try {
    service = launch(folder); await service.ready;
    const png = await require('sharp')({ create: { width: 4, height: 3, channels: 3, background: '#fff' } }).png().toBuffer();
    const imported = await service.call('importCaptured', { importId: randomUUID(), bytes: png, selection: { x: 0, y: 0, width: 2, height: 1 } });
    assert.equal(imported.asset.width, 2); assert.equal(imported.asset.height, 1);
    const image = await service.call('readAsset', { assetId: imported.asset.assetId });
    const metadata = await require('sharp')(Buffer.from(image.bytes)).metadata();
    assert.equal(metadata.width, 2); assert.equal(metadata.height, 1);
    await service.call('discardCaptured', { materialId: imported.materialId });
    assert.deepEqual((await service.call('materials.search', {})).items, []);
    assert.deepEqual(await readdir(join(folder, 'assets')), []);
  } finally { await service?.stop(); await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('the production service reports an incompatible library without changing its database', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-built-foreign-')); let service;
  try {
    const path = join(folder, 'library.sqlite');
    const db = new Database(path); db.exec('CREATE TABLE other_app (body TEXT)'); db.close();
    const before = await readFile(path);
    service = launch(folder);
    await assert.rejects(service.ready, { message: 'LIBRARY_NOT_COMPATIBLE' });
    assert.deepEqual(await readFile(path), before);
  } finally { await service?.stop(); await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
