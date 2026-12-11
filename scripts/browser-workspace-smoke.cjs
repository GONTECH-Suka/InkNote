// Production renderer and central-storage worker; native file dialogs/preload
// are adapted to owned temporary folders. No Electron window is launched.
const { chromium } = require('playwright');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { mkdir, mkdtemp, readFile, readdir, writeFile, rm } = require('node:fs/promises');
const { join, resolve, extname } = require('node:path');
const { tmpdir } = require('node:os');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const sharp = require('sharp');

(async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-workspace-browser-'));
  const root = join(folder, 'original'), restored = join(folder, 'restored'), dataRoot = join(folder, 'data'), backup = join(folder, 'backup.inknote');
  const source = join(root, '迁移示例');
  const externalChanges = process.env.INKNOTE_EXTERNAL_CHANGES === '1';
  await mkdir(root); await mkdir(restored); await mkdir('.cache', { recursive: true });
  const children = new Set(); let current, browser, server;
  const unwrap = result => { assert.equal(result.ok, true, JSON.stringify(result)); return result.value; };
  async function launch(selectedRoot, importSource) {
    const epoch = randomUUID(), pending = new Map();
    const child = fork(resolve('scripts/utility-node-harness.cjs'), [resolve('out/main/service.js'), selectedRoot, epoch, '0', dataRoot, ...(importSource ? [importSource] : [])], { windowsHide: true, serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    children.add(child);
    await new Promise((ready, reject) => {
      const timeout = setTimeout(() => reject(Error('workspace startup timeout')), 10000);
      child.on('message', message => {
        if (message.type === 'ready') { clearTimeout(timeout); ready(); }
        else if (message.type === 'startupFailed') { clearTimeout(timeout); reject(Error(message.error.code)); }
        else if (message.type !== 'folderImportProgress' && message.type !== 'notesChanged') {
          pending.get(message.requestId)?.(message.result); pending.delete(message.requestId);
        }
      });
      child.once('exit', () => { clearTimeout(timeout); reject(Error('workspace service exited')); });
    });
    return { state: { state: 'ready', libraryEpoch: epoch, libraryPath: selectedRoot }, call(command, payload) {
      return new Promise(resolveCall => { const requestId = randomUUID(); pending.set(requestId, resolveCall); child.send({ requestId, epoch, owner: 'browser', command, payload }); });
    } };
  }
  try {
    const copiedNote = '# 从文件复制的笔记\n\n![原始图片](<assets/原图 示例.png>)';
    if (!externalChanges) {
      await mkdir(join(root, 'assets'));
      await writeFile(join(root, 'Copied.md'), copiedNote);
      const bytes = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#225577' } }).png().toBuffer();
      await writeFile(join(root, 'assets', '原图 示例.png'), bytes);
      await mkdir(join(source, '内层'), { recursive: true });
      await writeFile(join(source, '内层', '迁移.md'), '# 整夹导入测试\n\n![配图](<../配图.png>)');
      await writeFile(join(source, '配图.png'), bytes);
    }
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
      if (name === 'chooseImportFolder') return current.call('prepareFolderImport', source);
      if (name === 'assetUrl') {
        const response = await current.call('readAsset', { assetId: payload });
        if (!response.ok) return response;
        const { mime, bytes } = response.value;
        return { ok: true, value: { url: `data:${mime};base64,${Buffer.from(bytes).toString('base64')}` } };
      }
      return current.call(name, payload);
    });
    await page.addInitScript(() => {
      const call = (name, payload) => window.workspaceRPC(name, payload), noop = () => () => {};
      window.inknote = { preferences: { get: async () => ({ ok: true, value: { saveMode: 'manual' } }), getLanguage: async () => ({ ok: true, value: 'zh-CN' }) }, runtime: {
        getState: () => call('state'), backupLibrary: () => call('backup'), importLibrary: () => call('import'), onStateChanged: noop, onCloseRequested: noop,
        chooseImportFolder: () => call('chooseImportFolder'), confirmFolderImport: input => call('confirmFolderImport', input),
        cancelFolderImport: id => call('cancelFolderImport', id),
        getAssetUrl: id => call('assetUrl', id),
      } };
      for (const [module, methods] of Object.entries({ collections: ['list'], images: ['resolveLinks'], notes: ['search', 'read', 'save', 'getExternalState', 'resolveExternalChange', 'rememberExternalMerge', 'getExternalRecovery'], drafts: ['open', 'get', 'list', 'resume', 'acquireEditor', 'save', 'close'] })) {
        window.inknote[module] = Object.fromEntries(methods.map(method => [method, input => call(`${module}.${method}`, input)]));
      }
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const savedNote = page.locator('.list-item').filter({ hasText: '工作区备份验收' });
    const importedNote = page.locator('.list-item').filter({ hasText: '从文件复制的笔记' });
    if (!externalChanges) await importedNote.waitFor();
    await savedNote.click();
    if (externalChanges) {
      const path = join(root, 'notes', (await readdir(join(root, 'notes')))[0]);
      const editor = page.locator('.pane .cm-content').first();
      const focus = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await writeFile(path, '# 工作区备份验收\n\nAgent first change'); await focus();
      await editor.filter({ hasText: 'Agent first change' }).waitFor();
      await editor.fill('# 工作区备份验收\n\nLocal work');
      await writeFile(path, '# 工作区备份验收\n\nAgent second change'); await focus();
      await page.getByText('文件已在外部修改', { exact: true }).waitFor();
      const row = page.locator('.sidebar-note-row').first();
      const warning = await row.getByLabel('外部修改待处理').boundingBox();
      const collection = await row.getByRole('button', { name: /^设置笔记集：/ }).boundingBox();
      const deletion = await row.getByRole('button', { name: /^删除笔记：/ }).boundingBox();
      assert.ok(warning && collection && deletion);
      assert.ok(warning.y + warning.height <= Math.min(collection.y, deletion.y), 'external warning must be above both note actions');
      assert.ok(Math.abs(warning.x + warning.width / 2 - deletion.x - deletion.width / 2) <= 2, 'external warning must align to the top-right corner');
      await page.screenshot({ path: '.cache/external-sidebar-warning.png' });
      await page.getByRole('button', { name: '查看差异', exact: true }).click();
      const comparison = page.getByRole('dialog', { name: '处理外部修改', exact: true });
      await comparison.waitFor();
      await comparison.getByRole('status').filter({ hasText: '1 处差异' }).waitFor();
      await comparison.getByRole('button', { name: '采用外部这一段', exact: true }).press('Enter');
      await comparison.getByRole('status').filter({ hasText: '内容一致' }).waitFor();
      assert.ok(await comparison.getByRole('button', { name: '下一处', exact: true }).isDisabled());
      await comparison.locator('[aria-label="软件内修改"]').press('ControlOrMeta+z');
      await comparison.getByRole('status').filter({ hasText: '1 处差异' }).waitFor();
      for (const width of [1280, 940, 640, 400]) {
        await page.setViewportSize({ width, height: 740 });
        assert.ok(await comparison.evaluate(node => node.scrollWidth <= node.clientWidth), `comparison overflow at ${width}`);
        const actions = comparison.locator('.external-change-footer button');
        for (const box of await actions.evaluateAll(nodes => nodes.map(node => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, bottom: r.bottom }; }))) {
          assert.ok(box.left >= 0 && box.right <= width && box.bottom <= 740, `comparison action outside viewport at ${width}`);
        }
        if (width < 760) {
          assert.equal(await comparison.locator('.cm-mergeViewEditor').evaluateAll(nodes => nodes.filter(node => getComputedStyle(node).display !== 'none').length), 1);
          await comparison.getByRole('button', { name: '外部修改', exact: true }).click();
          assert.ok(await comparison.locator('.cm-merge-b').isVisible());
          await comparison.getByRole('button', { name: '软件内修改', exact: true }).click();
          assert.ok(await comparison.locator('.cm-merge-a').isVisible());
        }
        await page.screenshot({ path: `.cache/external-comparison-${width}.png` });
      }
      await page.setViewportSize({ width: 1280, height: 860 });
      const software = comparison.locator('[aria-label="软件内修改"]');
      await software.click(); await software.press('ControlOrMeta+a');
      await software.press('Backspace');
      await page.keyboard.insertText('# Merged work');
      await software.press('Enter'); await software.press('Enter');
      await page.keyboard.insertText('Keep both versions');
      await page.getByRole('button', { name: '暂不处理外部修改', exact: true }).click(); await comparison.waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: '查看差异', exact: true }).click(); await comparison.waitFor();
      await comparison.locator('[aria-label="软件内修改"]').filter({ hasText: 'Merged work' }).waitFor();
      const softwareLines = await comparison.locator('[aria-label="软件内修改"] .cm-line').allTextContents();
      await writeFile(path, '# Agent third change'); await focus();
      await comparison.locator('[aria-label="外部修改（只读）"]').filter({ hasText: 'Agent third change' }).waitFor();
      assert.deepEqual(await comparison.locator('[aria-label="软件内修改"] .cm-line').allTextContents(), softwareLines);
      assert.equal(await comparison.getByRole('button', { name: '更新对比', exact: true }).count(), 0);
      await comparison.getByRole('button', { name: '保存合并结果', exact: true }).click(); await comparison.waitFor({ state: 'hidden' });
      assert.equal(await readFile(path, 'utf8'), '# Merged work\n\nKeep both versions');
      assert.deepEqual(errors, []);
      console.log('EXTERNAL_NOTES_PASS: real worker, clean refresh, local protection, live external comparison, software-left/external-right panes, top-right warning, merge persistence and verified save');
      return;
    }
    await page.locator('.cm-content').fill('# 工作区备份验收\n\n备份前手动编辑的内容');
    await page.setViewportSize({ width: 940, height: 700 });
    await page.getByRole('button', { name: '工作区', exact: true }).click();
    const menu = page.getByRole('menu', { name: '工作区', exact: true });
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['更换工作区', '导入笔记文件夹']);
    await menu.getByRole('menuitem', { name: '导入笔记文件夹', exact: true }).click();
    const folderImport = page.getByRole('dialog', { name: '导入笔记文件夹', exact: true });
    await folderImport.getByText('1 篇笔记 · 1 张图片', { exact: true }).waitFor();
    assert.doesNotMatch(await folderImport.innerText(), /0 处需检查|\/ notes \/|选择笔记来源文件夹/);
    assert.ok(await folderImport.evaluate(node => node.scrollWidth <= node.clientWidth));
    await page.screenshot({ path: '.cache/folder-import-preview.png' });
    await folderImport.getByRole('checkbox').check();
    await folderImport.getByRole('button', { name: '确认导入', exact: true }).click();
    await folderImport.getByText('已导入 1 篇笔记和 1 张图片', { exact: true }).waitFor();
    assert.ok((await folderImport.getByRole('status').filter({ hasText: '已导入 1 篇笔记和 1 张图片' }).boundingBox()).height <= 34);
    await folderImport.getByRole('button', { name: '关闭', exact: true }).click();
    assert.match(await page.locator('.cm-content').textContent(), /备份前手动编辑的内容/);
    await page.locator('.list-item').filter({ hasText: '整夹导入测试' }).waitFor();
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
    await card.getByText('工作区备份已保存', { exact: true }).waitFor();
    const backupNotice = card.getByRole('status').filter({ hasText: '工作区备份已保存' });
    assert.ok((await backupNotice.boundingBox()).height <= 34);
    assert.equal(await backupNotice.getByRole('button', { name: '关闭提示' }).count(), 1);
    assert.ok(unwrap(await current.call('notes.read', { noteId: note.noteId })).bodyMarkdown.includes('备份前手动编辑的内容'));
    await page.getByRole('button', { name: '导入工作区', exact: true }).click();
    await page.getByRole('dialog', { name: '设置', exact: true }).waitFor({ state: 'hidden' });
    await savedNote.click();
    await page.getByText('备份前手动编辑的内容', { exact: true }).first().waitFor();
    await importedNote.click();
    await page.waitForFunction(() => {
      const image = document.querySelector('img[alt="原始图片"]');
      return image?.complete && image.naturalWidth === 3;
    });
    assert.equal(await readFile(join(restored, 'Copied.md'), 'utf8'), copiedNote);
    await page.locator('.list-item').filter({ hasText: '整夹导入测试' }).click();
    await page.waitForFunction(() => document.querySelector('img[alt="配图"]')?.naturalWidth === 3);
    assert.equal(await readFile(join(restored, 'notes', '迁移示例', '内层', '迁移.md'), 'utf8'),
      '# 整夹导入测试\n\n![配图](../../../assets/images/%E8%BF%81%E7%A7%BB%E7%A4%BA%E4%BE%8B/%E9%85%8D%E5%9B%BE.png)');
    assert.deepEqual(errors, []);
    console.log('WORKSPACE_BACKUP_PASS: central worker, first-open discovery, folder import and images, manual save before backup, external note and image restoration, narrow/wide settings and reduced motion');
  } finally {
    await browser?.close(); if (server) await new Promise(resolveClose => server.close(resolveClose));
    await Promise.all([...children].map(async child => { if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; } }));
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
