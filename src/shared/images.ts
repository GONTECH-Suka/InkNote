import { z } from 'zod';
import type { AnnotationDocument } from './annotations';
import type { AssetView } from './contracts';
import type { RectPx } from './image-geometry';

export const outputSpecSchema = z.object({ materialId: z.uuid(), editSeq: z.number().int().nonnegative(),
  range: z.union([z.literal('full'), z.object({ cropId: z.uuid() }).strict()]), includeAnnotations: z.boolean(),
  confirmedSize: z.object({ width: z.number().int().min(1).max(32768), height: z.number().int().min(1).max(32768) }).strict().optional(),
}).strict();
export type OutputSpec = z.infer<typeof outputSpecSchema>;
export interface OutputTicket { ticketId: string; sourceAsset: AssetView; annotations: AnnotationDocument;
  rect: RectPx; targetWidth: number; targetHeight: number; spec: OutputSpec }
export type OutputPreparation = { kind: 'ready'; asset: AssetView } | { kind: 'render'; ticket: OutputTicket };
