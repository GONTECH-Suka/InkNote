import type { LibrarySession } from '../service/library';
import type { AssetView, Result } from './contracts';
import type { EditorPreferences } from './preferences';

export interface RuntimeState { state: 'ready' | 'noLibrary' | 'unavailable'; libraryEpoch: string | null; errorCode?: string }
export type InkNoteBridge = LibrarySession & { preferences: {
  get(): Promise<Result<EditorPreferences>>;
  setSaveMode(input: EditorPreferences): Promise<Result<EditorPreferences>>;
}; runtime: {
  getState(): Promise<RuntimeState>;
  chooseLibrary(): Promise<Result<RuntimeState>>;
  copyText(text: string): Promise<void>;
  confirmClose(): Promise<void>;
  importClipboard(): Promise<Result<{ materialId: string; asset: AssetView }>>;
  getAssetUrl(assetId: string): Promise<Result<{ url: string }>>;
  onCloseRequested(callback: () => void): () => void;
  onStateChanged(callback: (state: RuntimeState) => void): () => void;
} };
