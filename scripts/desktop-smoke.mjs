import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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
async function assertWindowControls(page, enabled) {
  if (process.platform !== 'win32') return;
  await page.evaluate(() => window.inknote.desktop.getState());
  const controls = await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    return [window.isMinimizable(), window.isMaximizable(), window.isClosable()];
  });
  assert.deepEqual(controls, [enabled, enabled, enabled]);
}
async function importSvg(page, name, width, height) {
  const svgPath = join(temp, name);
  await writeFile(svgPath, `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="#789d82"/></svg>`);
  await app.evaluate(({ dialog }, svgPath) => {
    const showOpenDialog = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = showOpenDialog;
      return { canceled: false, filePaths: [svgPath] };
    };
  }, svgPath);
  const imported = await page.evaluate(() => window.inknote.runtime.importImageFile());
  assert.equal(imported.ok, true, JSON.stringify(imported));
  return `../assets/svg/${imported.value.asset.assetId}.svg`;
}
async function assertRendererRecovery() {
  const result = await app.evaluate(async ({ BrowserWindow, dialog }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    const showMessageBox = dialog.showMessageBox;
    let prompts = 0, timer;
    dialog.showMessageBox = async () => {
      prompts++;
      return { response: 0, checkboxChecked: false };
    };
    try {
      const loaded = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(Error('The workbench stayed blank after its renderer exited')), 8000);
        contents.once('did-finish-load', resolve);
      });
      contents.forcefullyCrashRenderer();
      await loaded;
      const visibleNote = await contents.executeJavaScript(`new Promise(resolve => {
        const timer = setTimeout(() => { observer.disconnect(); resolve(false); }, 5000);
        function check() {
          if (!document.querySelector('.workspace-sidebar .list-item')) return;
          clearTimeout(timer);
          observer.disconnect();
          resolve(true);
        }
        const observer = new MutationObserver(check);
        observer.observe(document.body, { childList: true, subtree: true });
        check();
      })`);
      return { prompts, visibleNote };
    } finally {
      clearTimeout(timer);
      dialog.showMessageBox = showMessageBox;
    }
  });
  assert.deepEqual(result, { prompts: 1, visibleNote: true });
}
try {
  let page = await launch();
  await page.getByRole('button', { name: 'New Note', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await assertWindowControls(page, false);
  await page.getByLabel('Language', { exact: true }).selectOption('zh-CN');
  await page.getByRole('button', { name: '完成', exact: true }).click();
  await assertWindowControls(page, true);
  const security = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences());
  assert.equal(security.sandbox, true);
  assert.equal(security.contextIsolation, true);
  assert.equal(security.nodeIntegration, false);
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  await page.getByRole('button', { name: '新建笔记', exact: true }).click();
  await page.locator('.cm-content').click();
  await page.keyboard.insertText('# 桌面验证\n\n离线正文。\n\n![外部图片](https://example.com/not-allowed.png)');
  await page.keyboard.press('ControlOrMeta+S');
  await page.locator('.document-meta').filter({ hasText: /^已保存$/ }).waitFor({ state: 'attached' });
  assert.equal(await page.locator('article img').count(), 0);
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText('\n\n新增补充，只出现一次。');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('.document-meta').filter({ hasText: /^已保存$/ }).waitFor({ state: 'attached' });
  assert.match(await page.locator('article').innerText(), /离线正文/);
  assert.equal((await page.locator('article').innerText()).split('新增补充，只出现一次。').length - 1, 1);

  const tallSvg = await importSvg(page, 'tall-diagram.svg', 721, 1834);
  const wideSvg = await importSvg(page, 'wide-diagram.svg', 1397, 67);
  await page.locator('.cm-content').press('ControlOrMeta+End');
  await page.keyboard.insertText(`\n\n![纵向 SVG](${tallSvg})\n\n![横向 SVG](${wideSvg})`);
  await page.getByRole('button', { name: '笔记预览', exact: true }).click();
  const preview = page.locator('.preview img[alt="纵向 SVG"]');
  await preview.evaluate(image => image.decode());
  const previewBounds = await preview.boundingBox();
  assert.ok(previewBounds.width > 400 && previewBounds.height > 420, 'SVG should fit the note width without a height cap');
  await preview.press('Enter');
  const viewer = page.getByRole('dialog', { name: '图片查看', exact: true });
  await viewer.locator('img').evaluate(image => image.decode());
  await assertWindowControls(page, false);
  const stageSize = () => viewer.locator('.image-viewer-stage').evaluate(stage => ({
    width: stage.clientWidth - 32,
    imageWidth: stage.querySelector('img').clientWidth,
    imageHeight: stage.querySelector('img').clientHeight,
    verticalOverflow: stage.scrollHeight - stage.clientHeight,
    horizontalOverflow: stage.scrollWidth - stage.clientWidth,
  }));
  await page.waitForFunction(() => {
    const stage = document.querySelector('.image-viewer-stage');
    return Math.abs(stage.querySelector('img').clientWidth - (stage.clientWidth - 32)) <= 1;
  });
  const initial = await stageSize();
  assert.ok(initial.imageWidth > 721 && initial.verticalOverflow > 0 && initial.horizontalOverflow <= 1);
  await viewer.getByRole('button', { name: '适应窗口', exact: true }).click();
  const fitted = await stageSize();
  assert.ok(fitted.imageWidth < initial.imageWidth && fitted.verticalOverflow <= 1);
  await page.keyboard.press('Escape');
  await viewer.waitFor({ state: 'hidden' });
  await assertWindowControls(page, true);

  const widePreview = page.locator('.preview img[alt="横向 SVG"]');
  await widePreview.evaluate(image => image.decode());
  const wideInline = await widePreview.evaluate(image => {
    const block = image.closest('.composition-block');
    const note = image.closest('.composition-preview');
    return {
      width: image.clientWidth,
      height: image.clientHeight,
      available: block.clientWidth - (image.offsetWidth - image.clientWidth),
      horizontalOverflow: note.scrollWidth - note.clientWidth,
    };
  });
  assert.ok(Math.abs(wideInline.width - Math.min(1397, wideInline.available)) <= 1, JSON.stringify(wideInline));
  assert.ok(Math.abs(wideInline.height - wideInline.width * 67 / 1397) <= 1 && wideInline.horizontalOverflow <= 1, JSON.stringify(wideInline));
  await widePreview.press('Enter');
  await page.waitForFunction(() => {
    const stage = document.querySelector('.image-viewer-stage');
    const image = stage?.querySelector('img');
    return image && Math.abs(image.clientWidth - Math.min(1397, stage.clientWidth - 32)) <= 1;
  });
  const wideOpen = await stageSize();
  assert.ok(wideOpen.horizontalOverflow <= 1 && wideOpen.verticalOverflow <= 1, JSON.stringify(wideOpen));
  await viewer.getByRole('button', { name: '实际尺寸', exact: true }).click();
  const wideActual = await stageSize();
  assert.equal(wideActual.imageWidth, 1397);
  assert.equal(wideActual.imageHeight, 67);
  assert.ok(wideActual.horizontalOverflow > 0, JSON.stringify(wideActual));
  await viewer.getByRole('button', { name: '适应窗口', exact: true }).click();
  const wideFitted = await stageSize();
  assert.deepEqual(wideFitted, wideOpen);
  await page.keyboard.press('Escape');
  await viewer.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('.document-meta').filter({ hasText: /^已保存$/ }).waitFor({ state: 'attached' });
  await page.getByRole('button', { name: '打开素材篮', exact: true }).click();
  await page.getByRole('button', { name: 'wide-diagram', exact: true }).click();
  const svgEditor = page.getByRole('region', { name: 'SVG 编辑器', exact: true });
  const svgSource = svgEditor.getByRole('textbox', { name: 'SVG 源码', exact: true });
  await svgSource.waitFor();
  assert.equal(await page.locator('.material-detail .annotation-tools, .material-detail .annotation-output').count(), 0);
  const updatedSvg = (await svgSource.inputValue()).replace('fill="#789d82"', 'fill="#304538"');
  await svgSource.fill(updatedSvg);
  await svgEditor.getByRole('button', { name: '保存 SVG', exact: true }).click();
  await svgEditor.getByRole('status').filter({ hasText: /^已保存$/ }).waitFor();
  await svgEditor.locator('.svg-preview img').evaluate(image => image.decode());
  assert.equal(await readFile(join(library, wideSvg.replace(/^\.\.\//, '')), 'utf8'), updatedSvg);
  const screenshot = await app.evaluate(async ({ BrowserWindow }) => {
    const image = await BrowserWindow.getAllWindows()[0].capturePage(undefined, { stayHidden: true });
    return image.toPNG().toString('base64');
  });
  await writeFile('.cache/screenshots/desktop-smoke.png', Buffer.from(screenshot, 'base64'));
  await closeApp();
  page = await launch();
  await page.getByRole('button', { name: /桌面验证/ }).first().click();
  assert.match(await page.locator('article').innerText(), /新增补充，只出现一次/);
  await assertRendererRecovery();
  console.log('Desktop smoke passed: sandbox, notes, image previews, SVG source editing, modal window controls, and renderer recovery.');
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
