// Production renderer and central-storage worker; native file dialogs/preload
// are adapted to owned temporary folders. No Electron window is launched.
const { chromium } = require('playwright');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { mkdir, mkdtemp, readFile, rm } = require('node:fs/promises');
const { join, resolve, extname } = require('node:path');
const { tmpdir } = require('node:os');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');

(async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-workspace-browser-'));
  const root = join(folder, 'original'), restored = join(folder, 'restored'), dataRoot = join(folder, 'data'), backup = join(folder, 'backup.inknote');
  await mkdir(root); await mkdir(restored); await mkdir('.cache', { recursive: true });
  const children = new Set(); let current, browser, server;
  const unwrap = result => { assert.equal(result.ok, true, JSON.stringify(result)); return result.value; };
  async function launch(selectedRoot, importSource) {
    const epoch = randomUUID(), pending = new Map();
    const child = fork(resolve('scripts/utility-node-harness.cjs'), [resolve('out/main/service.js'), selectedRoot, epoch, '0', dataRoot, ...(importSource ? [importSource] : [])], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    children.add(child);
    await new Promise((ready, reject) => {
      const timeout = setTimeout(() => reject(Error('workspace startup timeout')), 10000);
      child.on('message', message => {
        if (message.type === 'ready') { clearTimeout(timeout); ready(); }
        else if (message.type === 'startupFailed') { clearTimeout(timeout); reject(Error(message.error.code)); }
        else { pending.get(message.requestId)?.(message.result); pending.delete(message.requestId); }
      });
      child.once('exit', () => { clearTimeout(timeout); reject(Error('workspace service exited')); });
    });
    return { state: { state: 'ready', libraryEpoch: epoch, libraryPath: selectedRoot }, call(command, payload) {
      return new Promise(resolveCall => { const requestId = randomUUID(); pending.set(requestId, resolveCall); child.send({ requestId, epoch, owner: 'browser', command, payload }); });
    } };
  }
  try {
    current = await launch(root);
    const draft = unwrap(await current.call('drafts.open', { intent: 'create' })), lease = unwrap(await current.call('drafts.acquireEditor', { draftId: draft.id }));
    unwrap(await current.call('drafts.save', { draftId: draft.id, leaseId: lease.leaseId, editSeq: 1, content: { bodyMarkdown: '# 工作区备份验收', attachmentAssetIds: [] } }));
    const note = unwrap(await current.call('notes.save', { draftId: draft.id, expectedEditSeq: 1 }));
    unwrap(await current.call('drafts.close', { draftId: draft.id, leaseId: lease.leaseId, action: 'retain' }));
    server = createServer(async (req, res) => {
      try { const path = join(resolve('out/renderer'), new URL(req.url, 'http://localhost').pathname === '/' ? 'index.html' : new URL(req.url, 'http://localhost').pathname);
        res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' })[extname(path)] || 'application/octet-stream'); res.end(await readFile(path));
      } catch { res.statusCode = 404; res.end(); }
    });
    await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
    browser = await chromium.launch({ executablePath: process.env.INKNOTE_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, reducedMotion: 'reduce' }), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.exposeFunction('workspaceRPC', async (name, payload) => {
      if (name === 'state') return current.state;
      if (name === 'backup') return current.call('backupWorkspace', { destination: backup });
      if (name === 'import') { current = await launch(restored, backup); return { ok: true, value: { ...current.state, workspaceChanged: true } }; }
      return current.call(name, payload);
    });
    await page.addInitScript(() => {
      const call = (name, payload) => window.workspaceRPC(name, payload), noop = () => () => {};
      window.inknote = { preferences: { get: async () => ({ ok: true, value: { saveMode: 'manual' } }) }, runtime: {
        getState: () => call('state'), backupLibrary: () => call('backup'), importLibrary: () => call('import'), onStateChanged: noop, onCloseRequested: noop,
      } };
      for (const [module, methods] of Object.entries({ collections: ['list'], notes: ['search', 'read', 'save'], drafts: ['open', 'get', 'list', 'resume', 'acquireEditor', 'save', 'close'] })) {
        window.inknote[module] = Object.fromEntries(methods.map(method => [method, input => call(`${module}.${method}`, input)]));
      }
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.locator('.list-item').first().click();
    await page.locator('.cm-content').fill('# 工作区备份验收\n\n备份前手动编辑的内容');
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '工作区数据', exact: true }).click();
    const card = page.getByRole('region', { name: '工作区数据' });
    for (const width of [940, 1280]) {
      await page.setViewportSize({ width, height: 740 });
      await card.scrollIntoViewIfNeeded();
      assert.ok(await card.evaluate(node => node.scrollWidth <= node.clientWidth));
      assert.ok(await card.getByRole('button').evaluateAll(nodes => nodes.every(node => node.getBoundingClientRect().height >= 44)));
      await page.screenshot({ path: `.cache/workspace-data-${width}.png` });
    }
    await page.getByRole('button', { name: '备份当前工作区', exact: true }).click();
    await card.getByText('工作区备份已保存。', { exact: true }).waitFor();
    assert.ok(unwrap(await current.call('notes.read', { noteId: note.noteId })).bodyMarkdown.includes('备份前手动编辑的内容'));
    await page.getByRole('button', { name: '导入工作区', exact: true }).click();
    await page.getByRole('dialog', { name: '设置', exact: true }).waitFor({ state: 'hidden' });
    await page.locator('.list-item').first().click();
    await page.getByText('备份前手动编辑的内容', { exact: true }).first().waitFor();
    assert.deepEqual(errors, []);
    console.log('WORKSPACE_BACKUP_PASS: central worker, manual save before backup, independent import, narrow/wide settings and reduced motion');
  } finally {
    await browser?.close(); if (server) await new Promise(resolveClose => server.close(resolveClose));
    await Promise.all([...children].map(async child => { if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; } }));
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
