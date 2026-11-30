import { createCanvas, Image, type Canvas } from '@napi-rs/canvas';
import { vi } from 'vitest';

// jsdom supplies DOM events; the native test backend supplies actual browser Canvas drawing.
export function installBrowserCanvas() {
  const canvases = new WeakMap<HTMLCanvasElement, Canvas>();
  const descriptors = ['width', 'height'].map(key => [key, Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, key)!] as const);
  for (const [key, descriptor] of descriptors) Object.defineProperty(HTMLCanvasElement.prototype, key, {
    ...descriptor, set(this: HTMLCanvasElement, value: number) {
      descriptor.set!.call(this, value);
      const canvas = canvases.get(this); if (canvas) canvas[key as 'width' | 'height'] = value;
    },
  });
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    let canvas = canvases.get(this);
    if (!canvas) { canvas = createCanvas(this.width, this.height); canvases.set(this, canvas); }
    const context = canvas.getContext('2d');
    return new Proxy(context, {
      get(target, key) {
        if (key === 'drawImage') return (source: unknown, ...args: unknown[]) => Reflect.apply(target.drawImage, target,
          [source instanceof HTMLCanvasElement ? canvases.get(source) : source, ...args]);
        const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value;
      },
      set(target, key, value) { return Reflect.set(target, key, value, target); },
    }) as unknown as CanvasRenderingContext2D;
  });
  vi.stubGlobal('Image', Image);
  return () => {
    getContext.mockRestore();
    for (const [key, descriptor] of descriptors) Object.defineProperty(HTMLCanvasElement.prototype, key, descriptor);
  };
}
