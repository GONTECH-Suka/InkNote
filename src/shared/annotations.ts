import { z } from 'zod';

const finite = z.number().finite().min(-1_000_000).max(1_000_000);
const rect = z.object({ x: finite.nonnegative(), y: finite.nonnegative(), width: finite.positive(), height: finite.positive() }).strict();
const color = z.string().regex(/^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i);
export const annotationSchema = z.object({ schemaVersion: z.literal(1), items: z.array(z.discriminatedUnion('kind', [
  z.object({ id: z.uuid(), kind: z.literal('pen'), points: z.array(finite).min(4).max(40_000).refine(points => points.length % 2 === 0),
    color, widthPx: z.number().min(0.1).max(128) }).strict(),
  z.object({ id: z.uuid(), kind: z.enum(['rect', 'highlight']), rect, color,
    widthPx: z.number().min(0.1).max(128), opacity: z.number().min(0).max(1) }).strict(),
  z.object({ id: z.uuid(), kind: z.enum(['question', 'comment']), rect: rect.optional(), text: z.string().max(10_000) }).strict(),
])).max(1000), crops: z.array(z.object({ cropId: z.uuid(), rect }).strict()).max(20) }).strict();
export const sourceSchema = z.object({ appName: z.string().max(256).optional(), windowTitle: z.string().max(2048).optional(),
  url: z.string().max(2048).optional(), capturedAt: z.number().int().nonnegative().optional() }).strict();
export type AnnotationDocument = z.infer<typeof annotationSchema>;
export type MaterialSource = z.infer<typeof sourceSchema>;
export const emptyAnnotations = (): AnnotationDocument => ({ schemaVersion: 1, items: [], crops: [] });
export function textAnnotations(document: AnnotationDocument) {
  let question = 0, comment = 0;
  return document.items.flatMap(item => {
    if (item.kind !== 'question' && item.kind !== 'comment') return [];
    return [{ item, label: item.kind === 'question' ? `Q${++question}` : `C${++comment}`, scope: item.rect ? '所选区域' : '整张图片' }];
  });
}
