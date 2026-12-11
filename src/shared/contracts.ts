import type { AnnotationDocument, MaterialSource } from './annotations';
import type { MaterialSelection, MaterialSourceGroup } from './material-organization';

export type Result<T> = { ok: true; value: T } | {
  ok: false; error: { code: string; messageKey: string; actions: string[]; operationId?: string };
};
export type Intent = 'create' | 'edit' | 'append';
export type DraftLifecycle = 'active' | 'retained' | 'closed' | 'discarded';
export interface MaterialStamp { materialId: string; editSeq: number; stateSeq: number }
export interface MaterialDecision { materialId: string; decision: 'adopt' | 'ignore' | 'pending'; expectedEditSeq: number; expectedStateSeq: number }
export interface FrozenDecision extends MaterialDecision { inputEditSeq: number }
export interface DraftContent { bodyMarkdown: string; attachmentAssetIds: string[]; decisions?: MaterialDecision[] }
export interface DraftSnapshot extends DraftContent {
  id: string;
  intent: Intent;
  targetNoteId: string | null;
  noteRef?: string;
  lifecycle: DraftLifecycle;
  editSeq: number;
  savedSeq: number | null;
  contextEpoch: number;
  activeOperationId: string | null;
  updatedAt: number;
  inputMaterialSeqs: MaterialStamp[];
  decisions: MaterialDecision[];
  selectedAssetIds: string[];
  materialOrganization?: true;
  materialSourceGroups?: MaterialSourceGroup[];
  materialSelection?: MaterialSelection;
}
export interface DraftSummary {
  id: string; title: string; intent: Intent; targetNoteId: string | null;
  editSeq: number; savedSeq: number | null; activeOperationId: string | null; updatedAt: number;
  materialOrganization?: true;
}
export interface NoteView { id: string; title: string; bodyMarkdown: string; updatedAt: number; images: AssetView[]; fileRevision?: string }
export interface NoteSummary { id: string; title: string; updatedAt: number; collectionIds?: string[]; availability?: 'missing' }
export interface AssetView {
  assetId: string; width: number; height: number; mime: string;
  kind: 'original' | 'rendered' | 'crop'; availability: 'ready' | 'missing' | 'unreadable';
  originalAssetId?: string;
}
export type MaterialStatus = 'pending' | 'adopted' | 'ignored';
export interface MaterialSnapshot { id: string; name: string; collectionIds: string[]; originalAssetId: string; editSeq: number; stateSeq: number; used: boolean;
  mime: string;
  status: MaterialStatus; inBasket: boolean; basketOrder: number; createdAt: number;
  annotations: AnnotationDocument; source: MaterialSource; width: number; height: number }
export interface PageCursor { updatedAt: number; id: string }
export interface SaveView {
  state: 'saved' | 'saving' | 'pendingRecovery' | 'aborted';
  operationId: string; attemptNo: number; noteId?: string; savedSeq?: number;
  allowedActions: string[]; errorCode?: string;
  warnings?: string[];
}
export interface RecoveryView {
  state: 'applied' | 'retryable' | 'unresolved' | 'aborted';
  operationId: string; attemptNo: number; noteId?: string; draftId?: string;
  allowedActions: string[]; warningCode?: string;
}
