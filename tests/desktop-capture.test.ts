import { expect, test, vi } from 'vitest';
import sharp from 'sharp';

const system = vi.hoisted(() => ({ visible: true, bytes: Buffer.alloc(0), ids: ['wrong', '42'], log: [] as string[], hang: false }));
vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [{ isVisible: () => system.visible, isDestroyed: () => false,
    hide() { system.log.push('hide'); system.visible = false; }, show() { system.visible = true; }, focus() {} }] },
  screen: { getCursorScreenPoint: () => ({ x: -300, y: 10 }),
    getDisplayNearestPoint: () => ({ id: 42, bounds: { x: -1280, y: 0, width: 1280, height: 720 }, scaleFactor: 1.5, rotation: 0 }),
    getAllDisplays: () => [{ id: 42, bounds: { x: -1280, y: 0, width: 1280, height: 720 }, scaleFactor: 1.5, rotation: 0 }] },
  desktopCapturer: { getSources: async () => { system.log.push('capture'); if (system.hang) return new Promise<never>(() => {}); return system.ids.map(display_id => ({ display_id, thumbnail: {
    isEmpty: () => false, toPNG: () => { if (display_id !== '42') throw new Error('wrong source'); return system.bytes; },
  } })); } },
}));
vi.mock('get-windows', () => ({ activeWindow: async () => undefined }));
import { createDesktopCapture } from '../src/main/desktop-capture';

test('desktop adapter hides InkNote before capture, matches display id, and reports actual encoded dimensions', async () => {
  system.bytes = await sharp({ create: { width: 6, height: 4, channels: 3, background: '#ffffff' } }).png().toBuffer();
  system.visible = true; system.log = []; system.ids = ['wrong', '42'];
  const adapter = createDesktopCapture();
  const frame = await adapter.freeze();
  expect(system.log).toEqual(['hide', 'capture']);
  expect(frame).toMatchObject({ width: 6, height: 4, display: { id: '42', scaleFactor: 1.5, bounds: { x: -1280 } } });
  expect(adapter.isDisplayCurrent(frame.display)).toBe(true);
  await adapter.restore(); expect(system.visible).toBe(true);
  system.ids = [''];
  await expect(adapter.freeze()).rejects.toThrow('CAPTURE_SOURCE_UNAVAILABLE');
  await adapter.restore();
});

test('a stalled system screenshot fails within a bounded time so the session can restore hidden windows', async () => {
  system.hang = true; system.visible = true; vi.useFakeTimers();
  const adapter = createDesktopCapture(); let error: string | null = null;
  const pending = adapter.freeze().catch(cause => { error = cause.message; });
  try {
    await vi.advanceTimersByTimeAsync(5101);
    expect(error).toBe('CAPTURE_FAILED');
    await pending; await adapter.restore(); expect(system.visible).toBe(true);
  } finally { system.hang = false; await adapter.restore(); vi.useRealTimers(); }
});
