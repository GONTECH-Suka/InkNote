import { z } from 'zod';
import { materialAdoptionSchema, materialSelectionSchema } from './material-organization';
import { annotationSchema, sourceSchema } from './annotations';
import { maxImageBytes, outputSpecSchema } from './images';
import { generationPrepareSchema } from './generation';

const id = z.uuid();
const seq = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const cursor = z.object({ updatedAt: seq, id }).strict().optional();
const draftId = z.object({ draftId: id }).strict();
const svgSource = z.string().max(maxImageBytes);
export const commandSchemas = {
  'generation.prepare': generationPrepareSchema,
  'generation.test': z.object({ kind: z.enum(['text','vision']), configRevision: id }).strict(),
  'generation.start': z.object({ previewId: id }).strict(),
  'generation.discardPreview': z.object({ previewId: id }).strict(),
  'generation.get': z.object({ jobId: id }).strict(),
  'generation.latest': draftId,
  'generation.cancel': z.object({ jobId: id }).strict(),
  'generation.retryPersist': z.object({ jobId: id }).strict(),
  'generation.getCandidate': z.object({ jobId: id }).strict(),
  'generation.markApplied': z.object({ jobId: id, blockIds: z.array(z.string().max(100)).max(10000) }).strict(),
  'generation.resolveCandidate': z.object({ jobId: id, action: z.enum(['accept','discard']) }).strict(),
  'images.prepareOutput': z.object({ spec: outputSpecSchema }).strict(),
  'images.inspect': z.object({ assetId: id }).strict(),
  'images.getSvgSource': z.object({ materialId: id }).strict(),
  'images.previewSvg': z.object({ source: svgSource }).strict(),
  'images.saveSvg': z.object({ materialId: id, source: svgSource, expectedRevision: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  'images.resolveLinks': z.object({ draftId: id, urls: z.array(z.string().max(4096)).max(10000) }).strict(),
  'images.moveFromNotes': z.object({ draftId: id, leaseId: id, expectedEditSeq: seq, relativePath: z.string().max(4096),
    keepOriginal: z.boolean().optional() }).strict(),
  'drafts.open': z.object({ intent: z.enum(['create', 'edit', 'append']), noteId: id.optional(), seedId: id.optional(),collectionId:id.optional(), organizeMaterials: z.literal(true).optional() }).strict(),
  'drafts.adoptMaterialOrganization': materialAdoptionSchema,
  'drafts.getMaterialOrganization': z.object({ draftId: id.optional() }).strict(),
  'drafts.rememberMaterialSelection': z.object({ draftId: id, selection: materialSelectionSchema }).strict(),
  'materials.prepareDraft': z.object({ orderedMaterialIds: z.array(id).min(1).max(200), expectedEditSeqs: z.array(seq).max(200), selectedAssetIds: z.array(id).max(100), trackUsageOnly: z.boolean().optional() }).strict(),
  'materials.remove': z.object({ materialIds: z.array(id).min(1).max(200), expectedBasketRevision: seq, retainedAssetIds: z.array(id).max(10000).optional() }).strict(),
  'materials.get': z.object({ materialId: id }).strict(),
  'materials.search': z.object({ query: z.string().max(200).optional(), usage: z.enum(['all','used','unused']).optional(),
    collectionId:id.optional(),uncollected:z.boolean().optional(),createdFrom:seq.optional(),createdBefore:seq.optional(),materialId:id.optional(),
    limit:z.number().int().min(1).max(200).optional(),cursor:z.object({createdAt:seq,id}).strict().optional() }).strict()
    .refine(v=>!(v.collectionId&&v.uncollected)&&!(v.createdFrom!==undefined&&v.createdBefore!==undefined&&v.createdFrom>=v.createdBefore)),
  'materials.rename': z.object({ materialId: id, name: z.string().max(1000), expectedName: z.string().max(1000) }).strict(),
  'materials.setStatus': z.object({ materialId: id, expectedEditSeq: seq, expectedStateSeq: seq, status: z.enum(['ignored', 'pending']) }).strict(),
  'materials.updateAnnotations': z.object({ materialId: id, expectedEditSeq: seq, annotations: annotationSchema, source: sourceSchema }).strict(),
  'basket.list': z.object({ status: z.enum(['pending', 'adopted', 'ignored']).optional(), usage: z.enum(['all', 'used', 'unused']).optional(), inBasket: z.boolean().optional(),
    limit: z.number().int().min(1).max(200).optional(), cursor: z.object({ basketOrder: seq, id }).strict().optional() }).strict(),
  'basket.update': z.object({ action: z.enum(['include', 'remove', 'reorder']), materialIds: z.array(id).min(1).max(200),
    expectedBasketRevision: seq, orderedIds: z.array(id).min(1).max(200).optional() }).strict(),
  'drafts.get': draftId,
  'drafts.list': z.object({ filter: z.literal('resumable'), limit: z.number().int().min(1).max(200).optional(), cursor }).strict(),
  'drafts.resume': z.object({draftId:id,collectionId:id.optional()}).strict(),
  'drafts.acquireEditor': draftId,
  'drafts.save': z.object({ draftId: id, leaseId: id, editSeq: seq, content: z.object({
    bodyMarkdown: z.string().max(2_000_000), attachmentAssetIds: z.array(id).max(100),
    decisions: z.array(z.object({ materialId: id, decision: z.enum(['adopt', 'ignore', 'pending']), expectedEditSeq: seq, expectedStateSeq: seq }).strict()).max(200).optional(),
  }).strict() }).strict(),
  'drafts.close': z.object({ draftId: id, leaseId: id, action: z.enum(['retain', 'discard']) }).strict(),
  'notes.save': z.object({ draftId: id, expectedEditSeq: seq }).strict(),
  'notes.getExternalState': draftId,
  'notes.reassociate': z.object({ draftId: id, relativePath: z.string().min(1).max(4096) }).strict(),
  'notes.getExternalRecovery': draftId,
  'notes.rememberExternalMerge': z.object({ draftId: id, expectedEditSeq: seq, diskRevision: z.string().max(100), bodyMarkdown: z.string().max(2_000_000) }).strict(),
  'notes.resolveExternalChange': z.object({ draftId: id, expectedEditSeq: seq, diskRevision: z.string().max(100), resolutionId: id,
    action: z.enum(['adopt','copy','merge','reload']), bodyMarkdown: z.string().max(2_000_000).optional(), attachmentAssetIds: z.array(id).max(100).optional() }).strict(),
  'notes.read': z.object({ noteId: id }).strict(),
  'notes.remove': z.object({ noteId: id, expectedUpdatedAt: seq, expectedFileRevision: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional() }).strict(),
  'notes.getDeletionInfo': z.object({ noteId: id }).strict(),
  'notes.search': z.object({ query: z.string().max(200), limit: z.number().int().min(1).max(200).optional(), cursor,
    collectionId:id.optional(),uncollected:z.boolean().optional(),modifiedFrom:seq.optional(),modifiedBefore:seq.optional() }).strict()
    .refine(v=>!(v.collectionId&&v.uncollected)&&!(v.modifiedFrom!==undefined&&v.modifiedBefore!==undefined&&v.modifiedFrom>=v.modifiedBefore)),
  'collections.list':z.object({}).strict(),
  'materialCollections.list':z.object({}).strict(),
  'materialCollections.create':z.object({name:z.string().max(200)}).strict(),
  'materialCollections.rename':z.object({collectionId:id,name:z.string().max(200)}).strict(),
  'materialCollections.remove':z.object({collectionId:id}).strict(),
  'materialCollections.updateMemberships':z.object({materialIds:z.array(id).min(1).max(200),changes:z.array(z.object({collectionId:id,included:z.boolean()}).strict()).max(200)}).strict(),
  'collections.create':z.object({name:z.string().max(200)}).strict(),
  'collections.rename':z.object({collectionId:id,name:z.string().max(200)}).strict(),
  'collections.remove':z.object({collectionId:id}).strict(),
  'collections.updateMemberships':z.object({noteIds:z.array(id).min(1).max(200),changes:z.array(z.object({collectionId:id,included:z.boolean()}).strict()).max(200)}).strict(),
  'notes.getOperation': z.object({ operationId: id }).strict(),
  'notes.recover': z.object({ operationId: id, expectedAttempt: seq,
    action: z.enum(['retry', 'defer', 'abortUnwritten', 'saveAsNew']) }).strict(),
} as const;
export type Command = keyof typeof commandSchemas;
export type CommandPayload<C extends Command> = z.infer<(typeof commandSchemas)[C]>;
