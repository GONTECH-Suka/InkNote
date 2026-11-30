export interface Point { x: number; y: number }
export interface ImageSize { width: number; height: number }
export interface RectPx extends Point, ImageSize {}

export function imagePoint(point: Point, displayed: RectPx, actual: ImageSize): Point {
  if (![point.x, point.y, displayed.x, displayed.y, displayed.width, displayed.height, actual.width, actual.height].every(Number.isFinite) ||
      displayed.width <= 0 || displayed.height <= 0 || actual.width <= 0 || actual.height <= 0) throw new Error('INVALID_RECT');
  return { x: Math.max(0, Math.min(actual.width, (point.x - displayed.x) * actual.width / displayed.width)),
    y: Math.max(0, Math.min(actual.height, (point.y - displayed.y) * actual.height / displayed.height)) };
}

export function pixelCrop(rect: RectPx, size: ImageSize): RectPx {
  if (![rect.x, rect.y, rect.width, rect.height, size.width, size.height].every(Number.isFinite) || size.width <= 0 || size.height <= 0)
    throw new Error('INVALID_RECT');
  if (rect.width <= 0 || rect.height <= 0) throw new Error('EMPTY_SELECTION');
  const x = Math.max(0, Math.floor(rect.x)); const y = Math.max(0, Math.floor(rect.y));
  const right = Math.min(size.width, Math.ceil(rect.x + rect.width)); const bottom = Math.min(size.height, Math.ceil(rect.y + rect.height));
  if (right <= x || bottom <= y) throw new Error('EMPTY_SELECTION');
  return { x, y, width: right - x, height: bottom - y };
}
