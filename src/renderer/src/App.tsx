import { useEffect, useRef, useState } from 'react';
import { Editor } from './Editor';
import { MarkdownContent } from './MarkdownContent';
import { ConfirmDialog } from './ConfirmDialog';
import { SettingsDialog } from './SettingsDialog';
import { Sidebar } from './Sidebar';
import { MaterialBasket, type BasketHandle } from './MaterialBasket';
import { SafeImage } from './SafeImage';
import { markdownTitle, markdownImages } from '../../shared/markdown';
import type { DraftSnapshot, NoteSummary, PageCursor, Result, SaveView } from '../../shared/contracts';
import type { RuntimeState } from '../../shared/bridge';
import type { SaveMode } from '../../shared/preferences';
import type { CaptureCompleted } from '../../shared/capture';

const api = window.inknote;
const messages: Record<string, string> = {
  DRAFT_OWNER_CHANGED: '编辑连接已改变，未保存内容仍在页面，请先复制内容后重新打开核对。',
  DRAFT_LOCKED: '保存结果尚未确认，请先处理保存结果。', NOTE_FILE_MISSING: '笔记文件不存在，未保存内容仍保留在编辑器中。',
  STORAGE_UNAVAILABLE: '本地存储不可用，未保存内容仍保留，请检查磁盘后重试。',
  SAVE_RETRY_CONTEXT_CHANGED: '内容已经修改，请点击“保存”保存最新内容。',
  NOTE_CHANGED: '笔记已有新修改，请重新打开后再确认删除。', NOTE_IN_USE: '其他窗口正在编辑这篇笔记，请先关闭该编辑。',
  NOTE_SAVE_PENDING: '笔记尚有未完成的保存，请先处理保存结果。', NOTE_DELETE_FAILED: '笔记文件未能删除，原内容仍保留。',
  NOTE_DELETE_PENDING: '删除结果尚未确认，请重试，或检查目录权限后重启应用。',
  PREFERENCES_UNAVAILABLE: '设置未能读取或保存，请检查应用数据目录的权限。',
};
function value<T>(result: Result<T>): T { if (!result.ok) throw Error(messages[result.error.code] ?? `操作未完成（${result.error.code}）`); return result.value; }
interface FileBuffer { record: DraftSnapshot; leaseId: string; text: string; revision: number; savedRevision: number; operation?: SaveView; submittedRevision?: number; error?: string }
const changed = (file: FileBuffer) => file.record.targetNoteId ? file.revision !== file.savedRevision : Boolean(file.text.trim() || file.record.attachmentAssetIds.length);
const nameOf = (file: FileBuffer) => markdownTitle(file.text);

export function App() {
  const [runtime, setRuntime] = useState<RuntimeState | null>(null), [notes, setNotes] = useState<NoteSummary[]>([]);
  const [files, setFiles] = useState<FileBuffer[]>([]), buffers = useRef<FileBuffer[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null), activeRef = useRef<string | null>(null);
  const [mode, setMode] = useState<SaveMode>('manual'), modeRef = useRef<SaveMode>('manual');
  const [query, setQuery] = useState(''), queryRef = useRef(query); queryRef.current = query;
  const [notesCursor, setNotesCursor] = useState<PageCursor | undefined>(), [loadingMore, setLoadingMore] = useState(false);
  const notesQuery = useRef('');
  const [busy, setBusy] = useState(false), [saving, setSaving] = useState<Set<string>>(new Set()), [error, setError] = useState('');
  const [settings, setSettings] = useState(false), [moreOpen, setMoreOpen] = useState(false), [stale, setStale] = useState(false);
  const [closeRequest, setCloseRequest] = useState<{ ids: string[]; quit: boolean } | null>(null);
  const [deletion, setDeletion] = useState<{ noteId: string; updatedAt: number } | null>(null);
  const [showBasket, setShowBasket] = useState(false), basket = useRef<BasketHandle>(null);
  const [materialFocus, setMaterialFocus] = useState<string | undefined>(), [captureEvent, setCaptureEvent] = useState<CaptureCompleted | null>(null);
  const [notice, setNotice] = useState('');
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>()), saves = useRef(new Map<string, Promise<boolean>>());
  const initialized = useRef<string | null>(null), searchNo = useRef(0), more = useRef<HTMLDivElement>(null);
  const get = (id: string) => buffers.current.find(file => file.record.id === id);
  function replace(next: FileBuffer[]) { buffers.current = next; setFiles(next); }
  function put(file: FileBuffer) { replace(buffers.current.some(old => old.record.id === file.record.id) ? buffers.current.map(old => old.record.id === file.record.id ? file : old) : [...buffers.current, file]); }
  function activate(id: string | null) { activeRef.current = id; setActiveId(id); setMoreOpen(false); }
  async function run(action: () => Promise<void>) { setBusy(true); setError(''); try { await action(); } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); } }
  async function refresh() {
    const number = ++searchNo.current, query = queryRef.current; const page = value(await api.notes.search({ query }));
    if (number === searchNo.current) { setNotes(page.items); setNotesCursor(page.nextCursor); notesQuery.current = query; }
  }
  async function loadMoreNotes() {
    if (!notesCursor || loadingMore || notesQuery.current !== queryRef.current) return;
    const number = searchNo.current, query = queryRef.current; setLoadingMore(true);
    try {
      const page = value(await api.notes.search({ query, cursor: notesCursor }));
      if (number === searchNo.current && query === queryRef.current) {
        setNotes(old => [...old, ...page.items.filter(item => !old.some(note => note.id === item.id))]); setNotesCursor(page.nextCursor);
      }
    } catch (cause) { if (number === searchNo.current) setError((cause as Error).message); }
    finally { setLoadingMore(false); }
  }
  function cancelTimer(id: string) { const timer = timers.current.get(id); if (timer) clearTimeout(timer); timers.current.delete(id); }
  function schedule(id: string) {
    cancelTimer(id); const file = get(id);
    if (modeRef.current !== 'auto' || !file || !changed(file) || file.record.activeOperationId || stale) return;
    timers.current.set(id, setTimeout(() => { timers.current.delete(id); void saveFile(id); }, 1000));
  }
  function edit(file: FileBuffer) { put({ ...file, revision: file.revision + 1, error: undefined }); schedule(file.record.id); }
  async function attach(record: DraftSnapshot, select = true) {
    const existing = get(record.id); if (existing) { if (select) activate(record.id); return; }
    const editor = value(await api.drafts.acquireEditor({ draftId: record.id }));
    const dirty = editor.draft.savedSeq !== editor.draft.editSeq;
    const operation = editor.draft.activeOperationId ? value(await api.notes.getOperation({ operationId: editor.draft.activeOperationId })) : undefined;
    put({ record: editor.draft, leaseId: editor.leaseId, text: editor.draft.bodyMarkdown, revision: dirty ? 1 : 0, savedRevision: 0, operation });
    if (select || !activeRef.current) activate(record.id);
  }
  async function openNote(noteId: string) {
    await run(async () => {
      await basket.current?.flush();
      const opened = buffers.current.find(file => file.record.targetNoteId === noteId);
      if (opened) activate(opened.record.id);
      else await attach(value(await api.drafts.open({ intent: 'edit', noteId })));
      setShowBasket(false);
    });
  }
  async function newNote(seedId?: string) {
    await basket.current?.flush();
    await attach(value(await api.drafts.open({ intent: 'create', ...(seedId ? { seedId } : {}) })));
    setShowBasket(false); if (activeRef.current) schedule(activeRef.current);
  }
  async function stage(file: FileBuffer) {
    const record = file.record, stored = value(await api.drafts.get({ draftId: record.id }));
    if (stored.bodyMarkdown === file.text && JSON.stringify(stored.attachmentAssetIds) === JSON.stringify(record.attachmentAssetIds) &&
        JSON.stringify(stored.decisions) === JSON.stringify(record.decisions)) return stored;
    const saved = value(await api.drafts.save({ draftId: record.id, leaseId: file.leaseId, editSeq: stored.editSeq + 1,
      content: { bodyMarkdown: file.text, attachmentAssetIds: record.attachmentAssetIds, decisions: record.decisions } }));
    const latest = get(record.id); if (latest) put({ ...latest, record: saved }); return saved;
  }
  async function saveFile(id: string): Promise<boolean> {
    const running = saves.current.get(id);
    if (running) { const saved = await running; const latest = get(id); return saved && latest && changed(latest) ? saveFile(id) : saved; }
    const initial = get(id); if (!initial || stale || runtime?.state !== 'ready') return false;
    if (!changed(initial) && initial.record.targetNoteId && !initial.operation) return true;
    cancelTimer(id); setSaving(old => new Set(old).add(id));
    const task = (async () => {
      try {
        const staged = await stage(initial);
        const operation = value(await api.notes.save({ draftId: id, expectedEditSeq: staged.editSeq }));
        const record = value(await api.drafts.get({ draftId: id })); const latest = get(id); if (!latest) return false;
        if (operation.state !== 'saved') {
          put({ ...latest, record, operation, submittedRevision: initial.revision, error: '保存未完成，内容仍保留。' }); return false;
        }
        const same = latest.revision === initial.revision;
        put({ ...latest, record: same ? record : { ...record, attachmentAssetIds: latest.record.attachmentAssetIds },
          text: same ? record.bodyMarkdown : latest.text, savedRevision: initial.revision, operation: undefined, error: undefined });
        await refresh(); return true;
      } catch (cause) { const latest = get(id); if (latest) put({ ...latest, error: (cause as Error).message }); setError((cause as Error).message); return false; }
      finally {
        saves.current.delete(id); setSaving(old => { const next = new Set(old); next.delete(id); return next; });
        const latest = get(id); if (latest && latest.revision > initial.revision && changed(latest)) schedule(id);
      }
    })();
    saves.current.set(id, task); return task;
  }
  async function closeFiles(ids: string[], discard = false, quit = false) {
    for (const id of ids) {
      await saves.current.get(id); const file = get(id); if (!file) continue; cancelTimer(id);
      if (file.record.activeOperationId) throw Error('保存结果尚未确认，请先处理保存结果，再关闭文件。');
      value(await api.drafts.close({ draftId: id, leaseId: file.leaseId, action: discard || !file.record.targetNoteId ? 'discard' : 'retain' }));
      replace(buffers.current.filter(old => old.record.id !== id));
    }
    if (!buffers.current.some(file => file.record.id === activeRef.current)) activate(buffers.current.at(-1)?.record.id ?? null);
    setCloseRequest(null); if (quit) { await basket.current?.flush(); await api.runtime.confirmClose(); }
  }
  async function requestClose(ids: string[], quit = false) {
    await Promise.all(ids.map(id => saves.current.get(id)));
    const dirty = ids.filter(id => { const file = get(id); return file && changed(file); });
    if (dirty.length && modeRef.current === 'auto') { for (const id of dirty) if (!await saveFile(id)) { setCloseRequest({ ids, quit }); return; } }
    else if (dirty.length) { setError(''); setCloseRequest({ ids, quit }); return; }
    await closeFiles(ids, false, quit);
  }
  async function saveAndClose() {
    if (!closeRequest) return;
    for (const id of closeRequest.ids) { const file = get(id); if (file && changed(file) && !await saveFile(id)) return; }
    await closeFiles(closeRequest.ids, false, closeRequest.quit);
  }
  async function recover(action: 'retry' | 'defer' | 'abortUnwritten' | 'saveAsNew') {
    const file = activeRef.current ? get(activeRef.current) : undefined; if (!file?.operation) return;
    await run(async () => {
      if (!file.record.activeOperationId) await stage(file);
      const result = value(await api.notes.recover({ operationId: file.operation!.operationId, expectedAttempt: file.operation!.attemptNo, action }));
      const record = value(await api.drafts.get({ draftId: file.record.id }));
      const operation = value(await api.notes.getOperation({ operationId: file.operation!.operationId }));
      const latest = get(file.record.id)!;
      const submitted = file.submittedRevision ?? file.revision;
      const newer = latest.revision !== submitted;
      put({ ...latest, record: result.state === 'applied' && newer ? { ...record, attachmentAssetIds: latest.record.attachmentAssetIds } : record,
        operation: operation.state === 'saved' ? undefined : operation,
        text: result.state === 'applied' && !newer ? record.bodyMarkdown : latest.text,
        savedRevision: result.state === 'applied' ? submitted : latest.savedRevision, error: undefined });
      if (result.state === 'applied' && newer) schedule(file.record.id);
      if (result.draftId) await attach(value(await api.drafts.resume({ draftId: result.draftId })));
      await refresh();
    });
  }
  async function pasteImage() {
    await run(async () => {
      const imported = value(await api.runtime.importClipboard()); const file = activeRef.current ? get(activeRef.current) : undefined;
      if (file) edit({ ...file, record: { ...file.record, attachmentAssetIds: [...file.record.attachmentAssetIds, imported.asset.assetId] } });
      else { const seed = value(await api.materials.prepareDraft({ orderedMaterialIds: [imported.materialId], expectedEditSeqs: [0], selectedAssetIds: [imported.asset.assetId], trackUsageOnly: true })); await newNote(seed.seedId); }
    });
  }
  async function changeMode(next: SaveMode) {
    await run(async () => {
      const preferences = value(await api.preferences.setSaveMode({ saveMode: next })); modeRef.current = preferences.saveMode; setMode(preferences.saveMode);
      for (const file of buffers.current) { cancelTimer(file.record.id); if (preferences.saveMode === 'auto') schedule(file.record.id); }
    });
  }
  useEffect(() => {
    void api.runtime.getState().then(setRuntime).catch(cause => setError(String(cause)));
    return api.runtime.onStateChanged(next => { setRuntime(next); if (initialized.current && next.libraryEpoch !== initialized.current) {
      setStale(true); setError('编辑连接已改变，未保存内容仍在页面，请先复制内容后重新打开核对。');
    } });
  }, []);
  useEffect(() => {
    if (runtime?.state !== 'ready' || initialized.current) return; initialized.current = runtime.libraryEpoch;
    void run(async () => {
      const preferences = await api.preferences.get();
      if (preferences.ok) { modeRef.current = preferences.value.saveMode; setMode(preferences.value.saveMode); }
      else setError('设置未能读取，当前使用手动保存；笔记仍可打开和编辑。');
      await refresh(); let cursor: PageCursor | undefined; let restored = 0;
      do {
        const page = value(await api.drafts.list({ filter: 'resumable', limit: 200, cursor })); cursor = page.nextCursor;
        for (const item of page.items) {
          if (item.savedSeq === item.editSeq && !item.activeOperationId) continue;
          const record = value(await api.drafts.get({ draftId: item.id }));
          if (!record.bodyMarkdown.trim() && !record.attachmentAssetIds.length && !record.activeOperationId) continue;
          await attach(value(await api.drafts.resume({ draftId: record.id })), false); restored++;
        }
      } while (cursor);
      if (restored) setNotice('已恢复上次未保存的内容，请在打开的文件中检查、保存或关闭。');
    });
  }, [runtime?.state, runtime?.libraryEpoch]);
  useEffect(() => { if (runtime?.state === 'ready') void refresh().catch(cause => setError(cause.message)); }, [query]);
  useEffect(() => window.inknoteCapture?.onCompleted(setCaptureEvent), []);
  useEffect(() => {
    if (!captureEvent || busy || settings || closeRequest || deletion || runtime?.state !== 'ready') return;
    const event = captureEvent; setCaptureEvent(null);
    void run(async () => {
      await basket.current?.flush();
      if (event.draftId) { await attach(value(await api.drafts.resume({ draftId: event.draftId }))); setShowBasket(false); schedule(event.draftId); }
      else { setMaterialFocus(event.materialId); setShowBasket(true); }
      await refresh();
    });
  }, [captureEvent, busy, settings, closeRequest, deletion, runtime?.state]);
  const keyHandler = useRef<(event: KeyboardEvent) => void>(() => {});
  keyHandler.current = event => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault(); if (activeRef.current && !showBasket && !settings && !closeRequest && !deletion) void saveFile(activeRef.current);
  } };
  const quitHandler = useRef<() => void>(() => {});
  quitHandler.current = () => { if (busy) { setError('请等待当前操作完成后再关闭。'); return; } void run(() => requestClose(buffers.current.map(file => file.record.id), true)); };
  useEffect(() => { const key = (event: KeyboardEvent) => keyHandler.current(event); window.addEventListener('keydown', key);
    const unsubscribe = api.runtime.onCloseRequested(() => quitHandler.current()); return () => { window.removeEventListener('keydown', key); unsubscribe(); for (const timer of timers.current.values()) clearTimeout(timer); };
  }, []);
  useEffect(() => { if (!moreOpen) return; const dismiss = (event: MouseEvent) => { if (!more.current?.contains(event.target as Node)) setMoreOpen(false); };
    document.addEventListener('mousedown', dismiss); return () => document.removeEventListener('mousedown', dismiss);
  }, [moreOpen]);
  const current = activeId ? files.find(file => file.record.id === activeId) : undefined;
  const locked = busy || stale || runtime?.state !== 'ready' || Boolean(current && (saving.has(current.record.id) || current.record.activeOperationId));
  const editorLocked = busy || stale || runtime?.state !== 'ready' || Boolean(current?.record.activeOperationId) || Boolean(current?.record.intent === 'append' && saving.has(current.record.id));
  if (!runtime || runtime.state !== 'ready') return <main className="welcome"><h1>InkNote</h1><p>选择一个本地文件夹保存笔记和图片。</p>
    {runtime?.state === 'noLibrary' && <button className="primary" disabled={busy} onClick={() => void run(async () => setRuntime(value(await api.runtime.chooseLibrary())))}>选择笔记库</button>}
    {runtime?.state === 'unavailable' && <p role="alert">笔记库不可用，请检查目录后重新启动。{runtime.errorCode}</p>}{error && <p role="alert">{error}</p>}</main>;
  return <div className="app-shell"><Sidebar notes={notes} activeNoteId={current?.record.targetNoteId} unsavedNoteIds={files.filter(file => changed(file) && file.record.targetNoteId).map(file => file.record.targetNoteId!)}
    query={query} onQuery={setQuery} mode={mode} busy={busy} clipboardDisabled={locked} captureDisabled={busy || !window.inknoteCapture} basketOpen={showBasket}
    onMore={notesCursor ? () => void loadMoreNotes() : undefined} loadingMore={loadingMore}
    onNew={() => void run(() => newNote())} onCapture={() => void run(async () => { await basket.current?.flush(); value(await window.inknoteCapture!.begin()); })}
    onClipboard={() => void pasteImage()} onNotes={() => void run(async () => { await basket.current?.flush(); setShowBasket(false); })} onBasket={() => setShowBasket(true)} onOpen={id => void openNote(id)}
    onSettings={() => { setError(''); setSettings(true); }} /><main className="workspace">
    {showBasket && <MaterialBasket ref={basket} initialMaterialId={materialFocus}
      retainedAssetIds={[...new Set(files.flatMap(file => [...file.record.attachmentAssetIds, ...markdownImages(file.text).map(image => image.assetId)]))]}
      onClose={() => { setShowBasket(false); setMaterialFocus(undefined); }} onUse={seedId => run(() => newNote(seedId))} />}
    {files.length > 0 && <div className="file-tabs" role="tablist" aria-label="打开的文件">{files.map(file => <div key={file.record.id} className={`file-tab ${activeId === file.record.id ? 'active' : ''}`}>
      <button role="tab" aria-selected={activeId === file.record.id} disabled={busy} onClick={() => void run(async () => { await basket.current?.flush(); activate(file.record.id); setShowBasket(false); })}>{nameOf(file)}{changed(file) && <span className="unsaved-dot" aria-label="未保存">●</span>}</button>
      <button aria-label={`关闭${nameOf(file)}`} title="关闭文件" disabled={busy} onClick={() => void run(() => requestClose([file.record.id]))}>×</button></div>)}</div>}
    <header className="toolbar"><div><p className="eyebrow">{current ? '编辑笔记' : '本地笔记'}</p><h1>{current ? nameOf(current) : '你的笔记'}</h1></div>
      {current && <div className="actions"><button className="primary" disabled={locked || (!changed(current) && Boolean(current.record.targetNoteId) && !current.operation)} title="保存到笔记文件（Ctrl+S）" onClick={() => void saveFile(current.record.id)}>保存</button>
        <div className="note-more" ref={more}><button disabled={busy} aria-expanded={moreOpen} onClick={() => setMoreOpen(!moreOpen)}>更多</button>
          {moreOpen && <div className="note-more-options" role="group" aria-label="笔记操作"><button disabled={locked} onClick={() => { setMoreOpen(false); void run(() => requestClose([current.record.id])); }}>关闭文件</button>
            {current.record.targetNoteId && <button className="danger" disabled={locked} onClick={() => { setMoreOpen(false); void run(async () => {
              const note = value(await api.notes.read({ noteId: current.record.targetNoteId! })); cancelTimer(current.record.id); setDeletion({ noteId: note.id, updatedAt: note.updatedAt });
            }); }}>删除笔记</button>}</div>}
        </div></div>}
    </header>
    {error && <div className="notice error" role="alert">{error}<button onClick={() => setError('')}>收起</button></div>}
    {notice && <div className="notice" role="status">{notice}<button onClick={() => setNotice('')}>知道了</button></div>}
    {current ? <><div className="document-meta" role="status"><span>{saving.has(current.record.id) ? '正在保存…' : current.error ? `保存失败：${current.error}` : changed(current) || !current.record.targetNoteId ? '未保存' : '已保存'}</span><span>{mode === 'auto' ? '自动保存' : '手动保存 · Ctrl+S'} · {current.text.length} 字符</span></div>
      {current.operation && <section className="notice recovery" aria-label="保存恢复"><strong>保存未完成</strong><p>内容仍在编辑器中，请处理后继续。</p>
        {current.operation.allowedActions.includes('retry') && <button disabled={busy} onClick={() => void recover('retry')}>重试保存</button>}
        {current.operation.allowedActions.includes('saveAsNew') && <button disabled={busy} onClick={() => void recover('saveAsNew')}>另开副本</button>}
        {current.operation.allowedActions.includes('abortUnwritten') && <button disabled={busy} onClick={() => void recover('abortUnwritten')}>取消这次保存</button>}
        {current.operation.allowedActions.includes('defer') && <button disabled={busy} onClick={() => void recover('defer')}>暂不处理</button>}
      </section>}
      <div className="document-grid"><section className="pane"><div className="pane-label">Markdown</div><Editor key={current.record.id} value={current.text} readOnly={editorLocked} onChange={text => { const file = get(current.record.id); if (file) edit({ ...file, text }); }} /></section>
        <section className="pane preview"><div className="pane-label">预览</div><article><MarkdownContent markdown={current.text} />
          {current.record.attachmentAssetIds.length > 0 && <section className="attachments"><h2>图片附件</h2>{current.record.attachmentAssetIds.map(id => <div key={id}><SafeImage source={`../assets/${id}.png`} alt="图片附件" /><button disabled={locked} onClick={() => edit({ ...current, record: { ...current.record, attachmentAssetIds: current.record.attachmentAssetIds.filter(assetId => assetId !== id) } })}>移除此附件</button></div>)}</section>}
        </article></section></div>
      <div className="document-footer"><span>{mode === 'auto' ? '停止输入 1 秒后自动写入笔记文件。' : '未保存内容留在打开的文件中，按 Ctrl+S 或点击“保存”写入笔记。'}</span><button className="quiet" onClick={() => { setError(''); setSettings(true); }}>保存设置</button></div>
    </> : <section className="empty-workspace"><div className="paper-symbol">✎</div><h2>打开笔记，直接编辑。</h2><p>新建笔记或点击左侧笔记。保存方式可以在设置中切换。</p></section>}
    {settings && <SettingsDialog mode={mode} busy={busy} error={error} onChange={next => void changeMode(next)} onClose={() => setSettings(false)} />}
    {closeRequest && <ConfirmDialog title="是否保存更改？" confirmLabel="保存" alternativeLabel="不要保存" tone="primary" busy={busy} error={error}
      onCancel={() => { setCloseRequest(null); setError(''); }} onConfirm={() => void run(saveAndClose)} onAlternative={() => void run(() => closeFiles(closeRequest.ids, true, closeRequest.quit))}>
      <p>以下文件有未保存的内容：</p><ul>{closeRequest.ids.filter(id => get(id) && changed(get(id)!)).map(id => <li key={id}>{nameOf(get(id)!)}</li>)}</ul><p>选择“不要保存”会放弃这些更改。</p>
    </ConfirmDialog>}
    {deletion && <ConfirmDialog title="永久删除这篇笔记？" confirmLabel="确认删除" busy={busy} error={error} onCancel={() => {
      setDeletion(null); for (const file of buffers.current) if (file.record.targetNoteId === deletion.noteId) schedule(file.record.id);
    }} onConfirm={() => void run(async () => {
      value(await api.notes.remove({ noteId: deletion.noteId, expectedUpdatedAt: deletion.updatedAt }));
      const deleted = buffers.current.filter(file => file.record.targetNoteId === deletion.noteId); for (const file of deleted) cancelTimer(file.record.id);
      replace(buffers.current.filter(file => file.record.targetNoteId !== deletion.noteId)); activate(buffers.current.at(-1)?.record.id ?? null); setDeletion(null); await refresh();
    })}><p>这篇笔记及其未保存内容会永久删除，当前没有回收站。</p><p>图片和素材会保留，不影响其他笔记。</p></ConfirmDialog>}
  </main></div>;
}
