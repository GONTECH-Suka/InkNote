import { contextBridge, ipcRenderer } from 'electron';
import type { InkNoteBridge, RuntimeState } from '../shared/bridge';
import type { Command } from '../shared/commands';
import type { CaptureBridge, CaptureCompleted } from '../shared/capture';
import type { DesktopState } from '../shared/desktop';
import type { Language } from '../shared/i18n';
import type { TerminalEvent } from '../shared/terminal';

let epoch: string | null = null;
const terminalListeners = new Set<(event: TerminalEvent) => void>();
ipcRenderer.on('inknote:terminal:event', (_event, message: TerminalEvent) => {
  for (const listener of terminalListeners) listener(message);
});
async function invoke(command: Command, payload: unknown) {
  if (!epoch) {
    const state: RuntimeState = await ipcRenderer.invoke('inknote:runtime:getState');
    epoch = state.libraryEpoch;
  }
  return ipcRenderer.invoke('inknote:command', { epoch, command, payload });
}
const bridge: InkNoteBridge = {
  terminal: {
    start: input => ipcRenderer.invoke('inknote:terminal:start', epoch, input),
    resize: input => ipcRenderer.invoke('inknote:terminal:resize', input),
    write: input => ipcRenderer.invoke('inknote:terminal:write', input),
    stop: id => ipcRenderer.invoke('inknote:terminal:stop', id),
    onEvent(callback) {
      terminalListeners.add(callback);
      return () => { terminalListeners.delete(callback); };
    },
  },
  desktop: {
    showWindow: () => ipcRenderer.invoke('inknote:desktop:showWindow'),
    setModalWindowControls: locked => ipcRenderer.invoke('inknote:desktop:setModalWindowControls', locked),
    getState: () => ipcRenderer.invoke('inknote:desktop:getState'),
    retryScreenshotShortcut: () => ipcRenderer.invoke('inknote:desktop:retryScreenshotShortcut'),
    onStateChanged(callback) {
      const listener = (_event: unknown, state: DesktopState) => callback(state);
      ipcRenderer.on('inknote:desktop:stateChanged', listener);
      return () => ipcRenderer.removeListener('inknote:desktop:stateChanged', listener);
    },
  },
  model: {
    getConfiguration: () => ipcRenderer.invoke('inknote:model:getConfiguration'), configure: input => ipcRenderer.invoke('inknote:model:configure', input),
    listModels: input => ipcRenderer.invoke('inknote:model:listModels', input),
    test: input => invoke('generation.test', input), getTest: input => invoke('generation.get', input), cancelTest: input => invoke('generation.cancel', input),
  },
  generation: {
    markApplied: input => invoke('generation.markApplied', input),
    test: input => invoke('generation.test', input),
    prepare: input => invoke('generation.prepare', input), start: input => invoke('generation.start', input), discardPreview: input => invoke('generation.discardPreview', input),
    get: input => invoke('generation.get', input), latest: input => invoke('generation.latest', input), cancel: input => invoke('generation.cancel', input),
    retryPersist: input => invoke('generation.retryPersist', input), getCandidate: input => invoke('generation.getCandidate', input), resolveCandidate: input => invoke('generation.resolveCandidate', input),
  },
  preferences: {
    get: () => ipcRenderer.invoke('inknote:preferences:get'), setSaveMode: input => ipcRenderer.invoke('inknote:preferences:setSaveMode', input),
    getLanguage: () => ipcRenderer.invoke('inknote:preferences:getLanguage'),
    setLanguage: language => ipcRenderer.invoke('inknote:preferences:setLanguage', language),
    onLanguageChanged(callback) {
      const listener = (_event: unknown, language: Language) => callback(language);
      ipcRenderer.on('inknote:preferences:languageChanged', listener);
      return () => ipcRenderer.removeListener('inknote:preferences:languageChanged', listener);
    },
  },
  images: {
    inspect: input => invoke('images.inspect', input),
    getSvgSource: input => invoke('images.getSvgSource', input),
    previewSvg: input => invoke('images.previewSvg', input),
    saveSvg: input => invoke('images.saveSvg', input),
    resolveLinks: input => invoke('images.resolveLinks', input),
    moveFromNotes: input => invoke('images.moveFromNotes', input),
    prepareOutput: input => invoke('images.prepareOutput', input),
    completeOutput: input => ipcRenderer.invoke('inknote:images:completeOutput', { epoch, ...input }),
  },
  materials: {
    search: input => invoke('materials.search', input),
    rename: input => invoke('materials.rename', input),
    remove: input => invoke('materials.remove', input),
    prepareDraft: input => invoke('materials.prepareDraft', input), get: input => invoke('materials.get', input),
    setStatus: input => invoke('materials.setStatus', input), updateAnnotations: input => invoke('materials.updateAnnotations', input),
  },
  materialCollections: {
    list: input => invoke('materialCollections.list', input), create: input => invoke('materialCollections.create', input),
    rename: input => invoke('materialCollections.rename', input), remove: input => invoke('materialCollections.remove', input),
    updateMemberships: input => invoke('materialCollections.updateMemberships', input),
  },
  basket: { list: input => invoke('basket.list', input), update: input => invoke('basket.update', input) },
  drafts: {
    open: input => invoke('drafts.open', input), get: input => invoke('drafts.get', input),
    list: input => invoke('drafts.list', input), resume: input => invoke('drafts.resume', input),
    acquireEditor: input => invoke('drafts.acquireEditor', input), save: input => invoke('drafts.save', input),
    adoptMaterialOrganization: input => invoke('drafts.adoptMaterialOrganization', input),
    getMaterialOrganization: input => invoke('drafts.getMaterialOrganization', input),
    rememberMaterialSelection: input => invoke('drafts.rememberMaterialSelection', input),
    close: input => invoke('drafts.close', input),
  },
  notes: {
    getExternalState: input => invoke('notes.getExternalState', input),
    reassociate: input => invoke('notes.reassociate', input),
    getExternalRecovery: input => invoke('notes.getExternalRecovery', input),
    rememberExternalMerge: input => invoke('notes.rememberExternalMerge', input),
    resolveExternalChange: input => invoke('notes.resolveExternalChange', input),
    remove: input => invoke('notes.remove', input),
    getDeletionInfo: input => invoke('notes.getDeletionInfo', input),
    read: input => invoke('notes.read', input), search: input => invoke('notes.search', input),
    save: input => invoke('notes.save', input), getOperation: input => invoke('notes.getOperation', input),
    recover: input => invoke('notes.recover', input),
  },
  collections: {
    list:input=>invoke('collections.list',input),create:input=>invoke('collections.create',input),
    rename:input=>invoke('collections.rename',input),remove:input=>invoke('collections.remove',input),
    updateMemberships:input=>invoke('collections.updateMemberships',input),
  },
  runtime: {
    chooseNoteFile: () => ipcRenderer.invoke('inknote:runtime:chooseNoteFile'),
    chooseWorkspaceImage: () => ipcRenderer.invoke('inknote:runtime:chooseWorkspaceImage'),
    showNoteMenu: input => ipcRenderer.invoke('inknote:runtime:showNoteMenu', epoch, input),
    backupLibrary: () => ipcRenderer.invoke('inknote:runtime:backupLibrary'),
    chooseImportFolder: () => ipcRenderer.invoke('inknote:runtime:chooseImportFolder', epoch),
    confirmFolderImport: input => ipcRenderer.invoke('inknote:runtime:confirmFolderImport', epoch, input),
    cancelFolderImport: (id, wait) => ipcRenderer.invoke('inknote:runtime:cancelFolderImport', epoch, id, wait),
    onFolderImportProgress(callback) {
      const listener = (_event: unknown, update: { epoch: string; progress: Parameters<typeof callback>[0] }) => {
        if (update.epoch === epoch) callback(update.progress);
      };
      ipcRenderer.on('inknote:runtime:folderImportProgress', listener);
      return () => ipcRenderer.removeListener('inknote:runtime:folderImportProgress', listener);
    },
    async importLibrary() { const response = await ipcRenderer.invoke('inknote:runtime:importLibrary'); if (response.ok) epoch = response.value.libraryEpoch; return response; },
    async getState() { const state: RuntimeState = await ipcRenderer.invoke('inknote:runtime:getState'); epoch = state.libraryEpoch; return state; },
    async chooseLibrary() { const response = await ipcRenderer.invoke('inknote:runtime:chooseLibrary');
      if (response.ok) epoch = response.value.libraryEpoch; return response; },
    copyText: text => ipcRenderer.invoke('inknote:runtime:copyText', text),
    reserveClose: () => ipcRenderer.invoke('inknote:runtime:reserveClose'),
    releaseClose: () => ipcRenderer.invoke('inknote:runtime:releaseClose'),
    confirmClose: () => ipcRenderer.invoke('inknote:runtime:confirmClose'),
    importClipboard: input => ipcRenderer.invoke('inknote:runtime:importClipboard', input ?? {}),
    importImageFile: input => ipcRenderer.invoke('inknote:runtime:importImageFile', input ?? {}),
    getAssetUrl: assetId => ipcRenderer.invoke('inknote:runtime:getAssetUrl', assetId),
    getGenerationImageUrl: input => ipcRenderer.invoke('inknote:runtime:getGenerationImageUrl', input),
    onCloseRequested(callback) {
      const listener = () => callback();
      ipcRenderer.on('inknote:runtime:closeRequested', listener);
      return () => ipcRenderer.removeListener('inknote:runtime:closeRequested', listener);
    },
    onStateChanged(callback) {
      const listener = (_event: unknown, state: RuntimeState) => { epoch = state.libraryEpoch; callback(state); };
      ipcRenderer.on('inknote:runtime:stateChanged', listener);
      return () => ipcRenderer.removeListener('inknote:runtime:stateChanged', listener);
    },
    onNotesChanged(callback) {
      const listener = (_event: unknown, update: { epoch: string; noteIds: string[] }) => { if (update.epoch === epoch) callback(update.noteIds); };
      ipcRenderer.on('inknote:notes:changed', listener);
      return () => ipcRenderer.removeListener('inknote:notes:changed', listener);
    },
  },
};
contextBridge.exposeInMainWorld('inknote', bridge);
const capture: CaptureBridge = {
  begin: input => ipcRenderer.invoke('inknote:capture:begin', input ?? {}),
  getSession: () => ipcRenderer.invoke('inknote:capture:getSession'),
  confirm: input => ipcRenderer.invoke('inknote:capture:confirm', input),
  cancel: input => ipcRenderer.invoke('inknote:capture:cancel', input),
  finish: input => ipcRenderer.invoke('inknote:capture:finish', input),
  onCompleted(callback) {
    const listener = (_event: unknown, event: CaptureCompleted) => callback(event);
    ipcRenderer.on('inknote:capture:completed', listener);
    return () => ipcRenderer.removeListener('inknote:capture:completed', listener);
  },
};
contextBridge.exposeInMainWorld('inknoteCapture', capture);
