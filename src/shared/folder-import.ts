import { z } from 'zod';

export const folderImportId = z.uuid();
export const folderImportConfirm = z.object({ id: folderImportId, createCollection: z.boolean(), copyAgain: z.boolean() }).strict();
export type FolderImportConfirm = z.infer<typeof folderImportConfirm>;

export type FolderImportIssueReason = 'noteUnreadable' | 'noteTooLarge' | 'invalidPath' | 'missingImage' |
  'unsupportedImage' | 'outsideImage' | 'missingLink' | 'unsupportedEmbed' | 'recovery';
export interface FolderImportIssue { note: string; reference?: string; reason: FolderImportIssueReason }
export interface FolderImportReport { noteCount: number; imageCount: number; issueCount: number; issues: FolderImportIssue[] }
export interface ImportedFolder extends FolderImportReport {
  kind: 'imported'; name: string; collectionId?: string; notes: { id: string; path: string }[];
}
export interface FolderImportPreview extends FolderImportReport {
  id: string; name: string; collectionName: string; previous?: ImportedFolder;
}
export type FolderImportOutcome = ImportedFolder | { kind: 'review'; preview: FolderImportPreview };
export type FolderImportProgress = { phase: 'scan' | 'copy' | 'publish'; done: number; total?: number };
