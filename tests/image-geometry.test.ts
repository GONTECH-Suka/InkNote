import { expect, test } from 'vitest';
import { imagePoint, pixelCrop } from '../src/shared/image-geometry';

test('selection coordinates use the displayed image area and real pixel dimensions, with outward crop rounding', () => {
  // A 3000×1800 image displayed at 1000×600, with letterboxing offset.
  expect(imagePoint({ x: 150, y: 120 }, { x: 50, y: 20, width: 1000, height: 600 }, { width: 3000, height: 1800 }))
    .toEqual({ x: 300, y: 300 });
  expect(pixelCrop({ x: 10.3, y: 20.8, width: 99.2, height: 49.4 }, { width: 3000, height: 1800 }))
    .toEqual({ x: 10, y: 20, width: 100, height: 51 });
  expect(pixelCrop({ x: -2, y: -3, width: 12, height: 13 }, { width: 20, height: 20 }))
    .toEqual({ x: 0, y: 0, width: 10, height: 10 });
  expect(() => pixelCrop({ x: 5, y: 5, width: 0, height: 3 }, { width: 20, height: 20 })).toThrow('EMPTY_SELECTION');
  expect(() => pixelCrop({ x: NaN, y: 0, width: 3, height: 3 }, { width: 20, height: 20 })).toThrow('INVALID_RECT');
});
