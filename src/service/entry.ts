import type { LibrarySession } from './library';
import { serviceStartupCode } from '../shared/service-startup';
import { commandSchemas } from '../shared/commands';
import type { RectPx } from '../shared/image-geometry';
import type { MaterialSource } from '../shared/annotations';
import { ModelError, type ModelRuntime, type PublicModelConfiguration, type RequestModelConfiguration } from '../shared/model';
import { randomUUID } from 'node:crypto';
import { folderImportConfirm, folderImportId, type FolderImportProgress } from '../shared/folder-import';
import type { ServiceCommand } from '../main/capture-window';

const parent = process.parentPort;
if (!parent) throw new Error('UTILITY_PROCESS_REQUIRED');
const [root, epoch, expectedExisting, dataRoot, importSource, reuseClearedPath] = process.argv.slice(2);
let phase: 'loadingModules' | 'openingLibrary' = 'loadingModules';
async function boot() {
const { openLibrary } = await import('./library');
phase = 'openingLibrary';
if (importSource) {
  if (!dataRoot) throw Error('BACKUP_NOT_AVAILABLE');
  const { importWorkspaceBackup } = await import('./storage/backup');
  await importWorkspaceBackup({ source: importSource, targetRoot: root, dataRoot });
}
const modelRequests = new Map<string, { resolve(value: unknown): void; reject(cause: Error): void; timer: ReturnType<typeof setTimeout> }>();
function modelRequest<T>(action: string, payload: unknown): Promise<T> { const rpcId = randomUUID(); return new Promise((resolve, reject) => {
  const timer = setTimeout(() => { modelRequests.delete(rpcId); reject(new ModelError('MODEL_CONFIGURATION_UNAVAILABLE')); }, 20000);
  modelRequests.set(rpcId, { resolve: value => resolve(value as T), reject, timer }); parent!.postMessage({ type: 'modelRuntimeRequest', epoch, rpcId, action, payload });
}); }
const modelRuntime: ModelRuntime = {
  getConfiguration: () => modelRequest<PublicModelConfiguration>('getConfiguration', {}), getRequestConfig: revision => modelRequest<RequestModelConfiguration>('getRequestConfig', { revision }),
  recordTestResult: (revision, kind, result) => modelRequest<void>('recordTestResult', { revision, kind, result }),
};
const library = await openLibrary({ selectedRoot: root, dataRoot, expectedExisting: expectedExisting === '1', reuseClearedPath: reuseClearedPath === '1', modelRuntime });
let changeSequence = 0;
library.onNotesChanged(noteIds => parent.postMessage({ type: 'notesChanged', epoch, sequence: ++changeSequence, noteIds }));
await library.startWatchingNotes();
if (!await library.workspaceIsPresent()) throw Error('WORKSPACE_DISCONNECTED');
let workspaceUnavailable = false, missingSince: number | undefined, workspaceCheck: Promise<boolean> | undefined;
function checkWorkspace(): Promise<boolean> {
  if (workspaceUnavailable) return Promise.resolve(false);
  workspaceCheck ??= library.workspaceIsPresent().then(present => {
    if (present) missingSince = undefined;
    else {
      missingSince ??= performance.now();
      if (performance.now() - missingSince >= 750) {
        workspaceUnavailable = true;
        clearInterval(workspaceMonitor);
        parent!.postMessage({ type: 'workspaceUnavailable', epoch, error: { code: 'WORKSPACE_DISCONNECTED' } });
      }
    }
    return present;
  }).finally(() => { workspaceCheck = undefined; });
  return workspaceCheck;
}
// The directory watcher can miss loss of its own root or the workspace marker.
const workspaceMonitor = setInterval(() => { void checkWorkspace(); }, 1000);
workspaceMonitor.unref();
const sessions = new Map<string, LibrarySession>();
const tasks = new Set<Promise<void>>();
parent.on('message', event => {
  if (event.data?.type === 'modelRuntimeReply' && event.data.epoch === epoch) {
    const pending = modelRequests.get(event.data.rpcId); if (pending) { clearTimeout(pending.timer); modelRequests.delete(event.data.rpcId); if (event.data.result?.ok) pending.resolve(event.data.result.value); else pending.reject(new ModelError(event.data.result?.error?.code ?? 'MODEL_CONFIGURATION_UNAVAILABLE')); } return;
  }
  const task = (async () => {
    const message = event.data as { requestId: string; epoch: string; owner: string;
      command: ServiceCommand | 'ownerDisconnected'; payload: unknown };
    if (message.command === 'ownerDisconnected') { library.disconnect(message.owner); sessions.delete(message.owner); return; }
    if (message.epoch === epoch && !await checkWorkspace()) {
      const code = 'WORKSPACE_DISCONNECTED';
      parent.postMessage({ requestId: message.requestId, epoch, result: { ok: false, error: { code, messageKey: code, actions: [] } } });
      return;
    }
    if (message.command === 'discardCaptured') {
      const parsed = commandSchemas['materials.get'].safeParse(message.payload);
      const result = message.epoch === epoch && parsed.success ? await library.discardCaptured(parsed.data) : { ok: false, error: { code: 'INVALID_COMMAND', messageKey: 'INVALID_COMMAND', actions: [] } };
      parent.postMessage({ requestId: message.requestId, epoch, result }); return;
    }
    if (message.command === 'backupWorkspace') {
      if (message.epoch !== epoch || typeof (message.payload as {destination?: unknown})?.destination !== 'string') return;
      parent.postMessage({ requestId: message.requestId, epoch, result: await library.backup(message.payload as {destination: string}) }); return;
    }
    if (message.command === 'prepareFolderImport' || message.command === 'confirmFolderImport' || message.command === 'cancelFolderImport') {
      if (message.epoch !== epoch) return;
      let lastPhase: string | undefined, lastProgress = 0;
      const progress = (value: FolderImportProgress) => {
        if (value.phase !== lastPhase || Date.now() - lastProgress > 150 || value.total === value.done) {
          lastPhase = value.phase; lastProgress = Date.now();
          parent.postMessage({ type: 'folderImportProgress', epoch, requestId: message.requestId, progress: value });
        }
      };
      const invalid = { ok: false, error: { code: 'INVALID_COMMAND', messageKey: 'INVALID_COMMAND', actions: [] } };
      let result: unknown = invalid;
      if (message.command === 'prepareFolderImport' && typeof message.payload === 'string') result = await library.folderImport.prepare(message.owner, message.payload, progress);
      if (message.command === 'confirmFolderImport') {
        const input = folderImportConfirm.safeParse(message.payload);
        if (input.success) result = await library.folderImport.confirm(message.owner, input.data, progress);
      }
      if (message.command === 'cancelFolderImport') {
        const input = folderImportId.optional().safeParse(message.payload ?? undefined);
        if (input.success) result = await library.folderImport.cancel(message.owner, input.data);
      }
      parent.postMessage({ requestId: message.requestId, epoch, result }); return;
    }
    if (message.command === 'locateNoteFile') {
      const parsed = commandSchemas['notes.read'].safeParse(message.payload);
      const result = message.epoch === epoch && parsed.success ? await library.locateNoteFile(parsed.data) :
        { ok: false, error: { code: 'INVALID_COMMAND', messageKey: 'INVALID_COMMAND', actions: [] } };
      parent.postMessage({ requestId: message.requestId, epoch, result });
      return;
    }
    if (message.epoch === epoch && message.command === 'readPreviewImage') { parent.postMessage({ requestId: message.requestId, epoch, result: await library.readPreviewImage(message.owner, message.payload as { previewId: string; imageId: string }) }); return; }
    if (message.command === 'readPreviewImage') return;
    if (message.epoch === epoch && ['importCaptured', 'readAsset', 'inspectAsset', 'completeImageOutput'].includes(message.command)) {
      const capture = message.payload as { importId: string; bytes: Uint8Array; selection?: RectPx; source?: MaterialSource; materialCollectionId?: string; importKind?: 'screenshot' | 'clipboard'; pendingCapture?: boolean };
      const response = message.command === 'importCaptured' ? await library.importCaptured({
        ...capture, bytes: Buffer.from(capture.bytes),
      }) : message.command === 'completeImageOutput' ? await library.connect(message.owner).images.completeOutput(
        message.payload as { ticketId: string; bytes: Uint8Array }
      ) : message.command === 'readAsset' ? await library.readAsset(message.payload as { assetId: string }) :
        await library.inspectAsset(message.payload as { assetId: string });
      parent.postMessage({ requestId: message.requestId, epoch, result: response });
      return;
    }
    if (message.command === 'importCaptured' || message.command === 'readAsset' || message.command === 'inspectAsset' || message.command === 'completeImageOutput') return;
    const schema = commandSchemas[message.command];
    const parsed = schema?.safeParse(message.payload);
    if (message.epoch !== epoch || !parsed?.success) {
      parent.postMessage({ requestId: message.requestId, epoch, result: { ok: false, error: {
        code: 'INVALID_COMMAND', messageKey: 'INVALID_COMMAND', actions: [],
      } } });
      return;
    }
    let api = sessions.get(message.owner);
    if (!api) { api = library.connect(message.owner); sessions.set(message.owner, api); }
    // All commands have been parsed against the fixed business-command table above.
    const [module, action] = message.command.split('.') as [keyof LibrarySession, string];
    const method = (api[module] as unknown as Record<string, (payload: unknown) => Promise<unknown>>)[action];
    const response = await method(parsed.data);
    parent.postMessage({ requestId: message.requestId, epoch, result: response });
  })().catch(() => {
    parent.postMessage({ requestId: event.data?.requestId, epoch, result: { ok: false, error: {
      code: 'SERVICE_FAILURE', messageKey: 'SERVICE_FAILURE', actions: [],
    } } });
  });
  tasks.add(task);
  void task.finally(() => tasks.delete(task));
});
parent.postMessage({ type: 'ready', epoch });
}
void boot().catch(cause => {
  parent.postMessage({ type: 'startupFailed', epoch, error: {
    code: serviceStartupCode(cause, phase === 'loadingModules' ? 'SERVICE_MODULE_LOAD_FAILED' : 'LIBRARY_OPEN_FAILED'),
  } });
  // Give the parent-port notification a turn to flush before exiting.
  setTimeout(() => process.exit(1), 25);
});
