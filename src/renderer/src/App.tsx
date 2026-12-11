import { t } from '../../shared/i18n';
import { errorMessage, resultValue, userMessage, UserFacingError } from './user-feedback';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Editor, createEditorSession, type EditorHandle } from './Editor';
import { CompositionPreview, ImagePlacementMenu, type Placement } from './CompositionPreview';
import { CompositionSplit } from './CompositionSplit';
import type { CandidateInsertion } from './CandidatePanel';
import { insertMarkdown, replaceTitle, imageOccurrences } from '../../shared/composition';
import './composition.css';
import { MarkdownContent } from './MarkdownContent';
import { ConfirmDialog } from './ConfirmDialog';
import { ErrorPopup } from './ErrorPopup';
import { RenderErrorBoundary } from './RenderErrorBoundary';
import { WorkspaceMissingDialog } from './WorkspaceMissingDialog';
import { FolderImportDialog } from './FolderImportDialog';
import { SettingsDialog } from './SettingsDialog';
import { GenerationDialog, type GenerationDialogHandle } from './GenerationDialog';
import { Sidebar } from './Sidebar';
import { useNoteCatalog } from './useNoteCatalog';
import { useDesktopStatus } from './useDesktopStatus';
import { useLanguage } from './useLanguage';
import { useSyncedNoteScroll } from './useSyncedNoteScroll';
import { emptyMaterialView, materialCaptureContext } from './material-browser';
import { MaterialBasket, type BasketHandle, type PreparedMaterialNote } from './MaterialBasket';
import { InlineNotice, type NoticeTone } from './InlineNotice';
import type { MaterialNoteTarget } from './MaterialNotePicker';
import { MaterialOrganizationDialog } from './MaterialOrganizationDialog';
import { SafeImage } from './SafeImage';
import { Icon, IconButton } from './Icon';
import { ActionMenu } from './ActionMenu';
import { markdownImages, referencesNoteImage, relativeAssetUrl, rewriteMarkdownImages, workspaceAssetPath, workspaceNoteImagePath } from '../../shared/markdown';
import { useWorkspaceImages, workspaceImageKey } from './workspace-images';
import type { DraftSnapshot, PageCursor, Result } from '../../shared/contracts';
import type { RuntimeState } from '../../shared/bridge';
import type { FolderImportPreview } from '../../shared/folder-import';
import type { SaveMode } from '../../shared/preferences';
import type { CaptureCompleted } from '../../shared/capture';
import type { ResolveExternalInput } from '../../shared/external-notes';
import { useOpenFiles, changed, nameOf, mergeDraftResponse, type FileBuffer } from './useOpenFiles';
import { useExternalNotes } from './useExternalNotes';
import { ExternalChangeDialog } from './ExternalChangeDialog';
import { TerminalDock } from './TerminalDock';
import type { MaterialAdoption, MaterialSelection } from '../../shared/material-organization';

const api = window.inknote;
function value<T>(result: Result<T>): T { return resultValue(result); }
type DeletionRequest = { targets: Parameters<typeof api.notes.remove>[0][]; onFinished?(removed: string[]): void };
type Replacement = { input: CandidateInsertion; draftId: string; snapshot: string; attachments: string[]; sourceChanged?: boolean };

export function App() {
  const [workspaceKey, setWorkspaceKey] = useState(0);
  return <Workbench key={workspaceKey} onWorkspaceChanged={() => setWorkspaceKey(key => key + 1)} />;
}
function WorkspaceTitleBar({ children }: { children?: ReactNode }) {
  return <header className="workspace-header"><div className="workspace-titlebar">
    <span className="app-brand" role="img" aria-label="InkNote">I</span>
    {children}
  </div></header>;
}
function Workbench({ onWorkspaceChanged }: { onWorkspaceChanged(): void }) {
  useLanguage();
  const desktop = useDesktopStatus();
  const [runtime, setRuntime] = useState<RuntimeState | null>(null);
  const workspaceOffline = runtime?.state === 'unavailable' && runtime.errorCode === 'WORKSPACE_DISCONNECTED';
  const [dismissedStartupError, setDismissedStartupError] = useState<RuntimeState | null>(null);
  const catalog=useNoteCatalog(runtime?.state==='ready');
  const {notes,query,setQuery,refresh,cursor:notesCursor,loadingMore,loadMore:loadMoreNotes}=catalog;
  const openFiles = useOpenFiles();
  const { files, activeId, get, put, replace, activate } = openFiles;
  const [mode, setMode] = useState<SaveMode>('manual'), modeRef = useRef<SaveMode>('manual');
  const [workbenchBusy, setBusy] = useState(false), [basketBusy, setBasketBusy] = useState(false);
  const busy = workbenchBusy || basketBusy && runtime?.state === 'ready';
  const [saving, setSaving] = useState<Set<string>>(new Set()), [error, setError] = useState('');
  const [settings, setSettings] = useState(false), [stale, setStale] = useState(false);
  const disconnected = stale || runtime?.state !== 'ready';
  const [settingsSection, setSettingsSection] = useState<'general' | 'model'>('general');
  const [closeRequest, setCloseRequest] = useState<{ ids: string[]; quit: boolean } | null>(null);
  const [deletion, setDeletion] = useState<DeletionRequest | null>(null);
  const [workspaceDialog, setWorkspaceDialog] = useState(false);
  const [folderImport, setFolderImport] = useState<FolderImportPreview | null>(null);
  const [choosingImportFolder, setChoosingImportFolder] = useState(false), choosingImportRef = useRef(false);
  const [scanningImport, setScanningImport] = useState(false);
  const folderImportOpen = Boolean(folderImport);
  const [terminalActive, setTerminalActive] = useState(false);
  const [materialView, setMaterialView] = useState(emptyMaterialView);
  const [showBasket, setShowBasket] = useState(false), basket = useRef<BasketHandle>(null);
  const [basketSidebar, setBasketSidebar] = useState<HTMLDivElement | null>(null);
  const [basketSelectionTarget, setBasketSelectionTarget] = useState<HTMLDivElement | null>(null);
  const [noteSelectionTarget, setNoteSelectionTarget] = useState<HTMLDivElement | null>(null);
  const [materialFocus, setMaterialFocus] = useState<string | undefined>(), [captureEvent, setCaptureEvent] = useState<CaptureCompleted | null>(null);
  const [materialInsertion, setMaterialInsertion] = useState<{ draftId: string; markdown: string; alreadyStaged?: true } | null>(null);
  const [materialOrganization, setMaterialOrganization] = useState<{ draft: DraftSnapshot; leaseId: string } | null>(null);
  const [organizationOpen, setOrganizationOpen] = useState(false);
  const pendingMaterialAdoption = useRef<MaterialAdoption | null>(null);
  const organizationRef = useRef(materialOrganization); organizationRef.current = materialOrganization;
  const [notice, setNotice] = useState<{ id: string; message: string; tone: NoticeTone; persistent: boolean }>();
  function showNotice(message: string, tone: NoticeTone = 'success', persistent = false) {
    setNotice({ id: crypto.randomUUID(), message, tone, persistent });
  }
  const [arranging, setArranging] = useState(false), [sourceView, setSourceView] = useState(false);
  const [placement, setPlacement] = useState<Placement | null>(null), [placementOffset, setPlacementOffset] = useState<number | null>(null);
  const [placementSwitch, setPlacementSwitch] = useState<{ proceed(): void } | null>(null);
  const [replacement, setReplacement] = useState<Replacement | null>(null);
  const [verifyingReplacement, setVerifyingReplacement] = useState(false);
  const placementRef = useRef(placement); placementRef.current = placement;
  const [adoptionVersion, setAdoptionVersion] = useState(0), documentEditor = useRef<EditorHandle>(null);
  const documentGrid = useRef<HTMLDivElement>(null);
  const [lastAdoption, setLastAdoption] = useState<{ jobId: string; blockIds: string[]; clearSelection: boolean } | null>(null);
  const [compositionBusy, setCompositionBusy] = useState(false), compositionTasks = useRef(new Map<string, Promise<void>>());
  const [aiFile, setAiFile] = useState<{ id: string; seq: number; markdown: string } | null>(null), aiFileRef = useRef<string | null>(null);
  const [inputSelecting, setInputSelecting] = useState(false), inputSelectingRef = useRef(false);
  inputSelectingRef.current = inputSelecting;
  const generationDialog = useRef<GenerationDialogHandle>(null), [sourceTarget, setSourceTarget] = useState<HTMLDivElement | null>(null);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>()), saves = useRef(new Map<string, Promise<boolean>>());
  const initialized = useRef<string | null>(null);
  const [externalDialog, setExternalDialog] = useState<string | null>(null);
  const mergeEdit = useRef<{ draftId: string; markdown: string } | null>(null);
  const [offlineMerge, setOfflineMerge] = useState<typeof mergeEdit.current>(null);
  const [recoveryCopy, setRecoveryCopy] = useState<{ draftId: string; bodyMarkdown: string; attachmentAssetIds: string[] } | null>(null);
  const pendingExternalCopies = useRef(new Map<string, ResolveExternalInput>());
  const choosingWorkspaceImage = useRef(false);
  const externalNotes = useExternalNotes({ api, epoch: runtime?.libraryEpoch, ready: runtime?.state === 'ready', files: openFiles.all, get: id => get(id), put,
    busy: id => busy || saving.has(id) || compositionBusy || pendingMaterialAdoption.current?.targetDraftId === id,
    blocked: () => inputSelecting || Boolean(placement) || Boolean(closeRequest) || settings || Boolean(externalDialog) || folderImportOpen,
    refresh, stage, cancelTimer });
  async function run(action: () => Promise<void>) { setBusy(true); setError(''); try { await action(); } catch (cause) { setError(errorMessage(cause)); } finally { setBusy(false); } }
  async function saveExternalCopy(input: Omit<ResolveExternalInput, 'action' | 'resolutionId'>) {
    const pending = pendingExternalCopies.current;
    const previous = pending.get(input.draftId);
    const sameContent = previous && previous.bodyMarkdown === input.bodyMarkdown &&
      JSON.stringify(previous.attachmentAssetIds) === JSON.stringify(input.attachmentAssetIds);
    const request = sameContent ? previous : { ...input, action: 'copy' as const, resolutionId: crypto.randomUUID() };
    pending.set(input.draftId, request);
    const response = await api.notes.resolveExternalChange(request);
    if (!response.ok && !['COMMAND_RESULT_UNKNOWN', 'SERVICE_UNAVAILABLE', 'WORKSPACE_BUSY', 'SAVE_RETRY_FAILED'].includes(response.error.code)) {
      if (pending.get(input.draftId) === request) pending.delete(input.draftId);
    }
    await attach(value(response).draft);
    if (pending.get(input.draftId) === request) pending.delete(input.draftId);
  }
  function cancelTimer(id: string) { const timer = timers.current.get(id); if (timer) clearTimeout(timer); timers.current.delete(id); }
  function schedule(id: string) {
    cancelTimer(id); const file = get(id);
    if (modeRef.current !== 'auto' || !file || file.external || !changed(file) || file.record.activeOperationId || stale || (inputSelectingRef.current && aiFileRef.current === id)) return;
    timers.current.set(id, setTimeout(() => { timers.current.delete(id); void saveFile(id); }, 1000));
  }
  function edit(file: FileBuffer) { put({ ...file, revision: file.revision + 1, error: undefined }); schedule(file.record.id); }
  async function attach(record: DraftSnapshot, select = true) {
    const existing = get(record.id); if (existing) { if (select) activate(record.id); return; }
    const editor = value(await api.drafts.acquireEditor({ draftId: record.id }));
    const dirty = editor.draft.savedSeq !== editor.draft.editSeq;
    const operation = editor.draft.activeOperationId ? value(await api.notes.getOperation({ operationId: editor.draft.activeOperationId })) : undefined;
    put({ record: editor.draft, leaseId: editor.leaseId, text: editor.draft.bodyMarkdown, revision: dirty ? 1 : 0, savedRevision: 0, operation, editorSession: createEditorSession() });
    if (select || !openFiles.active()) activate(record.id);
  }
  async function openNote(noteId: string) {
    await basket.current?.flush();
    const opened = openFiles.all().find(file => file.record.targetNoteId === noteId);
    if (opened) activate(opened.record.id);
    else await attach(value(await api.drafts.open({ intent: 'edit', noteId })));
    setShowBasket(false);
  }
  async function newNote(seedId?: string) {
    await basket.current?.flush();
    await attach(value(await api.drafts.open({ intent: 'create', ...(catalog.scope!=='all'&&catalog.scope!=='uncollected'?{collectionId:catalog.scope}:{}), ...(seedId ? { seedId } : {}) })));
    setShowBasket(false); const id = openFiles.active(); if (id) schedule(id);
  }
  async function materialTarget(target: MaterialNoteTarget) {
    let file = 'draftId' in target ? get(target.draftId) : openFiles.all().find(item => item.record.targetNoteId === target.noteId);
    if (!file && 'noteId' in target) {
      const record = value(await api.drafts.open({ intent: 'edit', noteId: target.noteId })); await attach(record, false); file = get(record.id);
    }
    if (!file) throw new UserFacingError(t('这篇笔记已关闭，请重新选择'));
    const id = file.record.id;
    cancelTimer(id); await compositionTasks.current.get(id); await saves.current.get(id);
    const fresh = get(id);
    if (!fresh) throw new UserFacingError(t('这篇笔记已关闭，请重新选择'));
    if (fresh.record.activeOperationId) throw new UserFacingError(t('请先处理这篇笔记未完成的保存'));
    return fresh;
  }
  async function useMaterials(seed: PreparedMaterialNote, target?: MaterialNoteTarget) {
    setBusy(true); setError('');
    try {
      if (!target) { await newNote(seed.seedId); return; }
      const file = await materialTarget(target), id = file.record.id;
      const markdown = rewriteMarkdownImages(seed.insertionMarkdown, url => {
        const ref = workspaceAssetPath('notes/new.md', url);
        return ref ? relativeAssetUrl(file.record.noteRef ?? 'notes/new.md', ref) : url;
      });
      activate(id); setShowBasket(false); setMaterialInsertion({ draftId: id, markdown });
    } finally { setBusy(false); }
  }
  async function openMaterialOrganization(seed: PreparedMaterialNote) {
    const active = value(await api.drafts.getMaterialOrganization({}));
    if (active?.draft) { await resumeMaterialOrganization(active.draft); return; }
    const result = await api.drafts.open({ intent: 'create', seedId: seed.seedId, organizeMaterials: true });
    if (!result.ok && ['MATERIAL_ORGANIZATION_ACTIVE', 'COMMAND_RESULT_UNKNOWN'].includes(result.error.code)) {
      const recovered = value(await api.drafts.getMaterialOrganization({}))?.draft;
      if (recovered) { await resumeMaterialOrganization(recovered); return; }
    }
    await resumeMaterialOrganization(value(result));
  }
  async function resumeMaterialOrganization(draft: DraftSnapshot) {
    await basket.current?.flush();
    if (organizationRef.current?.draft.id === draft.id) { closeAI(); setOrganizationOpen(true); return; }
    const resumed = value(await api.drafts.resume({ draftId: draft.id }));
    const session = value(await api.drafts.acquireEditor({ draftId: resumed.id }));
    closeAI();
    setMaterialOrganization(session); setOrganizationOpen(true);
  }
  async function pauseMaterialOrganization(selection?: MaterialSelection) {
    if (pendingMaterialAdoption.current) { await reconcileMaterialAdoption(); return; }
    const source = organizationRef.current;
    if (source && selection) value(await api.drafts.rememberMaterialSelection({ draftId: source.draft.id, selection }));
    setOrganizationOpen(false);
  }
  async function discardMaterialOrganization() {
    if (pendingMaterialAdoption.current) { await reconcileMaterialAdoption(); return; }
    const source = organizationRef.current;
    if (!source) return;
    value(await api.drafts.close({ draftId: source.draft.id, leaseId: source.leaseId, action: 'discard' }));
    setMaterialOrganization(null); setOrganizationOpen(false);
  }
  async function finishMaterialAdoption(output: DraftSnapshot, input: MaterialAdoption) {
    const file = get(output.id);
    if (file && input.targetDraftId) {
      put({ ...file, record: output });
      setMaterialInsertion({ draftId: output.id, markdown: output.bodyMarkdown, alreadyStaged: true });
    } else {
      await attach(output);
      schedule(output.id);
    }
    pendingMaterialAdoption.current = null;
    activate(output.id); setShowBasket(false); setMaterialOrganization(null); setOrganizationOpen(false);
  }
  async function reconcileMaterialAdoption() {
    const pending = pendingMaterialAdoption.current;
    if (!pending) return;
    const status = value(await api.drafts.getMaterialOrganization({ draftId: pending.draftId }));
    if (status?.adopted) { await finishMaterialAdoption(status.adopted, pending); return; }
    throw new UserFacingError(t('暂未确认采用结果，请再次点击原写入操作重试'));
  }
  async function adoptMaterialOrganization(markdown: string, target?: MaterialNoteTarget) {
    const source = organizationRef.current;
    if (!source) return;
    setBusy(true);
    let existing: FileBuffer | undefined;
    try {
      let input = pendingMaterialAdoption.current;
      if (input) {
        const targetId = target && ('draftId' in target ? target.draftId : openFiles.all().find(file => file.record.targetNoteId === target.noteId)?.record.id);
        if (input.targetDraftId !== targetId || input.markdown !== markdown) { await reconcileMaterialAdoption(); return; }
      } else {
        input = { draftId: source.draft.id, markdown };
        if (target) {
          existing = await materialTarget(target);
          if (existing.external) throw new UserFacingError(t('请先处理外部修改，再继续整理'));
          const record = await stage(existing);
          input = { ...input, targetDraftId: record.id, expectedTargetEditSeq: record.editSeq };
        } else if (catalog.scope !== 'all' && catalog.scope !== 'uncollected') input.collectionId = catalog.scope;
      }
      pendingMaterialAdoption.current = input;
      const result = await api.drafts.adoptMaterialOrganization(input);
      if (result.ok) { await finishMaterialAdoption(result.value, input); return; }
      if (['COMMAND_RESULT_UNKNOWN', 'SERVICE_UNAVAILABLE', 'LIBRARY_EPOCH_CHANGED'].includes(result.error.code)) {
        await reconcileMaterialAdoption(); return;
      }
      const receipt = value(await api.drafts.getMaterialOrganization({ draftId: input.draftId }));
      if (receipt?.adopted) { await finishMaterialAdoption(receipt.adopted, input); return; }
      pendingMaterialAdoption.current = null;
      value(result);
    } finally {
      if (existing && !pendingMaterialAdoption.current) schedule(existing.record.id);
      setBusy(false);
    }
  }
  async function stage(file: FileBuffer) {
    const record = file.record, stored = value(await api.drafts.get({ draftId: record.id }));
    if (pendingMaterialAdoption.current?.targetDraftId === record.id) throw new UserFacingError(t('正在核对素材整理的采用结果，请稍后再保存'));
    if (stored.bodyMarkdown === file.text && JSON.stringify(stored.attachmentAssetIds) === JSON.stringify(record.attachmentAssetIds) &&
        JSON.stringify(stored.decisions) === JSON.stringify(record.decisions)) return stored;
    const saved = value(await api.drafts.save({ draftId: record.id, leaseId: file.leaseId, editSeq: stored.editSeq + 1,
      content: { bodyMarkdown: file.text, attachmentAssetIds: record.attachmentAssetIds, decisions: record.decisions } }));
    const latest = get(record.id);
    if (latest) put({ ...latest, record: mergeDraftResponse(latest, saved, file.revision) });
    return saved;
  }
  async function stageOpenMaterialReferences() {
    for (const { record: { id } } of openFiles.all()) {
      await compositionTasks.current.get(id);
      await saves.current.get(id);
      const file = get(id);
      if (file && changed(file)) await stage(file);
    }
  }
  async function saveFile(id: string, interactive = false): Promise<boolean> {
    await compositionTasks.current.get(id)?.catch(() => {});
    const running = saves.current.get(id);
    if (running) { const saved = await running; const latest = get(id); return saved && latest && changed(latest) ? saveFile(id) : saved; }
    const initial = get(id); if (!initial || stale || runtime?.state !== 'ready') return false;
    if (initial.external && !initial.operation) {
      if (interactive) { activate(id); cancelPlacement(); setCloseRequest(null); setExternalDialog(id); }
      return false;
    }
    if (!changed(initial) && initial.record.targetNoteId && !initial.operation) return true;
    cancelTimer(id); setSaving(old => new Set(old).add(id));
    const task = (async () => {
      try {
        const staged = await stage(initial);
        const operation = value(await api.notes.save({ draftId: id, expectedEditSeq: staged.editSeq }));
        const record = value(await api.drafts.get({ draftId: id })); const latest = get(id); if (!latest) return false;
        if (operation.state !== 'saved') {
          if (operation.errorCode === 'EXTERNAL_CHANGE' && record.targetNoteId && !record.activeOperationId) {
            put({ ...latest, record: mergeDraftResponse(latest, record, initial.revision), operation: undefined, error: undefined });
            return false;
          }
          put({ ...latest, record: mergeDraftResponse(latest, record, initial.revision), operation, submittedRevision: initial.revision, error: t('保存未完成，内容仍保留') }); return false;
        }
        const same = latest.revision === initial.revision;
        put({ ...latest, record: mergeDraftResponse(latest, record, initial.revision),
          text: same ? record.bodyMarkdown : latest.text, savedRevision: initial.revision, operation: undefined, error: undefined });
        await refresh(); return true;
      } catch (cause) { const latest = get(id); if (latest) put({ ...latest, error: errorMessage(cause) }); setError(errorMessage(cause)); return false; }
      finally {
        saves.current.delete(id); setSaving(old => { const next = new Set(old); next.delete(id); return next; });
        const latest = get(id); if (latest && latest.revision > initial.revision && changed(latest)) schedule(id);
      }
    })();
    saves.current.set(id, task); return task;
  }
  async function closeFiles(ids: string[], { quit = false, discardChanges = false } = {}) {
    const closed = new Set<string>();
    const closeThroughService = !workspaceOffline && !(quit && disconnected);
    function checkDraft(file: FileBuffer) {
      if (pendingMaterialAdoption.current?.targetDraftId === file.record.id) throw new UserFacingError(t('请先核对素材整理的采用结果'));
      if (file.record.activeOperationId) throw new UserFacingError(t('保存结果尚未确认，请先处理保存结果，再关闭文件'));
    }
    try {
      if (discardChanges) await Promise.all(ids.map(async id => {
        cancelTimer(id);
        await saves.current.get(id);
        cancelTimer(id);
      }));
      if (quit && closeThroughService) await basket.current?.flush(discardChanges);
      if (discardChanges && closeThroughService) {
        for (const id of ids) { const file = get(id); if (file) checkDraft(file); }
      }
      for (const id of ids) {
        await saves.current.get(id); const file = get(id); if (!file) continue; cancelTimer(id);
        if (closeThroughService) {
          checkDraft(file);
          const discard = !file.record.targetNoteId || discardChanges && changed(file);
          value(await api.drafts.close({ draftId: id, leaseId: file.leaseId, action: discard ? 'discard' : 'retain' }));
        }
        closed.add(id);
        if (!quit) {
          setOfflineMerge(merge => merge?.draftId === id ? null : merge);
          replace(openFiles.all().filter(old => old.record.id !== id));
        }
      }
      if (quit) { if (await api.runtime.confirmClose() === false) throw new UserFacingError(t('截图尚未结束，请先完成或取消截图，再退出')); return; }
    } catch (cause) {
      if (quit && closed.size) {
        replace(openFiles.all().filter(file => !closed.has(file.record.id)));
        if (closed.has(openFiles.active() ?? '')) activate(openFiles.all().at(-1)?.record.id ?? null);
      }
      throw cause;
    }
    if (!openFiles.all().some(file => file.record.id === openFiles.active())) activate(openFiles.all().at(-1)?.record.id ?? null);
    setCloseRequest(null);
  }
  async function requestClose(ids: string[], quit = false) {
    await Promise.all(ids.map(id => saves.current.get(id)));
    if (quit) await basket.current?.waitForSvgSave();
    if (quit && basket.current?.hasUnsavedSvgChanges()) {
      setError(''); setCloseRequest({ ids, quit }); return;
    }
    const dirty = ids.filter(id => { const file = get(id); return file && (changed(file) || workspaceOffline && offlineMerge?.draftId === id); });
    if (dirty.length && modeRef.current === 'auto' && !disconnected) { for (const id of dirty) if (!await saveFile(id)) { setCloseRequest({ ids, quit }); return; } }
    else if (dirty.length) { setError(''); setCloseRequest({ ids, quit }); return; }
    await closeFiles(ids, { quit });
  }
  async function saveAndClose() {
    if (!closeRequest) return;
    if (!workspaceOffline) for (const id of closeRequest.ids) { const file = get(id); if (file && changed(file) && !await saveFile(id, true)) return; }
    if (closeRequest.quit) await basket.current?.saveSvg();
    await closeFiles(closeRequest.ids, { quit: closeRequest.quit });
  }
  async function discardAndQuit() {
    if (!closeRequest?.quit) return;
    if (!api.runtime.reserveClose || !api.runtime.releaseClose) throw new Error('QUIT_RESERVATION_UNAVAILABLE');
    if (!await api.runtime.reserveClose()) throw new UserFacingError(t('截图尚未结束，请先完成或取消截图，再退出'));
    try { await closeFiles(closeRequest.ids, { quit: true, discardChanges: true }); }
    finally { await api.runtime.releaseClose().catch(() => {}); }
  }
  function dismissCloseRequest() { setCloseRequest(null); setError(''); }
  async function recover(action: 'retry' | 'defer' | 'abortUnwritten' | 'saveAsNew') {
    const file = openFiles.active() ? get(openFiles.active()) : undefined; if (!file?.operation) return;
    await run(async () => {
      if (!file.record.activeOperationId) await stage(file);
      const result = value(await api.notes.recover({ operationId: file.operation!.operationId, expectedAttempt: file.operation!.attemptNo, action }));
      const record = value(await api.drafts.get({ draftId: file.record.id }));
      const operation = value(await api.notes.getOperation({ operationId: file.operation!.operationId }));
      const latest = get(file.record.id)!;
      const submitted = file.submittedRevision ?? file.revision;
      const newer = latest.revision !== submitted;
      put({ ...latest, record: mergeDraftResponse(latest, record, submitted),
        operation: operation.state === 'saved' || operation.errorCode === 'EXTERNAL_CHANGE' && record.targetNoteId && !record.activeOperationId ? undefined : operation,
        text: result.state === 'applied' && !newer ? record.bodyMarkdown : latest.text,
        savedRevision: result.state === 'applied' ? submitted : latest.savedRevision, error: undefined });
      if (result.state === 'applied' && newer) schedule(file.record.id);
      if (result.draftId) await attach(value(await api.drafts.resume({ draftId: result.draftId })));
      await refresh();
    });
  }
  async function switchWorkspace() {
    if (basket.current?.hasUnsavedSvgChanges()) await basket.current.flush();
    if (!workspaceOffline) {
      await basket.current?.flush();
      await Promise.all([...compositionTasks.current.values()]);
      for (const file of [...openFiles.all()]) {
        await saves.current.get(file.record.id);
        if (get(file.record.id)?.record.activeOperationId) throw new UserFacingError(t('请先处理未完成的保存，再更换工作区'));
        if (get(file.record.id)?.external) { await stage(get(file.record.id)!); cancelTimer(file.record.id); continue; }
        if (changed(get(file.record.id)!) && !await saveFile(file.record.id)) return;
      }
    }
    const result = await api.runtime.chooseLibrary();
    if (!result.ok && result.error.code === 'CANCELLED') { setWorkspaceDialog(false); return; }
    const next = value(result); setWorkspaceDialog(false);
    if (next.libraryEpoch !== runtime?.libraryEpoch) onWorkspaceChanged();
  }
  async function workspaceDataAction(kind: 'backup' | 'import') {
    setBusy(true); setError('');
    try {
      await basket.current?.flush();
      await Promise.all([...compositionTasks.current.values()]);
      for (const file of [...openFiles.all()]) {
        await saves.current.get(file.record.id); cancelTimer(file.record.id);
        if (get(file.record.id)?.record.activeOperationId) throw new UserFacingError(t('请先处理未完成的保存，再操作工作区数据'));
        if (changed(get(file.record.id)!) && !await saveFile(file.record.id)) throw new UserFacingError(t('笔记尚未保存成功，请处理后重试'));
      }
      if (kind === 'backup') {
        const result = await api.runtime.backupLibrary!();
        if (!result.ok && result.error.code === 'CANCELLED') return;
        value(result); return t('工作区备份已保存');
      }
      const result = await api.runtime.importLibrary!();
      if (!result.ok && result.error.code === 'CANCELLED') return;
      const next = value(result); setRuntime(next); onWorkspaceChanged();
    } finally { setBusy(false); }
  }
  async function chooseFolderImport() {
    const choose = api.runtime.chooseImportFolder;
    if (!choose || choosingImportRef.current) return;
    choosingImportRef.current = true;
    setChoosingImportFolder(true); setError(''); setFolderImport(null);
    try {
      const response = await choose();
      if (!response.ok && response.error.code === 'CANCELLED') return;
      setFolderImport(value(response));
    } catch (cause) { setError(errorMessage(cause)); }
    finally { choosingImportRef.current = false; setChoosingImportFolder(false); setScanningImport(false); }
  }
  useEffect(() => api.runtime.onFolderImportProgress?.(progress => {
    if (choosingImportRef.current && progress.phase === 'scan') setScanningImport(true);
  }), []);

  async function requestDeletion(noteIds: string[], onFinished?: DeletionRequest['onFinished']) {
    await basket.current?.flush();
    const ids = new Set(noteIds);
    if (!ids.size) return;
    const affected = openFiles.all().filter(file => file.record.targetNoteId && ids.has(file.record.targetNoteId));
    for (const file of affected) cancelTimer(file.record.id);
    try {
      for (const file of affected) {
        await compositionTasks.current.get(file.record.id); await saves.current.get(file.record.id); cancelTimer(file.record.id);
        if (get(file.record.id)?.record.activeOperationId) throw new UserFacingError(t('请先处理未完成的保存，再删除笔记'));
      }
      const targets: DeletionRequest['targets'] = [];
      for (const noteId of ids) targets.push(value(await api.notes.getDeletionInfo({ noteId })));
      setDeletion({ targets, onFinished });
    } catch (cause) { for (const file of affected) schedule(file.record.id); throw cause; }
  }
  function cancelDeletion(request: DeletionRequest) {
    setDeletion(null); setError('');
    const ids = new Set(request.targets.map(target => target.noteId));
    for (const file of openFiles.all()) if (file.record.targetNoteId && ids.has(file.record.targetNoteId)) schedule(file.record.id);
  }
  async function confirmDeletion(request: DeletionRequest) {
    const removed = new Set<string>(), failed = new Set<string>();
    for (const target of request.targets) {
      try { value(await api.notes.remove(target)); removed.add(target.noteId); }
      catch (cause) {
        if (!request.onFinished) throw cause;
        failed.add(target.noteId);
      }
    }
    const opened = openFiles.all(), deleted = opened.filter(file => file.record.targetNoteId && removed.has(file.record.targetNoteId));
    for (const file of deleted) cancelTimer(file.record.id);
    const remaining = opened.filter(file => !file.record.targetNoteId || !removed.has(file.record.targetNoteId));
    replace(remaining);
    if (deleted.some(file => file.record.id === openFiles.active())) activate(remaining.at(-1)?.record.id ?? null);
    for (const file of remaining) if (file.record.targetNoteId && failed.has(file.record.targetNoteId)) schedule(file.record.id);
    setDeletion(null);
    request.onFinished?.([...removed]);
    if (request.onFinished) showNotice(failed.size
      ? t('已删除 {{1}} 篇笔记，另有 {{2}} 篇未删除', { 1: removed.size, 2: failed.size })
      : t('已删除 {{1}} 篇笔记', { 1: removed.size }), 'deletion');
    await refresh();
  }
  async function changeMode(next: SaveMode) {
    await run(async () => {
      const preferences = value(await api.preferences.setSaveMode({ saveMode: next })); modeRef.current = preferences.saveMode; setMode(preferences.saveMode);
      for (const file of openFiles.all()) { cancelTimer(file.record.id); if (preferences.saveMode === 'auto') schedule(file.record.id); }
    });
  }
  useEffect(() => {
    let receivedState = false;
    const unsubscribe = api.runtime.onStateChanged(next => {
      receivedState = true;
      setRuntime(next);
      if (next.state === 'unavailable' && next.errorCode === 'WORKSPACE_DISCONNECTED') {
        closeAI();
        for (const file of openFiles.all()) cancelTimer(file.record.id);
        setError(''); setSettings(false); setFolderImport(null); setWorkspaceDialog(false);
        if (mergeEdit.current) setOfflineMerge(mergeEdit.current);
        mergeEdit.current = null;
        setExternalDialog(null); setRecoveryCopy(null); setReplacement(null); setDeletion(null); setCloseRequest(null);
      } else if (initialized.current && next.libraryEpoch !== initialized.current && !next.workspaceChanged && (openFiles.all().length || organizationRef.current)) {
        setStale(true); setError(t('编辑连接已更改，请复制未保存内容后重新打开'));
      }
    });
    void api.runtime.getState().then(next => { if (!receivedState) setRuntime(next); }).catch(cause => { if (!receivedState) setError(errorMessage(cause)); });
    return () => { receivedState = true; unsubscribe(); };
  }, []);
  function cancelPlacement() { placementRef.current = null; setPlacement(null); setPlacementOffset(null); }
  function closeAI() { const id = aiFileRef.current; aiFileRef.current = null; setAiFile(null); inputSelectingRef.current = false; setInputSelecting(false); cancelPlacement(); setPlacementSwitch(null); if (id) schedule(id); }
  async function prepareAI() {
    const id = aiFileRef.current!; await compositionTasks.current.get(id)?.catch(() => {}); await saves.current.get(id); const file = get(id); if (!file) throw new UserFacingError(t('笔记已关闭'));
    const record = await stage(file); return { seq: record.editSeq, markdown: file.text };
  }
  async function markAdoption(jobId: string, ids: string[]) {
    const candidate = value(await api.generation.getCandidate({ jobId }));
    const applied = value(await api.generation.markApplied({ jobId, blockIds: [...new Set([...(candidate.appliedBlockIds ?? []), ...ids])] }));
    setLastAdoption({ jobId, blockIds: applied.blockIds, clearSelection: ids.some(id => id !== 'title') });
    setAdoptionVersion(old => old + 1);
  }
  function guardPlacement(proceed: () => void) { if (placementRef.current) setPlacementSwitch({ proceed }); else proceed(); }
  function guardInput(proceed: () => void) { if (generationDialog.current) generationDialog.current.beforeLeave(proceed); else proceed(); }
  function navigate(action: () => Promise<void>) { guardInput(() => guardPlacement(() => { if (inputSelectingRef.current) closeAI(); void run(action); })); }
  function beginPlacement(input: Placement) { guardPlacement(() => { placementRef.current = input; setPlacement(input); setPlacementOffset(null); setArranging(true); setSourceView(false); }); }
  async function applyComposition(text: string, jobId?: string, ids: string[] = [], attachmentIds?: string[]) {
    const id = openFiles.active(); if (!id || compositionTasks.current.has(id)) return;
    const before = get(id)?.text, previousAttachments = JSON.stringify(get(id)?.record.attachmentAssetIds); setCompositionBusy(true);
    const task = (async () => {
      await saves.current.get(id);
      if (openFiles.active() !== id || get(id)?.text !== before || (attachmentIds && JSON.stringify(get(id)?.record.attachmentAssetIds) !== previousAttachments)) throw new UserFacingError(t('正文已变更，请重新选择插入位置'));
      if (!documentEditor.current) throw new UserFacingError(t('编辑器尚未就绪，请重试'));
      documentEditor.current.replace(text, attachmentIds);
      const file = get(id); if (file) await stage(file);
      if (jobId) await markAdoption(jobId, ids);
    })();
    compositionTasks.current.set(id, task);
    try { await task; } finally { compositionTasks.current.delete(id); setCompositionBusy(compositionTasks.current.size > 0); }
  }
  useEffect(() => {
    if (!materialInsertion || busy) return;
    setMaterialInsertion(null);
    const file = get(materialInsertion.draftId);
    if (!file || openFiles.active() !== file.record.id) { setError(t('笔记已切换，请重新加入素材')); return; }
    const text = materialInsertion.alreadyStaged ? materialInsertion.markdown : insertMarkdown(file.text, file.text.length, materialInsertion.markdown);
    void applyComposition(text).catch(cause => {
      const latest = get(file.record.id);
      if (materialInsertion.alreadyStaged && latest?.text === file.text) edit({ ...latest, text });
      setError(errorMessage(cause));
    });
  }, [materialInsertion, busy]);
  function appendCandidate(input: CandidateInsertion) {
    guardPlacement(() => {
    const file = openFiles.active() && get(openFiles.active()); if (file) {
      const placement = candidatePlacement(input, file.text); let text = file.text;
      for (const image of (placement.moves ?? []).sort((a,b) => b.from - a.from)) text = text.slice(0, image.from) + text.slice(image.to);
      void applyComposition(insertMarkdown(text, text.length, input.markdown), input.jobId, input.blockIds).catch(cause => setError(errorMessage(cause)));
    }
    });
  }
  function candidatePlacement(input: CandidateInsertion, snapshot: string): Placement {
    const existing = imageOccurrences(snapshot, resolveImage), ids = [...new Set(markdownImages(input.markdown, resolveImage).map(image => image.assetId))];
    return { ...input, snapshot, moves: ids.flatMap(id => { const image = existing.find(image => image.assetId === id); return image ? [{ from: image.from, to: image.to }] : []; }) };
  }
  function requestReplacement(input: CandidateInsertion) {
    guardPlacement(() => {
      const file = get(openFiles.active());
      if (!file) return;
      const snapshot: Replacement = { input, draftId: file.record.id, snapshot: file.text, attachments: [...file.record.attachmentAssetIds] };
      setReplacement(snapshot);
      void run(async () => {
        try {
          await stage(file);
          const candidate = value(await api.generation.getCandidate({ jobId: input.jobId }));
          if (candidate.draftId !== snapshot.draftId) throw changedReplacement();
          setReplacement(current => current === snapshot ? { ...snapshot, sourceChanged: candidate.sourceChanged !== false } : current);
        } catch (cause) {
          setReplacement(current => current === snapshot ? null : current);
          throw cause;
        }
      });
    });
  }
  function replacementFile(snapshot: Replacement) {
    const file = get(snapshot.draftId);
    return file && openFiles.active() === snapshot.draftId && file.text === snapshot.snapshot &&
      JSON.stringify(file.record.attachmentAssetIds) === JSON.stringify(snapshot.attachments) ? file : undefined;
  }
  const changedReplacement = () => new UserFacingError(t('笔记已变化，请核对后重新发起整篇替换'));
  async function confirmReplacement() {
    if (!replacement || busy || verifyingReplacement) return;
    setVerifyingReplacement(true);
    try {
      const file = replacementFile(replacement);
      if (!file) throw changedReplacement();
      if (file.record.targetNoteId) {
        const disk = value(await api.notes.getExternalState({ draftId: replacement.draftId }));
        if (disk.kind !== 'unchanged' && disk.diskBody !== replacement.snapshot) throw changedReplacement();
      }
      if (!replacementFile(replacement)) throw changedReplacement();
      await applyComposition(replacement.input.markdown, replacement.input.jobId, replacement.input.blockIds, []);
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setVerifyingReplacement(false); setReplacement(null); }
  }
  function confirmPlacement() {
    const file = openFiles.active() && get(openFiles.active()); if (!file || !placement || placementOffset === null) return;
    if (file.text !== placement.snapshot) { cancelPlacement(); setError(t('正文已变更，请重新选择插入位置')); return; }
    let text = file.text, offset = placementOffset;
    const moves = placement.move ? [placement.move] : placement.moves ?? [];
    for (const { from, to } of [...moves].sort((a,b) => b.from - a.from)) { if (placementOffset > from && placementOffset < to) { setError(t('请选择图片所在段落之外的位置')); return; } text = text.slice(0, from) + text.slice(to); if (placementOffset >= to) offset -= to - from; }
    const next = insertMarkdown(text, offset, placement.markdown); cancelPlacement();
    void applyComposition(next, placement.jobId, placement.blockIds).catch(cause => setError(errorMessage(cause)));
  }
  async function openAI(id: string) {
    await run(async () => { cancelTimer(id); aiFileRef.current = id; setInputSelecting(true); inputSelectingRef.current = true;
      try { await saves.current.get(id); const file = get(id); if (!file) { closeAI(); return; } const record = await stage(file); setSourceView(false); setAiFile({ id, seq: record.editSeq, markdown: file.text }); }
      catch (cause) { closeAI(); throw cause; }
    });
  }
  useEffect(() => { const id = aiFileRef.current; if (id) { if (inputSelecting) cancelTimer(id); else schedule(id); } }, [inputSelecting]);
  useEffect(() => {
    if (runtime?.state !== 'ready' || initialized.current) return; initialized.current = runtime.libraryEpoch;
    void run(async () => {
      const preferences = await api.preferences.get();
      if (preferences.ok) { modeRef.current = preferences.value.saveMode; setMode(preferences.value.saveMode); }
      else setError(t('设置读取失败，暂用手动保存'));
      await refresh(); let cursor: PageCursor | undefined; let restored = 0;
      do {
        const page = value(await api.drafts.list({ filter: 'resumable', limit: 200, cursor })); cursor = page.nextCursor;
        for (const item of page.items) {
          if (item.materialOrganization) {
            const resumed = value(await api.drafts.resume({ draftId: item.id }));
            setMaterialOrganization(value(await api.drafts.acquireEditor({ draftId: resumed.id })));
            setOrganizationOpen(true);
            setShowBasket(true);
            continue;
          }
          if (item.savedSeq === item.editSeq && !item.activeOperationId) continue;
          const record = value(await api.drafts.get({ draftId: item.id }));
          if (!record.bodyMarkdown.trim() && !record.attachmentAssetIds.length && !record.activeOperationId) continue;
          await attach(value(await api.drafts.resume({ draftId: record.id })), false); restored++;
        }
      } while (cursor);
      if (restored) showNotice(t('已恢复上次未保存的内容，请核对后保存'), 'warning', true);
    });
  }, [runtime?.state, runtime?.libraryEpoch]);
  useEffect(() => window.inknoteCapture?.onCompleted(setCaptureEvent), []);
  useEffect(() => { if (!showBasket) setMaterialFocus(undefined); }, [showBasket]);
  useEffect(() => {
    if (!captureEvent || busy || settings || closeRequest || deletion || aiFile || organizationOpen || folderImportOpen || runtime?.state !== 'ready') return;
    const event = captureEvent; setCaptureEvent(null);
    navigate(async () => {
      await basket.current?.flush();
      if (event.draftId) { await attach(value(await api.drafts.resume({ draftId: event.draftId,...(catalog.scope!=='all'&&catalog.scope!=='uncollected'?{collectionId:catalog.scope}:{}) }))); setShowBasket(false); schedule(event.draftId); }
      else { setMaterialFocus(event.materialId); setShowBasket(true); }
      await refresh();
    });
  }, [captureEvent, busy, settings, closeRequest, deletion, aiFile, organizationOpen, folderImportOpen, runtime?.state]);
  const keyHandler = useRef<(event: KeyboardEvent) => void>(() => {});
  keyHandler.current = event => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' &&
    !(event.target instanceof Element && event.target.closest('.terminal-surface'))) {
    event.preventDefault(); const id = openFiles.active(); if (id && !inputSelecting && !showBasket && !settings && !closeRequest && !deletion && !folderImportOpen) void saveFile(id, true);
  } };
  const quitHandler = useRef<() => void>(() => {});
  function showQuitWindow() { void api.desktop?.showWindow().catch(() => {}); }
  useEffect(() => { if (closeRequest?.quit) showQuitWindow(); }, [closeRequest]);
  quitHandler.current = () => {
    if (busy) { setError(t('请等待当前操作完成后再关闭')); showQuitWindow(); return; }
    const pendingPlacement = Boolean(placementRef.current) || Boolean(generationDialog.current?.hasSelection());
    navigate(async () => {
      try {
        if ((folderImportOpen || choosingImportRef.current) && api.runtime.cancelFolderImport) {
          value(await api.runtime.cancelFolderImport(undefined, true));
          setFolderImport(null);
        }
        await requestClose(openFiles.all().map(file => file.record.id), true);
      }
      catch (cause) { showQuitWindow(); throw cause; }
    });
    if (pendingPlacement) showQuitWindow();
  };
  useEffect(() => { const key = (event: KeyboardEvent) => keyHandler.current(event); window.addEventListener('keydown', key);
    const unsubscribe = api.runtime.onCloseRequested(() => quitHandler.current()); return () => { window.removeEventListener('keydown', key); unsubscribe(); for (const timer of timers.current.values()) clearTimeout(timer); };
  }, []);
  const current = activeId ? files.find(file => file.record.id === activeId) : undefined;
  const offlineMergeText = offlineMerge?.draftId === current?.record.id ? offlineMerge?.markdown : undefined;
  function copyNoteText(markdown: string) {
    void api.runtime.copyText(markdown).then(() => showNotice(t('正文已复制'))).catch(() => setError(t('复制失败，请切换到编辑视图手动选择文字复制')));
  }
  const { resolve: resolveImage, checkNoteImage } = useWorkspaceImages(api, current?.record.id, current?.text, !disconnected, current?.record.attachmentAssetIds);
  const composing = arranging || Boolean(aiFile && aiFile.id === activeId);
  useSyncedNoteScroll(documentGrid, !composing, current?.record.id);
  useEffect(() => { cancelPlacement(); setPlacementSwitch(null); setArranging(false); if (aiFileRef.current && aiFileRef.current !== activeId) closeAI(); }, [activeId]);
  useEffect(() => { if (placement && current?.text !== placement.snapshot) { cancelPlacement(); setPlacementSwitch(null); showNotice(t('正文已变更，请重新选择插入位置'), 'warning'); } }, [current?.text]);
  const locked = busy || inputSelecting || compositionBusy || stale || runtime?.state !== 'ready' || Boolean(current && (saving.has(current.record.id) || current.record.activeOperationId));
  const editorLocked = busy || externalNotes.reloading === current?.record.id || inputSelecting || stale || runtime?.state !== 'ready' || Boolean(current?.record.activeOperationId) || Boolean(current?.record.intent === 'append' && saving.has(current.record.id));
  function relinkImage(url: string, offset: number) {
    const choose = api.runtime.chooseWorkspaceImage;
    if (!current || !choose || locked || editorLocked || choosingWorkspaceImage.current) return;
    const id = current.record.id, ref = current.record.noteRef ?? 'notes/new.md', original = current.text;
    guardPlacement(() => {
      choosingWorkspaceImage.current = true;
      setError('');
      void (async () => {
        const chosen = await choose();
        if (!chosen.ok && chosen.error.code === 'CANCELLED') return;
        const path = value(chosen).relativePath, latest = get(id);
        if (!latest || openFiles.active() !== id || latest.text !== original || latest.record.noteRef !== current.record.noteRef) {
          throw new UserFacingError(t('正文已变更，请重新选择图片'));
        }
        const next = rewriteMarkdownImages(original, (source, from) => workspaceImageKey(source) === workspaceImageKey(url) && from === offset ? relativeAssetUrl(ref, path) : source);
        if (next !== original) await applyComposition(next);
      })().catch(cause => setError(errorMessage(cause))).finally(() => { choosingWorkspaceImage.current = false; });
    });
  }
  const onRelink = api.runtime.chooseWorkspaceImage && !locked && !editorLocked ? relinkImage : undefined;
  function moveNoteImage(path: string) {
    if (!current || locked || editorLocked || choosingWorkspaceImage.current) return;
    const id = current.record.id;
    guardPlacement(() => {
      choosingWorkspaceImage.current = true;
      cancelTimer(id);
      void run(async () => {
        const file = get(id);
        if (!file || openFiles.active() !== id) return;
        const stored = await stage(file);
        if (get(id)?.revision !== file.revision) throw new UserFacingError(t('正文已变更，请重新选择图片'));
        const keepOriginal = openFiles.all().some(other => other.record.id !== id &&
          referencesNoteImage(other.text, other.record.noteRef ?? 'notes/new.md', path));
        const moved = value(await api.images.moveFromNotes({ draftId: id, leaseId: file.leaseId, expectedEditSeq: stored.editSeq, relativePath: path, keepOriginal }));
        const latest = get(id);
        if (!latest) return;
        const revision = latest.revision + 1, unchanged = latest.revision === file.revision;
        const ref = latest.record.noteRef ?? 'notes/new.md';
        const text = unchanged ? moved.draft.bodyMarkdown : rewriteMarkdownImages(latest.text, url =>
          workspaceNoteImagePath(ref, url)?.toLowerCase() === path.toLowerCase() ? moved.destination : url);
        put({ ...latest, record: mergeDraftResponse(latest, moved.draft, file.revision), text, revision,
          savedRevision: unchanged && moved.draft.editSeq === moved.draft.savedSeq ? revision : latest.savedRevision });
        showNotice(moved.moved ? t('已移到素材库') : t('已添加到素材库，原图仍在笔记目录'));
        await refresh();
      }).finally(() => { choosingWorkspaceImage.current = false; schedule(id); });
    });
  }
  const onMoveNoteImage = typeof api.images?.moveFromNotes === 'function' && !locked && !editorLocked && !current?.external ? moveNoteImage : undefined;
  if (runtime?.state !== 'ready' && !files.length && !showBasket) {
    const startupError = runtime?.state === 'unavailable' && runtime !== dismissedStartupError ? runtime : null;
    const missingPath = startupError?.errorCode === 'ENOENT' || startupError?.errorCode === 'ENOTDIR';
    const welcomeError = error || (startupError && !missingPath ? userMessage(startupError.errorCode, t('无法打开工作区，请检查目录和权限')) : '');
    return <div className="app-frame"><WorkspaceTitleBar /><main className="welcome"><h1>{t('选择一个本地文件夹保存笔记和图片')}</h1>
      <div className="welcome-actions">
        {runtime && <button className="primary" disabled={busy} onClick={() => void run(async () => {
          const result = await api.runtime.chooseLibrary();
          if (!result.ok && result.error.code === 'CANCELLED') return;
          setRuntime(value(result)); onWorkspaceChanged();
        })}>{runtime.state === 'noLibrary' ? t('选择工作区') : t('更换工作区')}</button>}
        {api.runtime.importLibrary && <button disabled={busy} onClick={() => void run(async () => {
          const result = await api.runtime.importLibrary!();
          if (!result.ok && result.error.code === 'CANCELLED') return;
          setRuntime(value(result)); onWorkspaceChanged();
        })}>{t('导入工作区')}</button>}
      </div>
      {welcomeError ? <ErrorPopup message={welcomeError} onDismiss={() => { setDismissedStartupError(runtime); setError(''); }} /> : missingPath && <WorkspaceMissingDialog />}
      {desktop.state && !desktop.state.screenshotShortcutRegistered && <p role="status">{t('截图快捷键 Ctrl + Alt + I 不可用，打开工作区后可手动截图')}</p>}
    </main></div>;
  }
  const previewRecovery = <div className="notice error actionable-notice">
    <span role="alert">{t('笔记预览暂时无法显示')}</span>
    <button onClick={() => { cancelPlacement(); setArranging(true); setSourceView(true); }}>{t('返回编辑')}</button>
  </div>;
  return <div className="app-frame"><WorkspaceTitleBar><ActionMenu label={t('工作区')} variant="workspace" disabled={busy || compositionBusy || stale && !workspaceOffline || choosingImportFolder} items={[
    { label: t('更换工作区'), icon: 'folder', onClick: () => guardInput(() => guardPlacement(() => {
      closeAI(); setError('');
      if (workspaceOffline && !offlineMerge && !openFiles.all().some(changed)) void run(switchWorkspace);
      else setWorkspaceDialog(true);
    })) },
    { label: t('导入笔记文件夹'), icon: 'notes', disabled: disconnected || !api.runtime.chooseImportFolder,
      onClick: () => void chooseFolderImport() },
  ]} />
    {scanningImport && <div className="workspace-import-scan"><span role="status">{t('正在检查文件夹…')}</span>
      <IconButton icon="close" label={t('取消导入检查')} onClick={() => void api.runtime.cancelFolderImport?.().catch(cause => setError(errorMessage(cause)))} /></div>}
    {desktop.state && (!desktop.state.screenshotShortcutRegistered || !desktop.state.trayAvailable) && <button className="desktop-status-warning" onClick={() => { setError(''); setSettingsSection('general'); setSettings(true); }}><Icon name={desktop.state.screenshotShortcutRegistered ? 'help' : 'key'} />{!desktop.state.screenshotShortcutRegistered ? t('截图快捷键未启用') : t('托盘不可用')}</button>}
    {materialOrganization && !organizationOpen && !disconnected && <button disabled={busy || compositionBusy} onClick={() => navigate(() => resumeMaterialOrganization(materialOrganization.draft))}><Icon name="sparkles" />{t('继续素材整理')}</button>}
    </WorkspaceTitleBar><div className="app-shell"><Sidebar notes={notes} activeNoteId={current?.record.targetNoteId} unsavedNoteIds={files.filter(file => changed(file) && file.record.targetNoteId).map(file => file.record.targetNoteId!)}
    externalNoteIds={files.filter(file => file.external && file.record.targetNoteId).map(file => file.record.targetNoteId!)} catalog={catalog} query={query} onQuery={setQuery} mode={mode} busy={busy || disconnected} captureDisabled={busy || disconnected || !window.inknoteCapture} basketOpen={showBasket} basketTargetRef={setBasketSidebar}
    onMore={notesCursor ? () => void loadMoreNotes() : undefined} loadingMore={loadingMore}
    onNoteMenu={api.runtime.showNoteMenu ? async noteId => {
      setError('');
      try { return value(await api.runtime.showNoteMenu!({ noteId })); }
      catch (cause) { setError(errorMessage(cause, t('暂时无法打开笔记菜单'))); return 'dismissed'; }
    } : undefined}
    onNew={() => navigate(() => newNote())} onCapture={() => navigate(async () => { await basket.current?.flush(); value(await window.inknoteCapture!.begin(showBasket ? materialCaptureContext(materialView) : {})); })}
    onNotes={() => navigate(async () => { await basket.current?.flush(); setShowBasket(false); })} onBasket={() => navigate(async () => { if (showBasket) await basket.current?.flush(); setShowBasket(!showBasket); })} onOpen={id => navigate(() => openNote(id))} onDelete={id => navigate(() => requestDeletion([id]))}
    onDeleteSelected={(ids, onFinished) => navigate(() => requestDeletion(ids, onFinished))}
    selectionTarget={noteSelectionTarget}
    basketSelectionTargetRef={setBasketSelectionTarget}
    onSettings={() => { setError(''); setSettingsSection('general'); setSettings(true); }} /><main className="workspace">
    {showBasket && <MaterialBasket ref={basket} view={materialView} onViewChange={setMaterialView} initialMaterialId={materialFocus} onBusyChange={setBasketBusy} sidebarTarget={basketSidebar} offline={disconnected}
      selectionTarget={basketSelectionTarget}
      currentNote={current ? { draftId: current.record.id, noteId: current.record.targetNoteId, title: nameOf(current) } : undefined}
      retainedAssetIds={[...new Set(files.flatMap(file => [...file.record.attachmentAssetIds, ...file.metadata.images.map(image => image.assetId)]))]}
      beforeRemove={stageOpenMaterialReferences}
      onUse={useMaterials} onOrganize={api.model ? openMaterialOrganization : undefined} />}
    {files.length > 0 && <div className="file-tabs" role="tablist" aria-label={t('打开的文件')}>{files.map(file => <div key={file.record.id} className={`file-tab ${activeId === file.record.id ? 'active' : ''}`}>
      <button role="tab" aria-selected={activeId === file.record.id} disabled={busy} onClick={() => navigate(async () => {
        if (!disconnected || basket.current?.hasUnsavedSvgChanges()) await basket.current?.flush();
        activate(file.record.id); setShowBasket(false);
      })}>{nameOf(file)}{changed(file) && <span className="unsaved-dot" aria-label={t('未保存')}>●</span>}</button>
      <button className="file-tab-close" aria-label={t('关闭{{1}}', { 1: nameOf(file) })} title={t('关闭文件')} disabled={busy || disconnected && !workspaceOffline} onClick={() => navigate(() => requestClose([file.record.id]))}>×</button></div>)}</div>}
    <header className="toolbar writing-toolbar">{!current && <h1>{t('你的笔记')}</h1>}
      {current && <div className="writing-tools"><div className="composition-view-switch" aria-label={t('笔记视图')}><button aria-label={t('编辑源码')} disabled={inputSelecting} aria-pressed={composing && sourceView} onClick={() => { setArranging(true); setSourceView(true); }}>{t('编辑')}</button><button aria-label={t('笔记预览')} disabled={inputSelecting} aria-pressed={composing && !sourceView} onClick={() => { setArranging(true); setSourceView(false); }}>{t('预览')}</button>{!aiFile && <IconButton icon="split" label={t('分屏显示')} aria-pressed={!composing} onClick={() => guardPlacement(() => { setArranging(false); setSourceView(false); })} />}</div>
        <div className="history-tools"><IconButton icon="undo" label={t('撤销编排')} title={t('撤销（Ctrl+Z）')} disabled={editorLocked} onClick={() => documentEditor.current?.undo()} /><IconButton icon="redo" label={t('重做编排')} title={t('重做（Ctrl+Y）')} disabled={editorLocked} onClick={() => documentEditor.current?.redo()} /></div>
        <ImagePlacementMenu key={`images:${current.record.id}`} markdown={current.text} attachmentIds={current.record.attachmentAssetIds} placement={placement} disabled={editorLocked || compositionBusy} onPlace={beginPlacement} onCancel={cancelPlacement} resolve={resolveImage} />
        <button className="save-action" disabled={locked || (!changed(current) && Boolean(current.record.targetNoteId) && !current.operation)} title={t('保存到笔记文件（Ctrl+S）')} onClick={() => void saveFile(current.record.id, true)}>{t('保存')}</button>
        <span className="document-meta sr-only" role="status">{saving.has(current.record.id) ? t('正在保存…') : current.error ? t('保存失败') : changed(current) || !current.record.targetNoteId ? t('未保存') : t('已保存')}</span>
        <button className={`ai-toggle${aiFile ? ' is-active' : ''}`} aria-pressed={Boolean(aiFile)} disabled={busy || (!aiFile && locked) || !api.model} title={t('AI 助手')} onClick={() => aiFile ? guardInput(() => guardPlacement(closeAI)) : void openAI(current.record.id)}><Icon name="sparkles" />{t('AI 助手')}</button>
        <ActionMenu key={`actions:${current.record.id}`} label={t('更多')} disabled={busy} items={[{ label: t('关闭文件'), disabled: locked, onClick: () => navigate(() => requestClose([current.record.id])) },
            ...(current.externalRecovery ? [{ label: t('恢复副本'), onClick: () => void run(async () => { const copy = value(await api.notes.getExternalRecovery({ draftId: current.record.id })); if (copy) setRecoveryCopy({ draftId: current.record.id, bodyMarkdown: copy.bodyMarkdown, attachmentAssetIds: copy.attachmentAssetIds }); }) }] : []),
            ...(current.record.targetNoteId ? [{ label: t('删除笔记'), danger: true, disabled: locked, onClick: () => navigate(() => requestDeletion([current.record.targetNoteId!])) }] : [])]} /></div>}
    </header>
    {disconnected && current && <div className="notice actionable-notice" role="status"><span>{workspaceOffline ? t('工作区已断开') : t('笔记库连接中断，请复制未保存内容后重启')}</span>
      <button onClick={() => copyNoteText(current.text)}>{t('复制当前笔记')}</button>
      {offlineMergeText !== undefined && <button onClick={() => copyNoteText(offlineMergeText)}>{t('复制合并内容')}</button>}
    </div>}
    {current?.external && !disconnected && <div className="external-change-banner" role="status"><strong>{current.external.kind === 'missing' ? t('文件已被移走或删除') : current.external.kind === 'unreadable' ? t('暂时无法读取文件') : t('文件已在外部修改')}</strong><span>{t('当前编辑内容已保留')}</span>{current.external.kind === 'missing' && api.runtime.chooseNoteFile && <button disabled={busy} onClick={() => void run(async () => {
      const chosen = await api.runtime.chooseNoteFile!(); if (!chosen.ok && chosen.error.code === 'CANCELLED') return;
      const state = value(await api.notes.reassociate({ draftId: current.record.id, relativePath: value(chosen).relativePath }));
      const latest = get(current.record.id); if (latest) put({ ...latest, external: state.kind === 'unchanged' ? undefined : state }); await refresh();
    })}>{t('关联文件')}</button>}<button onClick={() => { cancelPlacement(); setExternalDialog(current.record.id); }}>{t('查看差异')}</button></div>}
    {externalDialog && current?.record.id === externalDialog && current.external && <ExternalChangeDialog local={current.text} state={current.external}
      onEdit={markdown => { mergeEdit.current = { draftId: externalDialog, markdown }; }}
      onClose={() => { mergeEdit.current = null; setExternalDialog(null); }} onRemember={async (markdown, diskRevision) => {
      const file = get(externalDialog); if (!file) return; const stored = await stage(file);
      value(await api.notes.rememberExternalMerge({ draftId: externalDialog, expectedEditSeq: stored.editSeq, diskRevision, bodyMarkdown: markdown }));
      const latest = get(externalDialog); if (latest?.external) put({ ...latest, external: { ...latest.external, mergeBody: markdown } });
    }} onResolve={async (action, markdown, diskRevision) => {
      const initial = get(externalDialog)!; cancelTimer(externalDialog);
      const stored = await stage(initial);
      if (action === 'copy') {
        await saveExternalCopy({ draftId: externalDialog, expectedEditSeq: stored.editSeq, diskRevision, bodyMarkdown: markdown, attachmentAssetIds: stored.attachmentAssetIds });
        mergeEdit.current = null; setExternalDialog(null); setError(''); await refresh(); return;
      }
      const response = await api.notes.resolveExternalChange({ draftId: externalDialog, expectedEditSeq: stored.editSeq, diskRevision,
        resolutionId: crypto.randomUUID(), action, ...(action !== 'adopt' ? { bodyMarkdown: markdown } : {}) });
      if (!response.ok) {
        const saved = value(await api.drafts.get({ draftId: externalDialog })), latest = get(externalDialog);
        const operation = saved.activeOperationId ? value(await api.notes.getOperation({ operationId: saved.activeOperationId })) : undefined;
        if (latest) put({ ...latest, record: saved, text: saved.bodyMarkdown, revision: latest.revision + 1, operation });
        value(response);
      }
      const resolved = value(response);
      if (resolved.saveAsNew) await attach(resolved.draft);
      else { const latest = get(externalDialog)!; put({ ...latest, record: resolved.draft, text: resolved.draft.bodyMarkdown, revision: latest.revision + 1, savedRevision: latest.revision + 1, external: undefined, externalRecovery: true, error: undefined }); }
      mergeEdit.current = null; setExternalDialog(null); setError(''); await refresh();
    }} />}
    {recoveryCopy && <ConfirmDialog title={t('恢复副本')} confirmLabel={t('另存副本')} cancelLabel={t('关闭')} tone="primary" busy={busy} error={error} onCancel={() => setRecoveryCopy(null)} onConfirm={() => void run(async () => {
      const file = get(recoveryCopy.draftId); if (!file) return;
      const stored = await stage(file), state = value(await api.notes.getExternalState({ draftId: file.record.id }));
      await saveExternalCopy({ draftId: file.record.id, expectedEditSeq: stored.editSeq, diskRevision: state.diskRevision,
        bodyMarkdown: recoveryCopy.bodyMarkdown, attachmentAssetIds: recoveryCopy.attachmentAssetIds });
      setRecoveryCopy(null); await refresh();
    })}><textarea className="external-recovery-body" aria-label={t('恢复副本内容')} readOnly value={recoveryCopy.bodyMarkdown} /></ConfirmDialog>}
    {!settings && !workspaceDialog && !closeRequest && !deletion && !recoveryCopy && <ErrorPopup
      message={error || (workspaceOffline && runtime !== dismissedStartupError ? userMessage('WORKSPACE_DISCONNECTED') : '')}
      onDismiss={() => { if (workspaceOffline) setDismissedStartupError(runtime); setError(''); }} />}
    {notice && <InlineNotice key={notice.id} message={notice.message} tone={notice.tone} persistent={notice.persistent}
      onDismiss={() => setNotice(current => current?.id === notice.id ? undefined : current)} />}
    {current ? <>
      {current.operation && !disconnected && <section className="notice recovery actionable-notice" aria-label={t('保存恢复')}><strong>{t('保存未完成')}</strong><span>{t('内容仍在编辑器中，请处理后继续')}</span>
        {current.operation.allowedActions.includes('retry') && <button disabled={busy} onClick={() => void recover('retry')}>{t('重试保存')}</button>}
        {current.operation.allowedActions.includes('saveAsNew') && <button disabled={busy} onClick={() => void recover('saveAsNew')}>{t('另开副本')}</button>}
        {current.operation.allowedActions.includes('abortUnwritten') && <button disabled={busy} onClick={() => void recover('abortUnwritten')}>{t('取消这次保存')}</button>}
        {current.operation.allowedActions.includes('defer') && <button disabled={busy} onClick={() => void recover('defer')}>{t('暂不处理')}</button>}
      </section>}
      <CompositionSplit composing={composing} aside={aiFile && !disconnected && <GenerationDialog ref={generationDialog} sourceTarget={sourceTarget} onInputLockChange={setInputSelecting} key={aiFile.id} draftId={aiFile.id} expectedDraftSeq={aiFile.seq} initialMarkdown={aiFile.markdown} onClose={() => guardInput(() => guardPlacement(closeAI))} onBeforeAction={guardPlacement} placementJobId={placement?.jobId} onCancelPlacement={cancelPlacement} settingsOpen={settings}
          onPrepare={prepareAI} currentMarkdown={current.text} adoptionVersion={adoptionVersion} lastAdoption={lastAdoption} sourceChanged={Boolean(current.external)} editingDisabled={editorLocked || compositionBusy || Boolean(current.external)} onAppend={appendCandidate}
          onInsert={input => beginPlacement(candidatePlacement(input, current.text))} onReplace={requestReplacement}
          onTitle={(title, jobId) => guardPlacement(() => { const file = get(aiFile.id); if (file) void applyComposition(replaceTitle(file.text, title), jobId, ['title']).catch(cause => setError(errorMessage(cause))); })}
          onSettings={() => { setError(''); setSettingsSection('model'); setSettings(true); }} />}><div ref={documentGrid} className={`document-grid${composing ? ' composing' : ''}`}><section className="pane" hidden={composing && !sourceView}><div className="pane-label">Markdown</div><Editor ref={documentEditor} key={current.record.id} session={current.editorSession} value={current.text} attachmentIds={current.record.attachmentAssetIds} readOnly={editorLocked} onChange={(text, attachmentAssetIds) => { const file = get(current.record.id); if (file) edit({ ...file, text, record: { ...file.record, attachmentAssetIds: attachmentAssetIds ?? file.record.attachmentAssetIds } }); }} /></section>
        {composing ? !sourceView && <section className="pane preview">{!inputSelecting && <div className="pane-label">{t('当前笔记')}</div>}{inputSelecting ? <div className="source-selection-host" ref={setSourceTarget} /> : <RenderErrorBoundary key={current.record.id} fallback={previewRecovery}><CompositionPreview markdown={current.text} placement={placement} offset={placementOffset} disabled={editorLocked || compositionBusy} onPick={setPlacementOffset} onPlace={beginPlacement} onConfirm={confirmPlacement} onCancel={cancelPlacement} resolve={resolveImage} checkNoteImage={checkNoteImage} onRelink={onRelink} onMoveNoteImage={onMoveNoteImage} /></RenderErrorBoundary>}</section> : <section className="pane preview"><div className="pane-label">{t('预览')}</div><RenderErrorBoundary key={current.record.id} fallback={previewRecovery}><article><MarkdownContent markdown={current.text} resolve={resolveImage} checkNoteImage={checkNoteImage} onRelink={onRelink} onMoveNoteImage={onMoveNoteImage} />
          {current.record.attachmentAssetIds.length > 0 && <section className="attachments"><h2>{t('图片附件')}</h2>{current.record.attachmentAssetIds.map(id => {
            const source = `../assets/${id}.png`;
            return <div key={id}><SafeImage source={source} link={resolveImage(source) ?? undefined} alt={t('图片附件')} /><button disabled={locked} onClick={() => edit({ ...current, record: { ...current.record, attachmentAssetIds: current.record.attachmentAssetIds.filter(assetId => assetId !== id) } })}>{t('移除此附件')}</button></div>;
          })}</section>}
        </article></RenderErrorBoundary></section>}</div>
      </CompositionSplit>
    </> : <section className="empty-workspace"><div className="paper-symbol">✎</div><h2>{t('打开笔记，直接编辑')}</h2><p>{t('新建笔记或点击左侧笔记')}</p></section>}
    <div className="note-selection-host" ref={setNoteSelectionTarget} />
    {api.terminal && <TerminalDock api={api.terminal} available={!disconnected && !showBasket} noteId={current?.record.targetNoteId ?? undefined} onActiveChange={setTerminalActive} />}
    {materialOrganization && !disconnected && <MaterialOrganizationDialog key={materialOrganization.draft.id} draft={materialOrganization.draft} open={organizationOpen} settingsOpen={settings}
      current={current ? { draftId: current.record.id, noteId: current.record.targetNoteId, title: nameOf(current) } : undefined}
      onDiscard={discardMaterialOrganization} onAdopt={adoptMaterialOrganization} onPause={pauseMaterialOrganization}
      onSettings={() => { setError(''); setSettingsSection('model'); setSettings(true); }} />}
    {settings && <SettingsDialog desktop={desktop} initialSection={settingsSection} mode={mode} busy={busy} error={error} onChange={next => void changeMode(next)} onClose={() => setSettings(false)} onBackup={api.runtime.backupLibrary ? () => workspaceDataAction('backup') : undefined} onImport={!organizationOpen && api.runtime.importLibrary ? () => workspaceDataAction('import') : undefined} />}
    {folderImport && <FolderImportDialog initialPreview={folderImport} runtime={api.runtime} workspacePath={runtime?.libraryPath ?? ''} onClose={() => setFolderImport(null)} onChooseAnother={() => void chooseFolderImport()}
      onImported={() => { void refresh().catch(cause => setError(errorMessage(cause))); }}
      onOpenNote={id => { setFolderImport(null); navigate(() => openNote(id)); }} />}
    {workspaceDialog && <ConfirmDialog title={t('更换工作区？')} confirmLabel={workspaceOffline ? t('选择工作区') : files.some(file => file.external) ? t('保留修改并选择文件夹') : t('保存并选择文件夹')} tone="primary" busy={busy} error={error} onCancel={() => { setWorkspaceDialog(false); setError(''); }} onConfirm={() => void run(switchWorkspace)}>
      {workspaceOffline ? <p>{t('切换将关闭当前笔记，请先复制未保存内容')}</p> : <p>{t('切换后将')}<strong>{t('关闭当前笔记')}</strong>{t('、')}<strong>{t('停止 AI 任务')}</strong>{terminalActive && <>{t('、')}<strong>{t('结束所有终端')}</strong></>}{t('并保留原文件')}</p>}
    </ConfirmDialog>}
    {replacement && <ConfirmDialog title={t('替换整篇笔记？')} confirmLabel={t('确认替换')} busy={busy || verifyingReplacement || compositionBusy || saving.has(replacement.draftId)} error="" onCancel={() => setReplacement(null)} onConfirm={() => void confirmReplacement()}>
      <p>{replacement.sourceChanged ? <><strong>{t('笔记在生成后已有修改')}</strong>{t('，请核对当前正文后再替换')}</> : <>{t('将用 AI 结果')}<strong>{t('替换全文')}</strong>{t('，可')}<strong>{t('一步撤销')}</strong></>}</p>
    </ConfirmDialog>}
    {placementSwitch && <ConfirmDialog title={t('尚有内容未插入')} confirmLabel={t('放弃并切换')} cancelLabel={t('继续原操作')} tone="primary" busy={false} error=""
      onCancel={() => setPlacementSwitch(null)} onConfirm={() => { const action = placementSwitch.proceed; setPlacementSwitch(null); cancelPlacement(); action(); }}>
      <p>{t('切换会清除当前选择和插入位置')}</p>
    </ConfirmDialog>}
    {closeRequest?.quit && <ConfirmDialog className="quit-dialog" title={disconnected ? t('放弃未保存的更改？') : t('退出前保存更改？')}
      confirmLabel={disconnected ? t('不保存并退出') : t('保存并退出')} cancelLabel={t('继续编辑')}
      alternateAction={disconnected ? undefined : { label: t('不保存并退出'), onClick: () => void run(discardAndQuit) }}
      tone={disconnected ? 'danger' : 'primary'} busy={busy} error={error} onCancel={dismissCloseRequest}
      onConfirm={() => void run(disconnected ? discardAndQuit : saveAndClose)} />}
    {closeRequest && !closeRequest.quit && <ConfirmDialog title={workspaceOffline ? t('放弃未保存的更改？') : t('是否保存更改？')} confirmLabel={t('确认')}
      tone="primary" busy={busy} error={error} onCancel={dismissCloseRequest} onConfirm={() => void run(saveAndClose)} />}
    {deletion && <ConfirmDialog title={deletion.onFinished ? t('永久删除选中的 {{1}} 篇笔记？', { 1: deletion.targets.length }) : t('永久删除这篇笔记？')}
      confirmLabel={t('确认删除')} busy={busy} error={error} onCancel={() => cancelDeletion(deletion)} onConfirm={() => void run(() => confirmDeletion(deletion))}>
      <p>{deletion.onFinished ? t('同时删除未保存的修改，图片和素材会保留') : t('永久删除这篇笔记及未保存内容，保留图片和素材')}</p>
    </ConfirmDialog>}
  </main></div></div>;
}
