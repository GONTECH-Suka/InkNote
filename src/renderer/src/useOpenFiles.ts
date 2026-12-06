import { useRef, useState } from 'react';
import type { DraftSnapshot, SaveView } from '../../shared/contracts';
import { markdownMetadata } from '../../shared/markdown';
import type { EditorSession } from './Editor';
import type { ExternalNoteState } from '../../shared/external-notes';
import { t } from '../../shared/i18n';

export interface FileBuffer {
  record: DraftSnapshot; leaseId: string; text: string; revision: number; savedRevision: number;
  operation?: SaveView; submittedRevision?: number; error?: string; editorSession: EditorSession;
  metadata: ReturnType<typeof markdownMetadata>;
  external?: ExternalNoteState;
  externalRecovery?: boolean;
}
export const changed = (file: FileBuffer) => file.record.targetNoteId ? file.revision !== file.savedRevision : Boolean(file.text.trim() || file.record.attachmentAssetIds.length);
export const nameOf = (file: FileBuffer) => file.metadata.title ||
  (file.record.noteRef && !/--[a-f0-9-]{36}\.md$/i.test(file.record.noteRef) ? file.record.noteRef.split('/').at(-1)!.replace(/\.md$/i, '') : t('未命名笔记'));
// Server metadata belongs to the submitted snapshot; later local edits retain
// their attachment and decision state along with the current editor document.
export function mergeDraftResponse(current: FileBuffer, response: DraftSnapshot, submittedRevision: number): DraftSnapshot {
  return current.revision === submittedRevision ? response : { ...response,
    attachmentAssetIds: current.record.attachmentAssetIds, decisions: current.record.decisions };
}

// One owner updates the synchronous command view and React snapshot together.
// Editor history and derived Markdown data live for the lifetime of an open file.
export function useOpenFiles() {
  const [files, setFiles] = useState<FileBuffer[]>([]), buffers = useRef<FileBuffer[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null), activeRef = useRef<string | null>(null);
  const get = (id: string | null) => buffers.current.find(file => file.record.id === id);
  function replace(next: FileBuffer[]) { buffers.current = next; setFiles(next); }
  function put(input: Omit<FileBuffer, 'metadata'>) {
    const previous = get(input.record.id);
    const file = { ...input, metadata: previous?.text === input.text ? previous.metadata : markdownMetadata(input.text) };
    replace(previous ? buffers.current.map(old => old.record.id === file.record.id ? file : old) : [...buffers.current, file]);
  }
  function activate(id: string | null) { activeRef.current = id; setActiveId(id); }
  return { files, activeId, get, put, replace, activate, all: () => buffers.current, active: () => activeRef.current };
}
