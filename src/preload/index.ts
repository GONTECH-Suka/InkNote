import { contextBridge, ipcRenderer } from 'electron';
import type { InkNoteBridge, RuntimeState } from '../shared/bridge';
import type { Command } from '../shared/commands';
import type { CaptureBridge, CaptureCompleted } from '../shared/capture';

let epoch: string | null = null;
async function invoke(command: Command, payload: unknown) {
  if (!epoch) {
    const state: RuntimeState = await ipcRenderer.invoke('inknote:runtime:getState');
    epoch = state.libraryEpoch;
  }
  return ipcRenderer.invoke('inknote:command', { epoch, command, payload });
}
const bridge: InkNoteBridge = {
  preferences: { get: () => ipcRenderer.invoke('inknote:preferences:get'), setSaveMode: input => ipcRenderer.invoke('inknote:preferences:setSaveMode', input) },
  images: {
    prepareOutput: input => invoke('images.prepareOutput', input),
    completeOutput: input => ipcRenderer.invoke('inknote:images:completeOutput', { epoch, ...input }),
  },
  materials: {
    remove: input => invoke('materials.remove', input),
    prepareDraft: input => invoke('materials.prepareDraft', input), get: input => invoke('materials.get', input),
    setStatus: input => invoke('materials.setStatus', input), updateAnnotations: input => invoke('materials.updateAnnotations', input),
  },
  basket: { list: input => invoke('basket.list', input), update: input => invoke('basket.update', input) },
  drafts: {
    open: input => invoke('drafts.open', input), get: input => invoke('drafts.get', input),
    list: input => invoke('drafts.list', input), resume: input => invoke('drafts.resume', input),
    acquireEditor: input => invoke('drafts.acquireEditor', input), save: input => invoke('drafts.save', input),
    close: input => invoke('drafts.close', input),
  },
  notes: {
    remove: input => invoke('notes.remove', input),
    read: input => invoke('notes.read', input), search: input => invoke('notes.search', input),
    save: input => invoke('notes.save', input), getOperation: input => invoke('notes.getOperation', input),
    recover: input => invoke('notes.recover', input),
  },
  runtime: {
    async getState() { const state: RuntimeState = await ipcRenderer.invoke('inknote:runtime:getState'); epoch = state.libraryEpoch; return state; },
    async chooseLibrary() { const response = await ipcRenderer.invoke('inknote:runtime:chooseLibrary');
      if (response.ok) epoch = response.value.libraryEpoch; return response; },
    copyText: text => ipcRenderer.invoke('inknote:runtime:copyText', text),
    confirmClose: () => ipcRenderer.invoke('inknote:runtime:confirmClose'),
    importClipboard: () => ipcRenderer.invoke('inknote:runtime:importClipboard'),
    getAssetUrl: assetId => ipcRenderer.invoke('inknote:runtime:getAssetUrl', assetId),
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
  },
};
contextBridge.exposeInMainWorld('inknote', bridge);
const capture: CaptureBridge = {
  begin: () => ipcRenderer.invoke('inknote:capture:begin'),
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
