const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { mkdir, mkdtemp, readdir, readFile, realpath, rename, writeFile, rm } = require('node:fs/promises');
const Database = require('better-sqlite3');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
function launch(folder, existing = false, dataRoot, importSource, interruptImport, reuseClearedPath = false) {
  const epoch = randomUUID(); let stderr = '';
  const child = fork(resolve('scripts/utility-node-harness.cjs'), [resolve(process.env.INKNOTE_SERVICE_BUNDLE || 'out/main/service.js'), folder, epoch, existing ? '1' : '0', dataRoot ?? '', importSource ?? '', reuseClearedPath ? '1' : '0'],
    { windowsHide: true, serialization: 'advanced', stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { ...process.env, INKNOTE_TEST_INTERRUPT_IMPORT: interruptImport ?? '' } });
  child.stderr.on('data', bytes => { stderr += bytes; }); child.stdout.resume();
  const requests = new Map();
  const ready = new Promise((resolveReady, reject) => {
    const timer = setTimeout(() => reject(new Error('built service startup timed out')), 5000);
    child.on('message', message => {
      if (message.type === 'ready') { clearTimeout(timer); resolveReady(); return; }
      if (message.type === 'startupFailed') { clearTimeout(timer); reject(new Error(message.error.code)); return; }
      if (message.type === 'folderImportProgress' || message.type === 'notesChanged') return;
      const request = requests.get(message.requestId);
      if (request) { clearTimeout(request.timer); requests.delete(message.requestId); request.resolve(message.result); }
    });
    child.once('exit', code => {
      const cause = new Error(`built service exited ${code}: ${stderr}`);
      clearTimeout(timer); reject(cause);
      for (const request of requests.values()) { clearTimeout(request.timer); request.reject(cause); }
      requests.clear();
    });
    child.once('error', cause => { clearTimeout(timer); reject(cause); });
  });
  return {
    ready,
    waitForEvent(type, match = () => true) {
      return new Promise((resolveEvent, reject) => {
        const onMessage = message => {
          if (message.epoch === epoch && message.type === type && match(message)) { cleanup(); resolveEvent(message); }
        };
        const onExit = () => { cleanup(); reject(new Error(`service exited before ${type}`)); };
        const timer = setTimeout(() => { cleanup(); reject(new Error(`missing service event: ${type}`)); }, 6000);
        function cleanup() { clearTimeout(timer); child.off('message', onMessage); child.off('exit', onExit); }
        child.on('message', onMessage);
        child.once('exit', onExit);
      });
    },
    async call(command, payload) {
      const requestId = randomUUID();
      const result = await new Promise((resolveRequest, reject) => {
        const timer = setTimeout(() => reject(new Error('built service command timed out')), 10000);
        requests.set(requestId, { resolve: resolveRequest, reject, timer });
        child.send({ requestId, epoch, owner: 'compiled-test', command, payload });
      });
      assert.equal(result.ok, true, JSON.stringify(result)); return result.value;
    },
    async stop() {
      for (const request of requests.values()) { clearTimeout(request.timer); request.reject(new Error('service stopped')); }
      requests.clear();
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, 'exit'); child.kill(); await exited;
    },
  };
}

test('the active workspace reports when its folder is moved away', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-built-offline-'));
  const workspace = join(folder, 'workspace'), moved = join(folder, 'moved');
  let service;
  try {
    await mkdir(workspace);
    await writeFile(join(workspace, 'note.md'), '# Move with the workspace');
    service = launch(workspace, false, join(folder, 'storage')); await service.ready;
    const offline = service.waitForEvent('workspaceUnavailable');
    const [event] = await Promise.all([offline, rename(workspace, moved)]);
    assert.equal(event.error.code, 'WORKSPACE_DISCONNECTED');
    await assert.rejects(service.call('notes.search', { query: '' }), /WORKSPACE_DISCONNECTED/);
    await service.stop();
    service = launch(moved, false, join(folder, 'storage')); await service.ready;
    assert.equal((await service.call('notes.search', { query: '' })).items.length, 1);
  } finally { await service?.stop(); await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('the active workspace reconciles removed notes and assets directories and can save new content', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-built-cleared-'));
  const workspace = join(folder, 'workspace');
  let service;
  try {
    await mkdir(join(workspace, 'notes', 'subfolder'), { recursive: true });
    await writeFile(join(workspace, 'notes', 'subfolder', 'old.md'), '# Removed note');
    service = launch(workspace, false, join(folder, 'storage')); await service.ready;
    const [note] = (await service.call('notes.search', { query: '' })).items;
    const png = await require('sharp')({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer();
    await service.call('importCaptured', { importId: randomUUID(), bytes: png });
    assert.equal((await service.call('materials.search', {})).items.length, 1);

    const changed = service.waitForEvent('notesChanged', message => message.noteIds.includes(note.id));
    await Promise.all([changed, (async () => {
      await rename(join(workspace, 'assets'), join(folder, 'removed-assets'));
      await rename(join(workspace, 'notes'), join(folder, 'removed-notes'));
    })()]);
    for (let attempt = 0; attempt < 60; attempt++) {
      const notes = await service.call('notes.search', { query: '' });
      const materials = await service.call('materials.search', {});
      if (!notes.items.length && !materials.items.length) break;
      await delay(100);
    }
    assert.deepEqual((await service.call('notes.search', { query: '' })).items, []);
    assert.deepEqual((await service.call('materials.search', {})).items, []);
    assert.deepEqual(await readdir(workspace), ['.inknote-workspace.json']);

    const draft = await service.call('drafts.open', { intent: 'create' });
    const editor = await service.call('drafts.acquireEditor', { draftId: draft.id });
    await service.call('drafts.save', { draftId: draft.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: '# New note', attachmentAssetIds: [] } });
    assert.equal((await service.call('notes.save', { draftId: draft.id, expectedEditSeq: 1 })).state, 'saved');
    await service.call('importCaptured', { importId: randomUUID(), bytes: png });
    assert.deepEqual((await service.call('notes.search', { query: '' })).items.map(item => item.title), ['New note']);
    assert.equal((await service.call('materials.search', {})).items.length, 1);
  } finally { await service?.stop(); await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('clearing the active workspace marker disconnects it and explicit reuse opens an empty workspace', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-built-reset-active-'));
  const workspace = join(folder, 'workspace'), storage = join(folder, 'storage');
  let service;
  try {
    await mkdir(workspace);
    service = launch(workspace, false, storage); await service.ready;
    await service.call('collections.create', { name: 'Research' });
    const oldMarker = await readFile(join(workspace, '.inknote-workspace.json'), 'utf8');
    const offline = service.waitForEvent('workspaceUnavailable');
    await Promise.all([offline, rm(join(workspace, '.inknote-workspace.json'))]);
    await assert.rejects(readFile(join(workspace, '.inknote-workspace.json')), { code: 'ENOENT' });
    await service.stop();

    service = launch(workspace, false, storage, undefined, undefined, true); await service.ready;
    assert.deepEqual(await service.call('collections.list', {}), []);
    assert.equal((await service.call('collections.create', { name: 'Research' })).name, 'Research');
    assert.notEqual(await readFile(join(workspace, '.inknote-workspace.json'), 'utf8'), oldMarker);
  } finally { await service?.stop(); await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('the production worker removes an interrupted folder import on reopen and can then import the whole batch', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-built-folder-'));
  const target = join(folder, 'workspace'), source = join(folder, 'migration'), data = join(folder, 'data');
  let service;
  try {
    await mkdir(target); await mkdir(source);
    const first = '00.md', noteCount = 3;
    for (let index = 0; index < noteCount; index++) {
      await writeFile(join(source, `${String(index).padStart(2, '0')}.md`), `# Chapter ${index}\n\nOriginal note`);
    }
    for (const [index, checkpoint] of ['before-publish', 'after-publish'].entries()) {
      service = launch(target, index > 0, data, undefined, checkpoint); await service.ready;
      const preview = await service.call('prepareFolderImport', source);
      assert.equal(preview.noteCount, noteCount);
      const firstOutput = join(target, 'notes', preview.name, first);
      await assert.rejects(service.call('confirmFolderImport', { id: preview.id, createCollection: true, copyAgain: false }), /exited 76/);
      if (checkpoint === 'before-publish') await assert.rejects(readFile(firstOutput), { code: 'ENOENT' });
      else assert.equal(await readFile(firstOutput, 'utf8'), '# Chapter 0\n\nOriginal note');
      service = launch(target, true, data); await service.ready;
      assert.deepEqual((await service.call('notes.search', { query: '' })).items, []);
      await assert.rejects(readFile(firstOutput), { code: 'ENOENT' });
      assert.equal((await readdir(target)).some(name => name.startsWith('.inknote-import-')), false);
      await service.stop();
    }
    service = launch(target, true, data); await service.ready;
    const retry = await service.call('prepareFolderImport', source);
    const imported = await service.call('confirmFolderImport', { id: retry.id, createCollection: true, copyAgain: false });
    assert.equal(imported.noteCount, noteCount);
    assert.equal((await service.call('notes.search', { query: '' })).items.length, noteCount);
    assert.equal((await service.call('collections.list', {}))[0].noteCount, noteCount);
    assert.equal(await readFile(join(source, first), 'utf8'), '# Chapter 0\n\nOriginal note');
  } finally { await service?.stop(); await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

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

test('the production worker resets a cleared path and imports a previously exported backup independently', async () => {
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
    await mkdir(original);
    service = launch(original, false, data);
    await assert.rejects(service.ready, { message: 'WORKSPACE_IDENTITY_MISSING' });
    await service.stop();
    service = launch(original, false, data, undefined, undefined, true); await service.ready;
    assert.deepEqual((await service.call('notes.search', { query: '' })).items, []);
    await service.stop();
    service = launch(moved, false, data);
    await assert.rejects(service.ready, { message: 'WORKSPACE_METADATA_MISSING' });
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
    assert.deepEqual(await readdir(join(folder, 'assets', 'screenshots')), []);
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
