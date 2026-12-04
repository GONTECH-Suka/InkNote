import type { DraftSnapshot } from './contracts';
export interface ExternalNoteState {
  kind: 'unchanged' | 'changed' | 'missing' | 'unreadable';
  diskRevision: string; diskBody: string | null; baseBody: string | null;
  mergeBody?: string;
  recoveryAvailable?: boolean;
}
export interface ResolveExternalInput {
  draftId: string; expectedEditSeq: number; diskRevision: string; resolutionId: string;
  action: 'adopt' | 'copy' | 'merge' | 'reload'; bodyMarkdown?: string;
  attachmentAssetIds?: string[];
}
export interface ExternalResolution { draft: DraftSnapshot; saveAsNew?: boolean }
