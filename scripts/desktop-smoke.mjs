import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';

const require = createRequire(import.meta.url);
const temp = await mkdtemp(join(tmpdir(), 'inknote-desktop-'));
const library = join(temp, 'library');
await mkdir(library);
await mkdir(join(temp, 'userData'));
await mkdir('.cache/screenshots', { recursive: true });
const env = { ...process.env, INKNOTE_TEST_MODE: '1' };
delete env.ELECTRON_RUN_AS_NODE;
let app;
async function closeApp() {
  if (!app) return;
  const child = app.process();
  const timer = setTimeout(() => child.kill(), 5_000);
  try { await app.close(); } finally { clearTimeout(timer); app = null; }
}
async function launch() {
  console.log('Launching desktop smoke...');
  app = await electron.launch({ executablePath: require('electron'), args: [resolve('.'),
    `--test-data=${join(temp, 'userData')}`, `--test-library=${library}`], env, timeout: 30_000 });
  console.log('Electron attached, pid', app.process().pid);
  app.process().stderr?.on('data', chunk => console.error(String(chunk)));
  app.on('console', message => console.log('Electron:', message.text()));
  const page = await app.firstWindow({ timeout: 15_000 });
  console.log('Window created:', page.url());
  page.setDefaultTimeout(15_000);
  page.on('pageerror', cause => console.error('Renderer error:', cause.message));
  return page;
}
try {
  let page = await launch();
  await page.getByRole('button', { name: 'New Note', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Language', { exact: true }).selectOption('zh-CN');
  await page.getByRole('button', { name: '完成', exact: true }).click();
  const security = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences());
  assert.equal(security.sandbox, true);
  assert.equal(security.contextIsolation, true);
  assert.equal(security.nodeIntegration, false);
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  await page.getByRole('button', { name: '新建笔记', exact: true }).click();
  await page.locator('.cm-content').click();
  await page.keyboard.insertText('# 桌面验证\n\n离线正文。\n\n![外部图片](https://example.com/not-allowed.png)');
  await page.keyboard.press('ControlOrMeta+S');
  await page.locator('.document-meta').getByText('已保存', { exact: true }).waitFor();
  assert.equal(await page.locator('article img').count(), 0);
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText('\n\n新增补充，只出现一次。');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('.document-meta').getByText('已保存', { exact: true }).waitFor();
  assert.match(await page.locator('article').innerText(), /离线正文/);
  assert.equal((await page.locator('article').innerText()).split('新增补充，只出现一次。').length - 1, 1);
  await page.screenshot({ path: '.cache/screenshots/desktop-smoke.png', fullPage: true });
  await closeApp();
  page = await launch();
  await page.getByRole('button', { name: /桌面验证/ }).first().click();
  assert.match(await page.locator('article').innerText(), /新增补充，只出现一次/);
  console.log('Desktop smoke passed: sandbox, real utility-process SQLite, create, append, restart, blocked remote image.');
} catch (error) {
  if (app) {
    for (const page of app.windows()) {
      console.error('Window:', page.url(), await page.locator('body').innerText().catch(() => 'unavailable'));
      await page.screenshot({ path: '.cache/screenshots/desktop-failure.png' }).catch(() => {});
    }
  }
  throw error;
} finally {
  await closeApp();
  await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
