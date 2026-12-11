import type { LibrarySession } from '../service/library';
import type { AssetView, Result } from './contracts';
import type { EditorPreferences } from './preferences';
import type { Language } from './i18n';
import type { ListedModel, ModelConfigurationInput, ModelListInput, PublicModelConfiguration } from './model';
import type { GenerationJob } from './generation';
import type { DesktopBridge } from './desktop';
import type { TerminalBridge } from './terminal';
import type { FolderImportConfirm, FolderImportOutcome, FolderImportPreview, FolderImportProgress } from './folder-import';

export interface RuntimeState { state: 'ready' | 'noLibrary' | 'unavailable'; libraryEpoch: string | null; libraryPath?: string; workspaceChanged?: boolean; errorCode?: string }
export type NoteMenuAction = 'collections' | 'dismissed';
export type InkNoteBridge = LibrarySession & { desktop?: DesktopBridge; terminal?: TerminalBridge; model?: {
  getConfiguration(): Promise<Result<PublicModelConfiguration>>;
  configure(input: ModelConfigurationInput): Promise<Result<PublicModelConfiguration>>;
  listModels?(input: ModelListInput): Promise<Result<ListedModel[]>>;
  test(input: { kind: 'text' | 'vision'; configRevision: string }): Promise<Result<{ jobId: string }>>;
  getTest(input: { jobId: string }): Promise<Result<GenerationJob>>;
  cancelTest(input: { jobId: string }): Promise<Result<GenerationJob>>;
}; preferences: {
  get(): Promise<Result<EditorPreferences>>;
  setSaveMode(input: EditorPreferences): Promise<Result<EditorPreferences>>;
  getLanguage?(): Promise<Result<Language>>;
  setLanguage?(language: Language): Promise<Result<Language>>;
  onLanguageChanged?(callback: (language: Language) => void): () => void;
}; runtime: {
  getState(): Promise<RuntimeState>;
  chooseNoteFile?(): Promise<Result<{ relativePath: string }>>;
  chooseWorkspaceImage?(): Promise<Result<{ relativePath: string }>>;
  showNoteMenu?(input: { noteId: string }): Promise<Result<NoteMenuAction>>;
  chooseLibrary(): Promise<Result<RuntimeState>>;
  backupLibrary?(): Promise<Result<{ destination: string }>>;
  importLibrary?(): Promise<Result<RuntimeState>>;
  chooseImportFolder?(): Promise<Result<FolderImportPreview>>;
  confirmFolderImport?(input: FolderImportConfirm): Promise<Result<FolderImportOutcome>>;
  cancelFolderImport?(id?: string, wait?: boolean): Promise<Result<void>>;
  onFolderImportProgress?(callback: (progress: FolderImportProgress) => void): () => void;
  copyText(text: string): Promise<void>;
  reserveClose?(): Promise<boolean>;
  releaseClose?(): Promise<void>;
  confirmClose(): Promise<boolean | void>;
  importClipboard(input?: { materialCollectionId?: string }): Promise<Result<{ materialId: string; asset: AssetView }>>;
  importImageFile?(input?: { materialCollectionId?: string }): Promise<Result<{ materialId: string; asset: AssetView }>>;
  getAssetUrl(assetId: string): Promise<Result<{ url: string }>>;
  getGenerationImageUrl?(input: { previewId: string; imageId: string }): Promise<Result<{ url: string }>>;
  onCloseRequested(callback: () => void): () => void;
  onStateChanged(callback: (state: RuntimeState) => void): () => void;
  onNotesChanged?(callback: (noteIds: string[]) => void): () => void;
} };
