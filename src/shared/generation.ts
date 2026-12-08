import { z } from 'zod';
import type { AssetView } from './contracts';
import { generationPurposeSchema, type GenerationPurpose } from './assistant';
import type { ApprovedMaterialGroup } from './material-organization';
export const generationPrepareSchema = z.object({ draftId: z.uuid(), expectedDraftSeq: z.number().int().nonnegative(), configRevision: z.uuid(),
  purpose: generationPurposeSchema.optional(), selectedBlockIds: z.array(z.string().regex(/^\d+:\d+$/)).max(200000).optional(), assetIds: z.array(z.uuid()).max(10).optional(), taskText: z.string().max(10000).default('') }).strict();
export type GenerationScope = 'full' | 'partial' | 'empty';
export type GenerationPrepare = z.infer<typeof generationPrepareSchema>;
export interface GenerationPreview { previewId: string; draftId: string; configRevision: string; baseURL: string; model: string; expiresAt: number;
  purpose: GenerationPurpose; scope: GenerationScope; markdown: string; template: string; rules: string; taskText: string; promptVersion: string; requestBytes: number;
  images: { imageId: string; asset: AssetView }[]; materialGroups?: ApprovedMaterialGroup[] }
export type GenerationState = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'superseded' | 'interrupted' | 'persistencePending';
export interface GenerationJob { jobId: string; draftId: string | null; state: GenerationState; errorCode?: string; candidateId?: string; resultAvailable: boolean; allowedActions: string[]; testKind?: 'text' | 'vision'; testResult?: 'success' | 'needsReview' | 'failed' }
export interface GenerationCandidate { candidateId: string; draftId: string; sourceDraftSeq: number; sourceChanged?: boolean; bodyMarkdown: string; scope?: GenerationScope; suggestedTitle?: string; appliedBlockIds?: string[]; warnings: string[]; quality: 'valid' | 'partial' | 'invalid'; purpose?: GenerationPurpose; promptVersion?: string }
