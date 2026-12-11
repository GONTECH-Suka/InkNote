// @vitest-environment jsdom
import { act } from 'react';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Blob as NodeBlob } from 'node:buffer';
import { URL as NodeURL } from 'node:url';
import { expect, test, vi } from 'vitest';
import { value } from './support/generation-fixture';
import { workbenchPage } from './support/workbench-page';

const source = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="8"><rect width="16" height="8"/></svg>';
const changed = source.replace('width="16"', 'width="24"');

async function openSvg(options?: Parameters<typeof workbenchPage>[0], openNote?: string) {
  const p = await workbenchPage(options);
  const { asset } = value(await p.library.importCaptured({
    importId: crypto.randomUUID(), bytes: Buffer.from(source), fileName: 'diagram.svg', importKind: 'file',
  }));
  if (openNote) await p.open(openNote);
  await p.click('打开素材篮'); await p.click('diagram');
  const textarea = () => p.host.querySelector<HTMLTextAreaElement>('.svg-source textarea')!;
  await p.wait(() => textarea()?.value === source);
  return { ...p, textarea, path: join(p.folder, 'assets', 'svg', `${asset.assetId}.svg`),
    async edit(text: string) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea(), text);
        textarea().dispatchEvent(new Event('input', { bubbles: true }));
      });
    },
  };
}

test('SVG refreshes from disk when clean and preserves a draft when external edits arrive', async () => {
  const p = await openSvg();
  try {
    const external = source.replace('height="8"', 'height="12"');
    await writeFile(p.path, external);
    await p.click('刷新');
    await p.wait(() => p.textarea()?.value === external);
    await p.edit(changed);
    const competing = external.replace('width="16"', 'width="32"');
    await writeFile(p.path, competing);
    await act(async () => { value(await p.library.reconcileNotes()); });
    await p.click('保存 SVG');
    await p.wait(() => Boolean(p.host.querySelector('.svg-material-editor [role="alert"]')));
    expect(p.textarea().value).toBe(changed);
    expect(await readFile(p.path, 'utf8')).toBe(competing);
    await p.click('放弃修改');
    await p.wait(() => p.textarea()?.value === competing);
  } finally { await p.close(); }
});

test('SVG preview clears on input and skips intermediate drafts while rendering', async () => {
  const p = await openSvg();
  const generatePreview = p.api.images.previewSvg;
  let finish = () => {};
  const paused = new Promise<void>(resolve => { finish = resolve; });
  const renders = vi.spyOn(p.api.images, 'previewSvg');
  try {
    vi.stubGlobal('URL', NodeURL);
    vi.stubGlobal('Blob', NodeBlob);
    const preview = () => p.host.querySelector<HTMLImageElement>('.svg-preview img');
    await p.wait(() => Boolean(preview()));
    const previous = preview()!.src;
    renders.mockClear().mockImplementationOnce(async input => { await paused; return generatePreview(input); });
    await p.edit(changed);
    expect(preview()).toBeNull();
    await p.wait(() => renders.mock.calls.length === 1);
    await p.edit(changed.replace('height="8"', 'height="12"'));
    await act(async () => { await delay(320); });
    const latest = changed.replace('height="8"', 'height="18"');
    await p.edit(latest);
    await act(async () => { await delay(320); });
    expect(renders.mock.calls).toEqual([[{ source: changed }]]);
    await act(async () => finish());
    await p.wait(() => Boolean(preview()) && preview()!.src !== previous);
    expect(renders.mock.calls).toEqual([[{ source: changed }], [{ source: latest }]]);
  } finally { finish(); renders.mockRestore(); await p.close(); }
});

test.each(['保存并退出', '不保存并退出'])('SVG drafts survive a disconnect and can use %s after reconnecting', async action => {
  const confirmClose = vi.fn(async () => true);
  const p = await openSvg({ confirmClose, reserveClose: async () => true, releaseClose: async () => {} });
  try {
    await p.edit(changed);
    await p.state({ state: 'unavailable', libraryEpoch: null, errorCode: 'WORKSPACE_DISCONNECTED' });
    expect(p.textarea().value).toBe(changed);
    expect(p.textarea().readOnly).toBe(true);
    await p.requestQuit();
    expect(p.button('不保存并退出')).toBeTruthy();
    await p.click('继续编辑');
    await p.state({ state: 'ready', libraryEpoch: 'reopened' });
    await p.wait(() => !p.textarea().readOnly);
    expect(p.textarea().value).toBe(changed);
    await p.requestQuit();
    expect(confirmClose).not.toHaveBeenCalled();
    await p.click(action);
    await p.wait(() => confirmClose.mock.calls.length === 1);
    expect(await readFile(p.path, 'utf8')).toBe(action === '保存并退出' ? changed : source);
  } finally { await p.close(); }
});

test('selecting a note tab offline cannot discard the current SVG draft', async () => {
  const p = await openSvg(undefined, 'First');
  try {
    await p.edit(changed);
    await p.state({ state: 'unavailable', libraryEpoch: null, errorCode: 'WORKSPACE_DISCONNECTED' });
    await p.click('知道了');
    await act(async () => p.host.querySelector<HTMLButtonElement>('[role="tab"]')!.click());
    expect(p.textarea().value).toBe(changed);
    await p.click('知道了');
    await p.click('放弃修改');
    await act(async () => p.host.querySelector<HTMLButtonElement>('[role="tab"]')!.click());
    expect(p.textarea()).toBeNull();
  } finally { await p.close(); }
});
