import { BrowserWindow, desktopCapturer, screen } from 'electron';
import { activeWindow } from 'get-windows';
import type { DisplaySnapshot, FrozenCapture } from '../shared/capture';
import type { MaterialSource } from '../shared/annotations';

export function createDesktopCapture() {
  let hidden: BrowserWindow[] = []; let focused: BrowserWindow | null = null;
  return {
    async freeze(): Promise<FrozenCapture> {
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const snapshot: DisplaySnapshot = { id: String(display.id), bounds: { ...display.bounds }, scaleFactor: display.scaleFactor, rotation: display.rotation };
      const capturedAt = Date.now();
      const source: Promise<MaterialSource> = Promise.race([activeWindow({ accessibilityPermission: false, screenRecordingPermission: false }).then(value => value && value.owner.processId !== process.pid ? {
        appName: value.owner.name.slice(0, 256), windowTitle: value.title.slice(0, 2048),
        ...('url' in value && value.url && value.url.length <= 2048 ? { url: value.url } : {}), capturedAt,
      } : { capturedAt }).catch(() => ({ capturedAt })), new Promise<MaterialSource>(resolve => setTimeout(() => resolve({ capturedAt }), 200))]);
      focused = BrowserWindow.getFocusedWindow();
      hidden = BrowserWindow.getAllWindows().filter(window => window.isVisible());
      for (const window of hidden) window.hide();
      // Allow the desktop compositor to paint the hidden windows before freezing.
      await new Promise(resolve => setTimeout(resolve, 100));
      let deadline: ReturnType<typeof setTimeout> | undefined;
      const sources = await Promise.race([
        desktopCapturer.getSources({ types: ['screen'], fetchWindowIcons: false,
          thumbnailSize: { width: Math.ceil(display.bounds.width * display.scaleFactor), height: Math.ceil(display.bounds.height * display.scaleFactor) } }),
        new Promise<never>((_resolve, reject) => { deadline = setTimeout(() => reject(new Error('CAPTURE_FAILED')), 5000); }),
      ]).finally(() => { if (deadline) clearTimeout(deadline); });
      const chosen = sources.find(source => source.display_id === snapshot.id);
      if (!chosen || chosen.thumbnail.isEmpty()) throw new Error('CAPTURE_SOURCE_UNAVAILABLE');
      const bytes = chosen.thumbnail.toPNG();
      if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error('CAPTURE_FAILED');
      const width = bytes.readUInt32BE(16); const height = bytes.readUInt32BE(20);
      if (!width || !height || width * height > 32_000_000 || bytes.length > 20 * 1024 * 1024) throw new Error('IMAGE_TOO_LARGE');
      const sourceSnapshot = await source;
      return { bytes: new Uint8Array(bytes), width, height, display: snapshot, source: sourceSnapshot };
    },
    isDisplayCurrent(snapshot: DisplaySnapshot) {
      const display = screen.getAllDisplays().find(display => String(display.id) === snapshot.id);
      return Boolean(display && display.scaleFactor === snapshot.scaleFactor && display.rotation === snapshot.rotation &&
        ['x', 'y', 'width', 'height'].every(key => display.bounds[key as keyof typeof display.bounds] === snapshot.bounds[key as keyof typeof snapshot.bounds]));
    },
    async restore() {
      for (const window of hidden) if (!window.isDestroyed()) window.show();
      if (focused && !focused.isDestroyed()) focused.focus();
      hidden = []; focused = null;
    },
  };
}
