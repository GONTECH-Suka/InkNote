import { errorMessage, UserFacingError } from './user-feedback';
import { useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import type { GenerationCandidate, GenerationJob, GenerationPreview } from '../../shared/generation';
import type { PublicModelConfiguration } from '../../shared/model';
import { CandidatePanel, type CandidateInsertion } from './CandidatePanel';
import { generationWarningMessage, modelMessage, modelValue } from './model-messages';
import { ActionMenu } from './ActionMenu';
import { Icon, IconButton } from './Icon';
import { defaultGenerationPurpose, generationInputError, generationPurposes, generationPurposeSchema, type GenerationPurpose } from '../../shared/assistant';
import { sourceDocument } from '../../shared/composition';
import { SourceSelection } from './SourceSelection';
import { SafeImage } from './SafeImage';
import { ConfirmDialog } from './ConfirmDialog';

export interface GenerationDialogHandle { beforeLeave(proceed: () => void): void; hasSelection(): boolean }

function PreviewImage({ previewId, imageId }: { previewId: string; imageId: string }) {
  const [url, setUrl] = useState(''), [error, setError] = useState('');
  useEffect(() => { let active = true; void window.inknote.runtime.getGenerationImageUrl?.({ previewId, imageId }).then(result => { if (active) { try { setUrl(modelValue(result).url); } catch (cause) { setError(errorMessage(cause, 'AI 助手暂时无法完成这次操作，请稍后重试。')); } } }).catch(() => { if (active) setError('发送图片不可读，请重新准备。'); }); return () => { active = false; }; }, [previewId, imageId]);
  return url ? <img src={url} alt={`发送图片 ${imageId}`} /> : <span>{error || '正在读取发送图片…'}</span>;
}
export function GenerationDialog({ ref, sourceTarget, onInputLockChange, draftId, expectedDraftSeq, initialMarkdown, currentMarkdown, onClose, onAppend, onInsert, onReplace, onTitle, onPrepare, adoptionVersion, lastAdoption, editingDisabled, onSettings, onBeforeAction, placementJobId, onCancelPlacement, settingsOpen = false, sourceChanged = false }: {
  ref?: Ref<GenerationDialogHandle>; sourceTarget?: HTMLElement | null; onInputLockChange?(locked: boolean): void;
  draftId: string; expectedDraftSeq: number; initialMarkdown: string; onClose(): void; onAppend(input: CandidateInsertion): void; onSettings(): void;
  onInsert(input: CandidateInsertion): void; onTitle(title: string, jobId: string): void;
  onReplace(input: CandidateInsertion): void;
  onPrepare(): Promise<{ seq: number; markdown: string }>; adoptionVersion: number; editingDisabled: boolean; currentMarkdown: string;
  lastAdoption: { jobId: string; blockIds: string[]; clearSelection?: boolean } | null;
  onBeforeAction(action: () => void): void;
  placementJobId?: string; onCancelPlacement(): void;
  settingsOpen?: boolean; sourceChanged?: boolean;
}) {
  const api = window.inknote;
  const [configuration, setConfiguration] = useState<PublicModelConfiguration | null>(null), [preview, setPreview] = useState<GenerationPreview | null>(null);
  const [source, setSource] = useState({ markdown: initialMarkdown, seq: expectedDraftSeq }), [task, setTask] = useState('');
  const [purpose, setPurpose] = useState<GenerationPurpose>('writing'), purposeRef = useRef<GenerationPurpose | null>(null);
  const taskHintId = useId();
  const [available, setAvailable] = useState<GenerationPreview['images']>([]), [blockIds, setBlockIds] = useState<string[]>([]), [imageChoices, setImageChoices] = useState<Record<string, boolean>>({});
  const document = useMemo(() => sourceDocument(source.markdown), [source.markdown]);
  const selection = useMemo(() => document.selection(blockIds), [document, blockIds]);
  const selected = available.filter(image => imageChoices[image.asset.assetId] ?? selection.assetIds.includes(image.asset.assetId)).map(image => image.asset.assetId);
  const markdown = selection.markdown;
  const [job, setJob] = useState<GenerationJob | null>(null), [candidate, setCandidate] = useState<GenerationCandidate | null>(null);
  const [actionBusy, setBusy] = useState(true), [error, setError] = useState('');
  const [checkingConfiguration, setCheckingConfiguration] = useState(false);
  const busy = actionBusy || checkingConfiguration;
  const sourceStale = !job && (sourceChanged || currentMarkdown !== source.markdown);
  const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null);
  const lastPreview = useRef<string | null>(null);
  const previousSettingsOpen = useRef(settingsOpen);
  const mounted = useRef(true);
  const [leave, setLeave] = useState<{ proceed(): void } | null>(null);
  function beforeLeave(proceed: () => void) { if (!job && (blockIds.length || selected.length)) setLeave({ proceed }); else proceed(); }
  useImperativeHandle(ref, () => ({ beforeLeave, hasSelection: () => !job && Boolean(blockIds.length || selected.length) }));
  useEffect(() => { onInputLockChange?.(!job); return () => onInputLockChange?.(false); }, [Boolean(job), onInputLockChange]);
  useEffect(() => { if (!purposeRef.current) setPurpose(defaultGenerationPurpose(selected.length)); }, [selected.length]);
  function invalidatePreview() {
    if (preview) {
      const previewId = preview.previewId; setPreview(null);
      void api.generation.discardPreview({ previewId }).catch(() => {});
    }
  }
  function editTask(value: string) { setTask(value); invalidatePreview(); }
  function choosePurpose(next: GenerationPurpose) { purposeRef.current = next; setPurpose(next); invalidatePreview(); }
  async function loadSource() {
    const fresh = await onPrepare(), draft = modelValue(await api.drafts.get({ draftId }));
    const images = await Promise.all(draft.selectedAssetIds.map(async (assetId, index) => ({ imageId: `image_${index + 1}`, asset: modelValue(await api.images.inspect({ assetId })) })));
    if (!mounted.current) return;
    setSource({ seq: fresh.seq, markdown: fresh.markdown }); setAvailable(images); setBlockIds([]); setImageChoices({}); invalidatePreview();
  }
  async function prepare() {
    const config = modelValue(await api.model!.getConfiguration()); setConfiguration(config);
    const chosen = purposeRef.current ?? purpose;
    const validation = generationInputError(chosen, markdown, task, selected.length);
    if (validation) throw new UserFacingError(modelMessage(validation));
    const snapshot = modelValue(await api.generation.prepare({ draftId, expectedDraftSeq: source.seq, configRevision: config.revision, purpose: chosen, selectedBlockIds: blockIds, assetIds: selected, taskText: task }));
    if (!mounted.current) { await api.generation.discardPreview({ previewId: snapshot.previewId }); return; }
    lastPreview.current = snapshot.previewId; setPreview(snapshot);
  }
  async function restart() { purposeRef.current = null; setPurpose('writing'); setJob(null); setCandidate(null); await loadSource(); }
  async function run(action: () => Promise<void>) { if (busy) return; setBusy(true); setError(''); try { await action(); } catch (cause) { setError(errorMessage(cause, 'AI 助手暂时无法完成这次操作，请稍后重试。')); } finally { setBusy(false); } }
  useEffect(() => {
    let active = true; mounted.current = true;
    void (async () => { try {
      if (!api.model) throw new UserFacingError('请先打开模型设置。'); const config = modelValue(await api.model.getConfiguration()); if (!active) return; setConfiguration(config);
      const latest = modelValue(await api.generation.latest({ draftId })); if (!active) return;
      if (latest && (latest.resultAvailable || ['queued','running','interrupted'].includes(latest.state))) setJob(latest); else await loadSource();
    } catch (cause) { if (active) setError(errorMessage(cause, 'AI 助手暂时无法完成这次操作，请稍后重试。')); } finally { if (active) setBusy(false); } })();
    return () => { active = false; mounted.current = false; if (lastPreview.current) void api.generation.discardPreview({ previewId: lastPreview.current }); };
  }, []);
  useEffect(() => {
    const returned = previousSettingsOpen.current && !settingsOpen; previousSettingsOpen.current = settingsOpen;
    if (!returned || job || !api.model) return;
    let active = true; setCheckingConfiguration(true);
    void (async () => {
      const next = modelValue(await api.model!.getConfiguration()); if (!active) return;
      if (next.revision !== configuration?.revision) {
        setConfiguration(next); setPreview(null); setError('');
        if (preview) await api.generation.discardPreview({ previewId: preview.previewId });
      }
    })().catch(cause => { if (active) setError(errorMessage(cause, 'AI 助手暂时无法完成这次操作，请稍后重试。')); }).finally(() => { if (active) setCheckingConfiguration(false); });
    return () => { active = false; setCheckingConfiguration(false); };
  }, [settingsOpen]);
  useEffect(() => {
    if (!job) return; let active = true; let timer: ReturnType<typeof setTimeout>;
    const poll = async () => { try {
      const next = modelValue(await api.generation.get({ jobId: job.jobId })); if (!active) return; setJob(next);
      if (next.state === 'completed' && next.candidateId) { const result = modelValue(await api.generation.getCandidate({ jobId: next.jobId })); if (active) { setCandidate(result); if (result.purpose) { purposeRef.current = result.purpose; setPurpose(result.purpose); } } }
      else if (['queued','running','persistencePending'].includes(next.state)) timer = setTimeout(() => void poll(), next.state === 'persistencePending' ? 1000 : 300);
    } catch (cause) { if (active) setError(errorMessage(cause, 'AI 助手暂时无法完成这次操作，请稍后重试。')); } };
    void poll(); return () => { active = false; clearTimeout(timer); };
  }, [job?.jobId, job?.state, adoptionVersion]);
  const running = job && ['queued','running'].includes(job.state), pending = job?.state === 'persistencePending';
  const inputError = generationInputError(purpose, markdown, task, selected?.length ?? 0);
  const inputHint = inputError && inputError !== 'GENERATION_TASK_REQUIRED' ? modelMessage(inputError) : null;
  const limitHint = markdown.length > 200000 ? '所选正文超过 200,000 字符，请减少选择。' : selected.length > 10 ? '一次最多发送 10 张图片，请减少选择。' : null;
  const visibleWarnings = (candidate?.warnings ?? []).filter(warning => !/^image_\d+:\s*.*(?:截图|图片)(?:只能|仅能)证明/.test(warning))
    .map(generationWarningMessage);
  const sendActions = <div className="generation-send-footer"><p className="generation-consent">仅发送预览中的文字、所选图片与内置规则，可能产生服务费用。生成后由你决定采用。</p>
    <div className="actions generation-send-action">{preview ?
      <button className="primary" disabled={busy || sourceStale} onClick={() => void run(async () => { const started = modelValue(await api.generation.start({ previewId: preview.previewId })); setJob(modelValue(await api.generation.get({ jobId: started.jobId }))); })}>发送并生成</button> :
      <button className="primary" disabled={busy || sourceStale || !configuration || Boolean(inputError) || Boolean(limitHint)} onClick={() => void run(prepare)}>预览发送内容</button>}</div></div>;
  const picker = <SourceSelection markdown={source.markdown} blocks={document.blocks} selected={blockIds} disabled={busy || Boolean(preview)} onChange={ids => { setBlockIds(ids); invalidatePreview(); }}
    onAll={() => { setBlockIds(document.blocks.map(block => block.id)); setImageChoices(Object.fromEntries(available.map(image => [image.asset.assetId, true]))); invalidatePreview(); }}
    onClear={() => { setBlockIds([]); setImageChoices({}); invalidatePreview(); }} />;
  return <aside className="generation-panel" aria-label="AI 助手">
    <header className="generation-heading"><div className="generation-heading-title"><Icon name="sparkles" /><h2>AI 助手</h2>{candidate && <span className="candidate-ready">待采用</span>}</div><div className="generation-header-actions">
      {candidate && job && <><IconButton icon="refresh" label="再次生成" disabled={busy} onClick={() => onBeforeAction(() => void run(restart))} /><ActionMenu label="候选操作" disabled={busy} items={[
        { label: '模型设置', onClick: onSettings },
        { label: '放弃候选', onClick: () => onBeforeAction(() => void run(async () => { modelValue(await api.generation.resolveCandidate({ jobId: job.jobId, action: 'discard' })); onClose(); })) },
      ]} /></>}
      {!candidate && <IconButton icon="settings" label="模型设置" disabled={busy} onClick={onSettings} />}
      <IconButton icon="close" label={running ? '后台继续' : '关闭'} title={running ? '关闭侧栏，后台继续生成' : '关闭 AI 助手'} disabled={busy} onClick={onClose} /></div></header>
    <div className="generation-panel-scroll">
    {sourceStale && <div className="generation-source-warning" role="alert">笔记已变化，请重新核对发送内容。{!sourceChanged && <button disabled={busy} onClick={() => void run(loadSource)}>更新内容</button>}</div>}
    {error && <p role="alert" className="form-error">{error}</p>}
    {!job && <><fieldset className="generation-purposes"><legend>本次用途</legend>{generationPurposeSchema.options.map(id => <label key={id} className={`generation-purpose-option${purpose === id ? ' is-selected' : ''}${id === 'screenshot' && !selected?.length ? ' is-disabled' : ''}`}>
      <input type="radio" name="generation-purpose" value={id} aria-label={generationPurposes[id].label} aria-describedby={`${taskHintId}-${id}`} checked={purpose === id} disabled={busy || id === 'screenshot' && !selected?.length} title={id === 'screenshot' && !selected.length ? '先选择一张图片' : generationPurposes[id].description} onChange={() => choosePurpose(id)} /><span><strong>{generationPurposes[id].label}</strong><span className="sr-only" id={`${taskHintId}-${id}`}>{generationPurposes[id].description}{id === 'screenshot' && !selected.length ? '（需要图片）' : ''}</span></span></label>)}<p className="generation-purpose-description">{generationPurposes[purpose].description}</p></fieldset>
      <label><span className="generation-task-label">你想让 AI 做什么{(purpose === 'answer' || purpose === 'writing') && <small className="generation-required">必填</small>}</span><input aria-label="你想让 AI 做什么" aria-describedby={inputHint ? taskHintId : undefined} required={purpose === 'answer' || purpose === 'writing'} placeholder={generationPurposes[purpose].placeholder} value={task} maxLength={10000} disabled={busy} onChange={event => editTask(event.target.value)} /></label>
      {inputHint && <p className="generation-input-hint" id={taskHintId}>{inputHint}</p>}
      <p className="generation-selection-summary" role="status">已选 {markdown.length.toLocaleString()} 字符 · {selected.length} 张图片{preview ? ` · ${(preview.requestBytes / 1024).toFixed(1)} KB 请求` : ''}</p>
      {limitHint && <p className="form-error" role="alert">{limitHint}</p>}
      {sourceTarget ? createPortal(picker, sourceTarget) : picker}
      {preview ? <section className="generation-approved" aria-label="发送内容确认"><h3>确认发送内容</h3><label>原文（只读）<textarea aria-label="待发送 Markdown" className="generation-markdown" value={preview.markdown} readOnly /></label>
        <div className="generation-images">{preview.images.map(image => <div key={image.imageId}><span>{image.imageId}</span><PreviewImage previewId={preview.previewId} imageId={image.imageId} /></div>)}</div>
        <button className="quiet" disabled={busy} onClick={invalidatePreview}>返回选择</button></section> : <section className="generation-source-images" aria-label="选择发送图片"><h3>图片素材</h3><div className="generation-images">{available.map(image => <label className="generation-image-choice" key={image.imageId}><input aria-label={`发送图片 ${image.imageId}`} type="checkbox" checked={selected.includes(image.asset.assetId)} disabled={busy} onChange={event => { setImageChoices(old => ({ ...old, [image.asset.assetId]: event.target.checked })); invalidatePreview(); }} /><span>{image.imageId}</span><SafeImage source={`../assets/${image.asset.assetId}.${image.asset.mime === 'image/png' ? 'png' : 'jpg'}`} alt={`可选图片 ${image.imageId}`} /></label>)}</div>
        </section>}
      {actionsTarget ? createPortal(sendActions, actionsTarget) : sendActions}
    </>}
    {job && <section aria-label="生成结果">{running ? <div className="generation-wait" role="status" aria-label="模型正在生成" aria-live="polite" aria-busy="true"><span className="generation-spinner" aria-hidden="true" /><strong>正在生成</strong><p>你可以继续记笔记，完成后再决定是否采用。</p>
      <button className="generation-cancel" disabled={busy} onClick={() => void run(async () => setJob(modelValue(await api.generation.cancel({ jobId: job.jobId }))))}>取消生成</button>
      <small>取消后，服务商仍可能继续处理并计费。</small></div> : !candidate && <p role="status">{pending ? '结果尚未保存在本地' : '本次任务已结束'}</p>}
      {job.errorCode && <p className="form-error">{modelMessage(job.errorCode)}</p>}
      {pending && <div className="actions"><button disabled={busy} onClick={() => void run(async () => setJob(modelValue(await api.generation.cancel({ jobId: job.jobId }))))}>放弃未保存结果</button><button className="primary" disabled={busy} onClick={() => void run(async () => setJob(modelValue(await api.generation.retryPersist({ jobId: job.jobId }))))}>仅重试本地保存</button></div>}
      {candidate && <>{candidate.quality !== 'valid' && <p className="form-error">部分内容或返回格式需要核对，请勿直接视为完整结果。</p>}
        {visibleWarnings.length > 0 && <ul>{visibleWarnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
        <CandidatePanel candidate={lastAdoption?.jobId === job.jobId ? { ...candidate, appliedBlockIds: lastAdoption.blockIds } : candidate} selectionResetVersion={lastAdoption?.jobId === job.jobId && lastAdoption.clearSelection ? adoptionVersion : undefined} jobId={job.jobId} currentMarkdown={currentMarkdown} disabled={busy || editingDisabled} onInsert={onInsert} onAppend={onAppend} onReplace={onReplace} onTitle={onTitle} onBeforeSelectionChange={onBeforeAction} actionsTarget={actionsTarget} placing={placementJobId === job.jobId} onCancelPlacement={onCancelPlacement} />
        {candidate.quality === 'invalid' && <button disabled={busy} onClick={() => void run(async () => { const latest = modelValue(await api.generation.latest({ draftId })); if (latest) { setCandidate(null); setJob(latest); } })}>返回最近可用结果</button>}</>}
      {!running && !pending && !candidate && <button disabled={busy} onClick={() => void run(restart)}>重新准备发送</button>}
    </section>}
    </div>
    <div className="generation-panel-footer" ref={setActionsTarget} hidden={Boolean(job && !candidate)} />
    {leave && <ConfirmDialog title="放弃本次选择？" confirmLabel="放弃选择" cancelLabel="继续选择" busy={busy} error="" tone="primary" onCancel={() => setLeave(null)} onConfirm={() => { const proceed = leave.proceed; setLeave(null); setBlockIds([]); setImageChoices({}); invalidatePreview(); proceed(); }}><p>所选内容尚未发送，离开后需要<strong>重新选择</strong>。</p></ConfirmDialog>}
  </aside>;
}
