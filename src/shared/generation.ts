import { z } from 'zod';
import type { AssetView } from './contracts';
export const generationPrepareSchema = z.object({ draftId: z.uuid(), expectedDraftSeq: z.number().int().nonnegative(), configRevision: z.uuid(),
  approvedMarkdown: z.string().max(200000).optional(), assetIds: z.array(z.uuid()).min(1).max(10).optional(), taskText: z.string().max(10000).default(''), analysisEnabled: z.boolean().default(false) }).strict();
export type GenerationPrepare = z.infer<typeof generationPrepareSchema>;
export interface GenerationPreview { previewId: string; draftId: string; configRevision: string; baseURL: string; model: string; expiresAt: number;
  markdown: string; template: string; rules: string; taskText: string; analysisEnabled: boolean; promptVersion: string; requestBytes: number;
  images: { imageId: string; asset: AssetView }[] }
export type GenerationState = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'superseded' | 'interrupted' | 'persistencePending';
export interface GenerationJob { jobId: string; draftId: string | null; state: GenerationState; errorCode?: string; candidateId?: string; resultAvailable: boolean; allowedActions: string[]; testKind?: 'text' | 'vision'; testResult?: 'success' | 'needsReview' | 'failed' }
export interface GenerationCandidate { candidateId: string; draftId: string; sourceDraftSeq: number; bodyMarkdown: string; suggestedTitle?: string; appliedBlockIds?: string[]; warnings: string[]; quality: 'valid' | 'partial' | 'invalid' }
