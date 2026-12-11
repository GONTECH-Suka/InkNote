import { z } from 'zod';
import type { AnnotationDocument } from './annotations';
import type { AssetView } from './contracts';
import type { RectPx } from './image-geometry';

export const maxImageBytes = 20 * 1024 * 1024;
export const maxImagePixels = 32_000_000;
export const imageFileExtensions = ['png', 'jpg', 'jpeg', 'svg'];
export const svgMime = 'image/svg+xml';
export type AssetExtension = 'png' | 'jpg' | 'svg';
export const assetDirectories = { screenshots: 'assets/screenshots', images: 'assets/images', svg: 'assets/svg' } as const;

export function assetDirectory(mime: string | undefined, screenshot = false) {
  if (mime === svgMime) return assetDirectories.svg;
  return screenshot ? assetDirectories.screenshots : assetDirectories.images;
}

export function imageMimeForPath(path: string) {
  const extension = /\.([a-z]+)$/i.exec(path)?.[1].toLowerCase();
  if (extension === 'svg') return svgMime;
  if (extension === 'png') return 'image/png';
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg';
  return undefined;
}

export function assetExtension(mime: string): AssetExtension {
  if (mime === svgMime) return 'svg';
  return mime === 'image/png' ? 'png' : 'jpg';
}

export const outputSpecSchema = z.object({ materialId: z.uuid(), editSeq: z.number().int().nonnegative(),
  range: z.union([z.literal('full'), z.object({ cropId: z.uuid() }).strict()]), includeAnnotations: z.boolean(),
  confirmedSize: z.object({ width: z.number().int().min(1).max(32768), height: z.number().int().min(1).max(32768) }).strict().optional(),
}).strict();
export type OutputSpec = z.infer<typeof outputSpecSchema>;
export interface OutputTicket { ticketId: string; sourceAsset: AssetView; annotations: AnnotationDocument;
  rect: RectPx; targetWidth: number; targetHeight: number; spec: OutputSpec }
export type OutputPreparation = { kind: 'ready'; asset: AssetView } | { kind: 'render'; ticket: OutputTicket };
