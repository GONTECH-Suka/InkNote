import { expect, test, vi } from 'vitest';
import { loadLocalImage } from '../src/renderer/src/images/scene';

test('local images use anonymous CORS before decoding so the development renderer can export pixels', async () => {
  let corsAtLoad: string | null = null;
  class BrowserImage {
    crossOrigin: string | null = null; onload: (() => void) | null = null; onerror: (() => void) | null = null;
    set src(_url: string) { corsAtLoad = this.crossOrigin; queueMicrotask(() => this.onload?.()); }
    async decode() {}
  }
  vi.stubGlobal('Image', BrowserImage);
  try { await loadLocalImage('app://inknote/assets/authorized?cap=test'); expect(corsAtLoad).toBe('anonymous'); }
  finally { vi.unstubAllGlobals(); }
});
