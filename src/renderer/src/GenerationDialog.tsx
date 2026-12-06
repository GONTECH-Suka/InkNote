import { getLanguage, t } from '../../shared/i18n';
import { errorMessage, UserFacingError } from './user-feedback';
import { useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import type { GenerationCandidate, GenerationJob, GenerationPreview } from '../../shared/generation';
import type { PublicModelConfiguration } from '../../shared/model';
import { CandidatePanel, type CandidateInsertion, type MaterialCandidateActions } from './CandidatePanel';
import { generationWarningMessage, modelMessage, modelValue } from './model-messages';
import { ActionMenu } from './ActionMenu';
import { Icon, IconButton } from './Icon';
import { defaultGenerationPurpose, generationInputError, generationPurposes, generationPurposeSchema, type GenerationPurpose } from '../../shared/assistant';
import { sourceDocument } from '../../shared/composition';
import type { MaterialSelection } from '../../shared/material-organization';
import { SourceSelection } from './SourceSelection';
import { SafeImage } from './SafeImage';
import { ConfirmDialog } from './ConfirmDialog';
import { ErrorPopup } from './ErrorPopup';
import { MarkdownContent } from './MarkdownContent';
import { ImageViewer } from './ImageViewer';
import { useWorkspaceImages } from './workspace-images';

export interface GenerationDialogHandle { beforeLeave(proceed: () => void): void; hasSelection(): boolean }

function PreviewImage({ previewId, imageId, zoom }: { previewId: string; imageId: string; zoom?: { label: string; asset: GenerationPreview['images'][number]['asset'] } }) {
  const [url, setUrl] = useState(''), [error, setError] = useState('');
  const [expanded, setExpanded] = useState(false);
  useEffect(() => { let active = true; void window.inknote.runtime.getGenerationImageUrl?.({ previewId, imageId }).then(result => { if (active) { try { setUrl(modelValue(result).url); } catch (cause) { setError(errorMessage(cause, t('AI 助手暂时无法完成这次操作，请稍后重试'))); } } }).catch(() => { if (active) setError(t('发送图片不可读，请重新准备')); }); return () => { active = false; }; }, [previewId, imageId]);
  const frozen = useMemo(() => zoom && url ? { url, asset: zoom.asset } : undefined, [url, zoom?.asset]);
  if (!url) return <span role={error ? 'alert' : 'status'}>{error || t('正在读取发送图片…')}</span>;
  const thumbnail = <img src={url} alt={t('发送图片 {{1}}', { 1: imageId })} />;
  if (!zoom || !frozen) return thumbnail;
  return <>
    <button type="button" className="material-preview-zoom" title={t('放大核对发送图片')} aria-label={t('放大{{1}}', { 1: zoom.label })}
      onClick={() => setExpanded(true)}>{thumbnail}<span className="material-preview-zoom-icon"><Icon name="search" /></span></button>
    {expanded && <ImageViewer frozen={frozen} alt={zoom.label} onClose={() => setExpanded(false)} />}
  </>;
}
function MaterialSourceReview({ preview }: { preview: GenerationPreview }) {
  const assets = new Map(preview.images.map(image => [image.imageId, image.asset]));
  return <div className="material-source-review">{preview.materialGroups?.map(group => {
    const number = /^素材 (\d+)$/.exec(group.label)?.[1];
    const label = number ? t('素材 {{1}}', { 1: number }) : group.label;
    return <article className="material-source-card" key={group.label}>
      <h4>{label}{!group.imageIds.length && t(' · 图片未发送')}</h4>
      <div className={`material-source-card-body${group.imageIds.length && group.markdown ? ' with-image' : ''}`}>
        {group.imageIds.length > 0 && <div className="material-source-thumbnails">{group.imageIds.map(imageId => {
          const asset = assets.get(imageId);
          return <PreviewImage key={imageId} previewId={preview.previewId} imageId={imageId} zoom={asset ? { label, asset } : undefined} />;
        })}</div>}
        {group.markdown && <div className="material-source-copy"><MarkdownContent markdown={group.markdown} /></div>}
      </div>
    </article>;
  })}</div>;
}
export function GenerationDialog({ ref, sourceTarget, onInputLockChange, draftId, expectedDraftSeq, initialMarkdown, currentMarkdown, onClose, onAppend, onInsert, onReplace, onTitle, onPrepare, adoptionVersion, lastAdoption, editingDisabled, onSettings, onBeforeAction, placementJobId, onCancelPlacement, settingsOpen = false, sourceChanged = false, materialActions, onPause, showFeedback = true }: {
  ref?: Ref<GenerationDialogHandle>; sourceTarget?: HTMLElement | null; onInputLockChange?(locked: boolean): void;
  draftId: string; expectedDraftSeq: number; initialMarkdown: string; onClose(): void; onAppend(input: CandidateInsertion): void; onSettings(): void;
  onInsert(input: CandidateInsertion): void; onTitle(title: string, jobId: string): void;
  onReplace(input: CandidateInsertion): void;
  onPrepare(): Promise<{ seq: number; markdown: string }>; adoptionVersion: number; editingDisabled: boolean; currentMarkdown: string;
  lastAdoption: { jobId: string; blockIds: string[]; clearSelection?: boolean } | null;
  onBeforeAction(action: () => void): void;
  placementJobId?: string; onCancelPlacement(): void;
  settingsOpen?: boolean; sourceChanged?: boolean; showFeedback?: boolean;
  materialActions?: MaterialCandidateActions;
  onPause?(selection?: MaterialSelection): void;
}) {
  const api = window.inknote;
  const [configuration, setConfiguration] = useState<PublicModelConfiguration | null>(null), [preview, setPreview] = useState<GenerationPreview | null>(null);
  const [source, setSource] = useState({ markdown: initialMarkdown, seq: expectedDraftSeq }), [task, setTask] = useState('');
  const [purpose, setPurpose] = useState<GenerationPurpose>(materialActions ? 'screenshot' : 'writing'), purposeRef = useRef<GenerationPurpose | null>(materialActions ? 'screenshot' : null);
  const taskHintId = useId();
  const [available, setAvailable] = useState<GenerationPreview['images']>([]), [blockIds, setBlockIds] = useState<string[]>([]), [imageChoices, setImageChoices] = useState<Record<string, boolean>>({});
  const resolveImage = useWorkspaceImages(api, draftId, source.markdown, !materialActions);
  const document = useMemo(() => sourceDocument(source.markdown, resolveImage), [source.markdown, resolveImage]);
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
  async function loadSource(config?: PublicModelConfiguration, taskText = '') {
    const fresh = await onPrepare(), draft = modelValue(await api.drafts.get({ draftId }));
    const images = await Promise.all(draft.selectedAssetIds.map(async (assetId, index) => ({ imageId: `image_${index + 1}`, asset: modelValue(await api.images.inspect({ assetId })) })));
    if (!mounted.current) return;
    const saved = materialActions ? draft.materialSelection : undefined;
    const blocks = saved?.blockIds ?? (materialActions ? sourceDocument(fresh.markdown).blocks.map(block => block.id) : []);
    const chosenAssets = saved?.assetIds.filter(id => draft.selectedAssetIds.includes(id)) ?? draft.selectedAssetIds;
    setSource({ seq: fresh.seq, markdown: fresh.markdown }); setAvailable(images); setBlockIds(blocks);
    setImageChoices(saved ? Object.fromEntries(draft.selectedAssetIds.map(id => [id, chosenAssets.includes(id)])) : {}); invalidatePreview();
    if (saved) setTask(saved.taskText);
    if (materialActions && config?.tokenConfigured && chosenAssets.length) await freezePreview(config, fresh.seq, 'screenshot', blocks, chosenAssets, saved?.taskText ?? taskText);
  }
  async function freezePreview(config: PublicModelConfiguration, seq: number, chosen: GenerationPurpose, selectedBlocks: string[], selectedImages: string[], taskText: string) {
    const snapshot = modelValue(await api.generation.prepare({ draftId, expectedDraftSeq: seq, configRevision: config.revision, purpose: chosen,
      selectedBlockIds: selectedBlocks, assetIds: selectedImages, taskText }));
    if (!mounted.current) { await api.generation.discardPreview({ previewId: snapshot.previewId }); return; }
    lastPreview.current = snapshot.previewId; setPreview(snapshot);
  }
  async function prepare() {
    const config = modelValue(await api.model!.getConfiguration()); setConfiguration(config);
    const chosen = purposeRef.current ?? purpose;
    const validation = generationInputError(chosen, markdown, task, selected.length);
    if (validation) throw new UserFacingError(modelMessage(validation));
    await freezePreview(config, source.seq, chosen, blockIds, selected, task);
  }
  async function restart() {
    purposeRef.current = materialActions ? 'screenshot' : null;
    setPurpose(materialActions ? 'screenshot' : 'writing'); setJob(null); setCandidate(null);
    if (materialActions && available.length) await prepare();
    else await loadSource(configuration ?? undefined, task);
  }
  async function run(action: () => Promise<void>) { if (busy) return; setBusy(true); setError(''); try { await action(); } catch (cause) { setError(errorMessage(cause, t('AI 助手暂时无法完成这次操作，请稍后重试'))); } finally { setBusy(false); } }
  useEffect(() => {
    let active = true; mounted.current = true;
    void (async () => { try {
      if (!api.model) throw new UserFacingError(t('请先打开模型设置')); const config = modelValue(await api.model.getConfiguration()); if (!active) return; setConfiguration(config);
      const latest = modelValue(await api.generation.latest({ draftId })); if (!active) return;
      if (latest && (latest.resultAvailable || ['queued','running','interrupted','persistencePending'].includes(latest.state))) setJob(latest); else await loadSource(config);
    } catch (cause) { if (active) setError(errorMessage(cause, t('AI 助手暂时无法完成这次操作，请稍后重试'))); } finally { if (active) setBusy(false); } })();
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
    })().catch(cause => { if (active) setError(errorMessage(cause, t('AI 助手暂时无法完成这次操作，请稍后重试'))); }).finally(() => { if (active) setCheckingConfiguration(false); });
    return () => { active = false; setCheckingConfiguration(false); };
  }, [settingsOpen]);
  useEffect(() => {
    if (!job) return; let active = true; let timer: ReturnType<typeof setTimeout>;
    const poll = async () => { try {
      const next = modelValue(await api.generation.get({ jobId: job.jobId })); if (!active) return; setJob(next);
      if (next.state === 'completed' && next.candidateId) { const result = modelValue(await api.generation.getCandidate({ jobId: next.jobId })); if (active) { setCandidate(result); if (result.purpose) { purposeRef.current = result.purpose; setPurpose(result.purpose); } } }
      else if (['queued','running','persistencePending'].includes(next.state)) timer = setTimeout(() => void poll(), next.state === 'persistencePending' ? 1000 : 300);
    } catch (cause) { if (active) setError(errorMessage(cause, t('AI 助手暂时无法完成这次操作，请稍后重试'))); } };
    void poll(); return () => { active = false; clearTimeout(timer); };
  }, [job?.jobId, job?.state, adoptionVersion]);
  const running = job && ['queued','running'].includes(job.state), pending = job?.state === 'persistencePending';
  const inputError = generationInputError(purpose, markdown, task, selected?.length ?? 0);
  const inputHint = inputError && inputError !== 'GENERATION_TASK_REQUIRED' ? modelMessage(inputError) : null;
  const limitHint = markdown.length > 200000 ? t('所选正文超过 200,000 字符，请减少选择') : selected.length > 10 ? t('一次最多发送 10 张图片，请减少选择') : null;
  const visibleWarnings = (candidate?.warnings ?? []).filter(warning => !/^image_\d+:\s*.*(?:截图|图片)(?:只能|仅能)证明/.test(warning));
  const imageWarning = visibleWarnings.find(item => item.startsWith('image_'));
  const firstWarning = imageWarning ?? visibleWarnings[0];
  const incompleteOutput = imageWarning && candidate?.warnings.includes('MODEL_OUTPUT_INCOMPLETE') ? t('，回答可能未生成完') : '';
  const remainingWarnings = visibleWarnings.length - (incompleteOutput ? 2 : 1);
  const warning = candidate && candidate.quality !== 'valid'
    ? (firstWarning ? generationWarningMessage(firstWarning) : t('部分生成内容需核对')) + incompleteOutput + (remainingWarnings > 0 ? t('，另有 {{1}} 项需核对', { 1: remainingWarnings }) : '') : '';
  const failure = error || (job?.errorCode ? modelMessage(job.errorCode) : !job ? limitHint : '') || '';
  const sendActions = <div className={`generation-send-footer${materialActions ? ' material-send-footer' : ''}`}><p className="generation-consent">{t('发送所选资料和内置规则，可能计费')}</p>
    <div className="actions generation-send-action">{preview ?
      <button className="primary" disabled={busy || sourceStale} onClick={() => void run(async () => { const started = modelValue(await api.generation.start({ previewId: preview.previewId })); setJob(modelValue(await api.generation.get({ jobId: started.jobId }))); })}>{t('发送并生成')}</button> :
      <button className="primary" disabled={busy || sourceStale || !configuration || Boolean(inputError) || Boolean(limitHint)} onClick={() => void run(prepare)}>{t('预览发送内容')}</button>}</div></div>;
  const picker = <SourceSelection markdown={source.markdown} blocks={document.blocks} resolve={resolveImage} selected={blockIds} disabled={busy || Boolean(preview)} onChange={ids => { setBlockIds(ids); invalidatePreview(); }}
    onAll={() => { setBlockIds(document.blocks.map(block => block.id)); setImageChoices(Object.fromEntries(available.map(image => [image.asset.assetId, true]))); invalidatePreview(); }}
    onClear={() => { setBlockIds([]); setImageChoices({}); invalidatePreview(); }} />;
  const taskField = <label><span className="generation-task-label">{t('你想让 AI 做什么')}{(purpose === 'answer' || purpose === 'writing') && <small className="generation-required">{t('必填')}</small>}</span><input aria-label={t('你想让 AI 做什么')} aria-describedby={inputHint ? taskHintId : undefined} required={purpose === 'answer' || purpose === 'writing'} placeholder={t(generationPurposes[purpose].placeholder)} value={task} maxLength={10000} disabled={busy} onChange={event => editTask(event.target.value)} /></label>;
  return <aside className="generation-panel" aria-label={materialActions ? t('素材整理') : t('AI 助手')}>
    <header className="generation-heading"><div className="generation-heading-title"><Icon name="sparkles" /><h2>{materialActions ? t('整理素材') : t('AI 助手')}</h2>{candidate && <span className="candidate-ready">{t('待采用')}</span>}</div><div className="generation-header-actions">
      {candidate && job && <><IconButton icon="refresh" label={t('再次生成')} disabled={busy} onClick={() => onBeforeAction(() => void run(restart))} /><ActionMenu label={t('候选操作')} disabled={busy} items={[
        { label: t('模型设置'), onClick: onSettings },
        { label: t('放弃候选'), onClick: materialActions ? onClose : () => onBeforeAction(() => void run(async () => { modelValue(await api.generation.resolveCandidate({ jobId: job.jobId, action: 'discard' })); onClose(); })) },
      ]} /></>}
      {!candidate && <IconButton icon="settings" label={t('模型设置')} disabled={busy} onClick={onSettings} />}
      {onPause && <button className="quiet" disabled={busy || editingDisabled} onClick={() => onPause(job ? undefined : { blockIds, assetIds: selected, taskText: task })}>{t('稍后继续')}</button>}
      <IconButton icon="close" label={materialActions ? t('关闭素材整理') : running ? t('后台继续') : t('关闭')} title={materialActions ? t('关闭素材整理') : running ? t('关闭侧栏，后台继续生成') : t('关闭 AI 助手')} disabled={busy} onClick={onClose} /></div></header>
    <div className="generation-panel-scroll">
    {sourceStale && <div className="generation-source-warning" role="alert">{t('笔记已变化，请重新核对发送内容')}{!sourceChanged && <button disabled={busy} onClick={() => void run(loadSource)}>{t('更新内容')}</button>}</div>}
    <ErrorPopup enabled={showFeedback && !settingsOpen && !leave} message={failure || warning} title={!failure && warning ? t('请核对生成结果') : undefined} onDismiss={() => { if (error) setError(''); }} />
    {!job && <>{!materialActions && <fieldset className="generation-purposes"><legend>{t('本次用途')}</legend>{generationPurposeSchema.options.map(id => <label key={id} className={`generation-purpose-option${purpose === id ? ' is-selected' : ''}${id === 'screenshot' && !selected?.length ? ' is-disabled' : ''}`}>
      <input type="radio" name="generation-purpose" value={id} aria-label={t(generationPurposes[id].label)} aria-describedby={`${taskHintId}-${id}`} checked={purpose === id} disabled={busy || id === 'screenshot' && !selected?.length} title={id === 'screenshot' && !selected.length ? t('先选择一张图片') : t(generationPurposes[id].description)} onChange={() => choosePurpose(id)} /><span><strong>{t(generationPurposes[id].label)}</strong><span className="sr-only" id={`${taskHintId}-${id}`}>{t(generationPurposes[id].description)}{id === 'screenshot' && !selected.length ? t('（需要图片）') : ''}</span></span></label>)}<p className="generation-purpose-description">{t(generationPurposes[purpose].description)}</p></fieldset>}
      {materialActions ? <details className="material-organization-task"><summary>{t('补充整理要求')}</summary>{taskField}</details> : taskField}
      {inputHint && <p className="generation-input-hint" id={taskHintId}>{inputHint}</p>}
      {(!materialActions || !preview) && <p className="generation-selection-summary" role="status">{t('已选 ')}{markdown.length.toLocaleString(getLanguage())}{t(' 字符 · ')}{selected.length}{t(' 张图片')}{preview ? t(' · {{1}} KB 请求', { 1: (preview.requestBytes / 1024).toFixed(1) }) : ''}</p>}
      {materialActions && preview ? null : sourceTarget ? createPortal(picker, sourceTarget) : picker}
      {preview ? <section className="generation-approved" aria-label={t('发送内容确认')}>
        {materialActions ? <header className="material-review-heading"><div className="material-review-title"><h3>{t('确认发送内容')}</h3><span role="status">{preview.images.length}{t(' 张图片')}</span></div><button className="quiet" disabled={busy} onClick={invalidatePreview}>{t('返回选择')}</button></header> : <h3>{t('确认发送内容')}</h3>}{materialActions ? <>
        <MaterialSourceReview preview={preview} />
        <details className="material-source-raw"><summary>{t('查看发送原文')}</summary><label>{t('原文（只读）')}<textarea aria-label={t('待发送 Markdown')} className="generation-markdown" value={preview.markdown} readOnly /></label></details>
      </> : <><label>{t('原文（只读）')}<textarea aria-label={t('待发送 Markdown')} className="generation-markdown" value={preview.markdown} readOnly /></label>
        <div className="generation-images">{preview.images.map(image => <div key={image.imageId}><span>{image.imageId}</span><PreviewImage previewId={preview.previewId} imageId={image.imageId} /></div>)}</div></>}
        {!materialActions && <button className="quiet" disabled={busy} onClick={invalidatePreview}>{t('返回选择')}</button>}</section> : <section className="generation-source-images" aria-label={t('选择发送图片')}><h3>{t('图片素材')}</h3><div className="generation-images">{available.map(image => <label className="generation-image-choice" key={image.imageId}><input aria-label={t('发送图片 {{1}}', { 1: image.imageId })} type="checkbox" checked={selected.includes(image.asset.assetId)} disabled={busy} onChange={event => { setImageChoices(old => ({ ...old, [image.asset.assetId]: event.target.checked })); invalidatePreview(); }} /><span>{image.imageId}</span><SafeImage source={`../assets/${image.asset.assetId}.${image.asset.mime === 'image/png' ? 'png' : 'jpg'}`} alt={t('可选图片 {{1}}', { 1: image.imageId })} /></label>)}</div>
        </section>}
      {actionsTarget ? createPortal(sendActions, actionsTarget) : sendActions}
    </>}
    {job && <section aria-label={t('生成结果')}>{running ? <div className="generation-wait" role="status" aria-label={t('模型正在生成')} aria-live="polite" aria-busy="true"><span className="generation-spinner" aria-hidden="true" /><strong>{t('正在生成')}</strong>
      <button className="generation-cancel" disabled={busy} onClick={() => void run(async () => setJob(modelValue(await api.generation.cancel({ jobId: job.jobId }))))}>{t('取消生成')}</button>
      <small>{t('取消等待后，模型服务仍可能计费')}</small></div> : !candidate && <p role="status">{pending ? t('结果尚未保存在本地') : t('本次任务已结束')}</p>}
      {pending && <div className="actions"><button disabled={busy} onClick={() => void run(async () => setJob(modelValue(await api.generation.cancel({ jobId: job.jobId }))))}>{t('放弃未保存结果')}</button><button className="primary" disabled={busy} onClick={() => void run(async () => setJob(modelValue(await api.generation.retryPersist({ jobId: job.jobId }))))}>{t('仅重试本地保存')}</button></div>}
      {candidate && <>
        <CandidatePanel candidate={lastAdoption?.jobId === job.jobId ? { ...candidate, appliedBlockIds: lastAdoption.blockIds } : candidate} selectionResetVersion={lastAdoption?.jobId === job.jobId && lastAdoption.clearSelection ? adoptionVersion : undefined} jobId={job.jobId} currentMarkdown={currentMarkdown} disabled={busy || editingDisabled} onInsert={onInsert} onAppend={onAppend} onReplace={onReplace} onTitle={onTitle} onBeforeSelectionChange={onBeforeAction} actionsTarget={actionsTarget} placing={placementJobId === job.jobId} onCancelPlacement={onCancelPlacement} materialActions={materialActions} />
        {candidate.quality === 'invalid' && <button disabled={busy} onClick={() => void run(async () => { const latest = modelValue(await api.generation.latest({ draftId })); if (latest) { setCandidate(null); setJob(latest); } })}>{t('返回最近可用结果')}</button>}</>}
      {!running && !pending && !candidate && <button disabled={busy} onClick={() => void run(restart)}>{t('重新准备发送')}</button>}
    </section>}
    </div>
    <div className="generation-panel-footer" ref={setActionsTarget} hidden={Boolean(job && !candidate)} />
    {leave && <ConfirmDialog title={t('放弃本次选择？')} confirmLabel={t('放弃选择')} cancelLabel={t('继续选择')} busy={busy} error="" tone="primary" onCancel={() => setLeave(null)} onConfirm={() => { const proceed = leave.proceed; setLeave(null); setBlockIds([]); setImageChoices({}); invalidatePreview(); proceed(); }}><p>{t('所选内容尚未发送，离开后需要')}<strong>{t('重新选择')}</strong></p></ConfirmDialog>}
  </aside>;
}
