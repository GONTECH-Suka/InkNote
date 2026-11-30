import { expect, test } from 'vitest';
import { createCapture } from '../src/main/capture-session';
import { openLibrary } from '../src/service/library';
import { mkdtemp, rm } from 'node:fs/promises';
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
