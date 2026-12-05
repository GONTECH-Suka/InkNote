import { z } from 'zod';
import { imageOccurrences } from './composition';

export const materialSelectionSchema = z.object({
  blockIds: z.array(z.string().regex(/^\d+:\d+$/)).max(200000),
  assetIds: z.array(z.uuid()).max(10),
  taskText: z.string().max(10000),
}).strict();
export type MaterialSelection = z.infer<typeof materialSelectionSchema>;
export const materialAdoptionSchema = z.object({
  draftId: z.uuid(),
  targetDraftId: z.uuid().optional(),
  expectedTargetEditSeq: z.number().int().nonnegative().optional(),
  collectionId: z.uuid().optional(),
  markdown: z.string().min(1).max(2_000_000),
}).strict();
export type MaterialAdoption = z.infer<typeof materialAdoptionSchema>;

export const materialSourceGroupSchema = z.object({
  label: z.string().min(1).max(100),
  assetIds: z.array(z.uuid()).max(10),
  textFrom: z.number().int().nonnegative(),
  to: z.number().int().nonnegative(),
}).strict();
export type MaterialSourceGroup = z.infer<typeof materialSourceGroupSchema>;
export interface ApprovedMaterialGroup { label: string; imageIds: string[]; markdown: string }

// Version 13 did not store provenance. Use only the generated image lines at
// the beginning of each group, never image references inside its annotations.
export function legacyMaterialGroups(markdown: string): MaterialSourceGroup[] {
  const headings = [...markdown.matchAll(/^## (素材 \d+)\r?$/gm)];
  const starts = headings.length ? headings.map(item => ({ at: item.index + item[0].length, from: item.index, label: item[1] })) :
    [{ at: 0, from: 0, label: '素材 1' }];
  return starts.map(({ at, label }, index) => {
    const to = starts[index + 1]?.from ?? markdown.length;
    let textFrom = at;
    const assetIds: string[] = [];
    const lines = imageOccurrences(markdown.slice(at, to));
    for (const image of lines) {
      if (markdown.slice(textFrom, at + image.from).trim() || !image.markdown.startsWith(`![${label}]`)) break;
      assetIds.push(image.assetId); textFrom = at + image.to;
    }
    return { label, assetIds, textFrom, to };
  });
}

export function approveMaterialGroups(source: string, groups: MaterialSourceGroup[], ranges: { from: number; to: number }[], images: Map<string, string>): ApprovedMaterialGroup[] {
  return groups.flatMap(group => {
    const markdown = ranges.flatMap(range => {
      const from = Math.max(range.from, group.textFrom), to = Math.min(range.to, group.to);
      return to > from ? [source.slice(from, to).trim()] : [];
    }).filter(Boolean).join('\n\n');
    const imageIds = group.assetIds.flatMap(id => { const imageId = images.get(id); return imageId ? [imageId] : []; });
    return markdown || imageIds.length ? [{ label: group.label, imageIds, markdown }] : [];
  });
}

export function materialRequestMarkdown(groups: ApprovedMaterialGroup[]) {
  return groups.map(group => [`## ${group.label}（${group.imageIds.join('、') || '图片未发送'}）`, group.markdown].filter(Boolean).join('\n\n')).join('\n\n');
}
