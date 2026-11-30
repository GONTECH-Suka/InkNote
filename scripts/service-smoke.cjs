const { app, utilityProcess } = require('electron');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const { writeFileSync, mkdtempSync } = require('node:fs');
const userData = mkdtempSync(join(tmpdir(), 'inknote-utility-profile-'));
app.setPath('userData', userData);
const report = (status, detail) => writeFileSync('.cache/service-smoke.json', JSON.stringify({ status, detail }, null, 2));
report('starting', 'Electron main loaded');

async function main() {
  await app.whenReady();
  report('starting', 'Electron main ready');
  const root = await mkdtemp(join(tmpdir(), 'inknote-utility-'));
  const epoch = randomUUID();
  const worker = utilityProcess.fork(resolve('out/main/service.js'), [root, epoch], { stdio: 'pipe' });
  const requests = new Map();
  let ready;
  const started = new Promise((resolveReady, reject) => {
    ready = resolveReady;
    worker.once('exit', code => reject(new Error(`Utility exited before ready: ${code}`)));
  });
  worker.stderr.on('data', chunk => process.stderr.write(chunk));
  worker.on('message', message => {
    if (message.type === 'ready') ready();
    else if (requests.has(message.requestId)) {
      const { resolve: resolveRequest, timer } = requests.get(message.requestId);
      clearTimeout(timer); requests.delete(message.requestId); resolveRequest(message.result);
    }
  });
  async function call(command, payload) {
    const requestId = randomUUID();
    const response = await new Promise((resolveRequest, reject) => {
      const timer = setTimeout(() => reject(new Error('SERVICE_COMMAND_TIMEOUT')), 10_000);
      requests.set(requestId, { resolve: resolveRequest, timer });
      worker.postMessage({ requestId, epoch, owner: 'native-smoke', command, payload });
    });
    assert.equal(response.ok, true, JSON.stringify(response)); return response.value;
  }
  const timeout = setTimeout(() => { worker.kill(); app.exit(1); }, 20_000);
  try {
    await started;
    const draft = await call('drafts.open', { intent: 'create' });
    const editor = await call('drafts.acquireEditor', { draftId: draft.id });
    await call('drafts.save', { draftId: draft.id, leaseId: editor.leaseId, editSeq: 1,
      content: { bodyMarkdown: '# Utility process\n\nNative SQLite works.', attachmentAssetIds: [] } });
    const saved = await call('notes.save', { draftId: draft.id, expectedEditSeq: 1 });
    assert.equal(saved.state, 'saved');
    const note = await call('notes.read', { noteId: saved.noteId });
    assert.equal(note.bodyMarkdown, '# Utility process\n\nNative SQLite works.');
    console.log('Native utility smoke passed: Electron, real SQLite, business IPC, atomic Markdown save.');
    report('passed', 'Electron utility process, real SQLite, business IPC and atomic Markdown save');
  } finally {
    clearTimeout(timeout);
    const exited = new Promise(resolveExit => worker.once('exit', resolveExit));
    worker.kill(); await exited;
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
void main().then(() => app.exit(0)).catch(error => { report('failed', error.stack); console.error(error.message); app.exit(1); });
