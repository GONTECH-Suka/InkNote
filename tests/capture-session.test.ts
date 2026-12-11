import { expect, test } from 'vitest';
import { createCapture } from '../src/main/capture-session';
import { openLibrary } from '../src/service/library';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import type { Result } from '../src/shared/contracts';

function value<T>(result: Result<T>): T { if (!result.ok) throw new Error(result.error.code); return result.value; }
test('capture cancellation creates no material, and repeated confirmation of one frozen selection creates one material', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-session-'));
  const library = await openLibrary({ selectedRoot: folder }); let displayCurrent = true;
  const frame = await sharp({ create: { width: 8, height: 6, channels: 3, background: '#ffffff' } }).png().toBuffer();
  const capture = createCapture({
    discard: material => library.discardCaptured({ materialId: material.materialId }),
    freeze: async () => ({ bytes: frame, width: 8, height: 6, display: {
      id: '42', bounds: { x: -1920, y: 0, width: 1920, height: 1080 }, scaleFactor: 1.5, rotation: 0,
    }, source: {} }),
    isDisplayCurrent: () => displayCurrent, restore: async () => {},
    publish: input => library.importCaptured({ ...input, bytes: Buffer.from(input.bytes) }),
  });
  try {
    const first = value(await capture.begin({ trigger: 'workbench' }));
    expect(await capture.begin({ trigger: 'shortcut' })).toMatchObject({ ok: false, error: { code: 'CAPTURE_BUSY' } });
    value(await capture.cancel({ captureSessionId: first.captureSessionId }));
    expect(value(await library.connect('window').basket.list({ inBasket: false })).items).toEqual([]);
    const second = value(await capture.begin({ trigger: 'workbench' }));
    displayCurrent = false;
    expect(await capture.confirm({ captureSessionId: second.captureSessionId, selection: { x: 0, y: 0, width: 2, height: 2 } }))
      .toMatchObject({ ok: false, error: { code: 'DISPLAY_CHANGED' } });
    displayCurrent = true;
    const input = { captureSessionId: second.captureSessionId, selection: { x: 1, y: 1, width: 2, height: 2 } };
    const [left, right] = await Promise.all([capture.confirm(input), capture.confirm(input)]);
    expect(value(left)).toEqual(value(right));
    expect(value(await library.connect('window').basket.list({ inBasket: false })).items).toHaveLength(1);
    expect(await capture.confirm({ ...input, selection: { x: 0, y: 0, width: 3, height: 3 } }))
      .toMatchObject({ ok: false, error: { code: 'CAPTURE_SELECTION_CHANGED' } });
    value(await capture.cancel({ captureSessionId: second.captureSessionId }));
  } finally { library.close(); await rm(folder, { recursive: true, force: true }); }
});

test.each(['success', 'lost-reply', 'file-only'])('cancel waits for image publication, cleans up after %s and restores the desktop once', async reply => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-cancel-race-')), library = await openLibrary({ selectedRoot: folder });
  const bytes = await sharp({ create: { width: 4, height: 3, channels: 3, background: '#fff' } }).png().toBuffer();
  let release = () => {}, restored = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const capture = createCapture({ freeze: async () => ({ bytes, width: 4, height: 3, source: {}, display: { id: 'test', bounds: { x: 0, y: 0, width: 4, height: 3 }, scaleFactor: 1, rotation: 0 } }),
    isDisplayCurrent: () => true, restore: async () => { restored++; }, discard: material => library.discardCaptured({ materialId: material.materialId }),
    publish: async input => { await gate;
      if (reply === 'file-only') { await writeFile(join(folder, 'assets', `${input.importId}.png`), bytes); return { ok: false, error: { code: 'STORAGE_UNAVAILABLE', messageKey: 'STORAGE_UNAVAILABLE', actions: [] } }; }
      const saved = await library.importCaptured({ ...input, bytes: Buffer.from(input.bytes) });
      return reply === 'success' ? saved : { ok: false, error: { code: 'COMMAND_RESULT_UNKNOWN', messageKey: 'COMMAND_RESULT_UNKNOWN', actions: [] } }; } });
  try {
    const session = value(await capture.begin({ trigger: 'workbench' }));
    const publishing = capture.confirm({ captureSessionId: session.captureSessionId, selection: { x: 0, y: 0, width: 2, height: 2 } });
    const first = capture.cancel(session), repeated = capture.cancel(session);
    release();
    expect(await publishing).toMatchObject({ ok: false, error: { code: 'CANCELLED' } });
    expect(await first).toMatchObject({ ok: true }); expect(await repeated).toMatchObject({ ok: true });
    expect(restored).toBe(1); expect(capture.get(session).ok).toBe(false);
    expect(value(await library.connect('verify').materials.search({})).items).toEqual([]);
    expect((await readdir(join(folder, 'assets'), { recursive: true, withFileTypes: true })).filter(entry => entry.isFile())).toEqual([]);
  } finally { release(); library.close(); await rm(folder, { recursive: true, force: true }); }
});
