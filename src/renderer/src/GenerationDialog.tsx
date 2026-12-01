import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { GenerationCandidate, GenerationJob, GenerationPreview } from '../../shared/generation';
import type { PublicModelConfiguration } from '../../shared/model';
import { CandidatePanel, type CandidateInsertion } from './CandidatePanel';
import { modelMessage, modelValue } from './model-messages';
import { ActionMenu } from './ActionMenu';
import { Icon, IconButton } from './Icon';

function PreviewImage({ previewId, imageId }: { previewId: string; imageId: string }) {
  const [url, setUrl] = useState(''), [error, setError] = useState('');
  useEffect(() => { let active = true; void window.inknote.runtime.getGenerationImageUrl?.({ previewId, imageId }).then(result => { if (active) { try { setUrl(modelValue(result).url); } catch (cause) { setError((cause as Error).message); } } }).catch(() => { if (active) setError('发送图片不可读，请重新准备。'); }); return () => { active = false; }; }, [previewId, imageId]);
  return url ? <img src={url} alt={`发送图片 ${imageId}`} /> : <span>{error || '正在读取发送图片…'}</span>;
}
export function GenerationDialog({ draftId, expectedDraftSeq, initialMarkdown, currentMarkdown, onClose, onAppend, onInsert, onReplace, onTitle, onPrepare, adoptionVersion, lastAdoption, editingDisabled, onSettings, onBeforeAction, placementJobId, onCancelPlacement, settingsOpen = false }: {
  draftId: string; expectedDraftSeq: number; initialMarkdown: string; onClose(): void; onAppend(input: CandidateInsertion): void; onSettings(): void;
  onInsert(input: CandidateInsertion): void; onTitle(title: string, jobId: string): void;
  onReplace(input: CandidateInsertion): void;
  onPrepare(): Promise<{ seq: number; markdown: string }>; adoptionVersion: number; editingDisabled: boolean; currentMarkdown: string;
  lastAdoption: { jobId: string; blockIds: string[] } | null;
  onBeforeAction(action: () => void): void;
  placementJobId?: string; onCancelPlacement(): void;
  settingsOpen?: boolean;
}) {
  const api = window.inknote;
  const [configuration, setConfiguration] = useState<PublicModelConfiguration | null>(null), [preview, setPreview] = useState<GenerationPreview | null>(null);
  const [markdown, setMarkdown] = useState(initialMarkdown), [task, setTask] = useState(''), [analysis, setAnalysis] = useState(false);
  const [available, setAvailable] = useState<GenerationPreview['images']>([]), [selected, setSelected] = useState<string[] | undefined>();
  const [job, setJob] = useState<GenerationJob | null>(null), [candidate, setCandidate] = useState<GenerationCandidate | null>(null);
  const [actionBusy, setBusy] = useState(true), [error, setError] = useState('');
  const [checkingConfiguration, setCheckingConfiguration] = useState(false);
  const busy = actionBusy || checkingConfiguration;
  const [previewStale, setPreviewStale] = useState(false);
  const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null);
  const lastPreview = useRef<string | null>(null);
  const previousSettingsOpen = useRef(settingsOpen);
  function editTask(value: string) {
    setTask(value); setPreviewStale(true);
    if (preview) {
      const previewId = preview.previewId; setPreview(null);
      void api.generation.discardPreview({ previewId }).catch(() => {});
    }
  }
  async function prepare(first = false) {
    const config = modelValue(await api.model!.getConfiguration()); setConfiguration(config);
    const fresh = first ? await onPrepare() : { seq: modelValue(await api.drafts.get({ draftId })).editSeq ?? expectedDraftSeq, markdown: initialMarkdown };
    const snapshot = modelValue(await api.generation.prepare({ draftId, expectedDraftSeq: fresh.seq, configRevision: config.revision, approvedMarkdown: first ? fresh.markdown : markdown, ...(!first && selected ? { assetIds: selected } : {}), taskText: task, analysisEnabled: analysis }));
    lastPreview.current = snapshot.previewId; setPreview(snapshot); setPreviewStale(false); setMarkdown(snapshot.markdown);
    if (first || !available.length) { setAvailable(snapshot.images); setSelected(snapshot.images.map(item => item.asset.assetId)); }
  }
  async function run(action: () => Promise<void>) { if (busy) return; setBusy(true); setError(''); try { await action(); } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); } }
  useEffect(() => {
    let active = true;
    void (async () => { try {
      if (!api.model) throw Error('请先打开模型设置。'); const config = modelValue(await api.model.getConfiguration()); if (!active) return; setConfiguration(config);
      const latest = modelValue(await api.generation.latest({ draftId })); if (!active) return;
      if (latest && (latest.resultAvailable || ['queued','running','interrupted'].includes(latest.state))) setJob(latest); else await prepare(true);
    } catch (cause) { if (active) setError((cause as Error).message); } finally { if (active) setBusy(false); } })();
    return () => { active = false; if (lastPreview.current) void api.generation.discardPreview({ previewId: lastPreview.current }); };
  }, []);
  useEffect(() => {
    const returned = previousSettingsOpen.current && !settingsOpen; previousSettingsOpen.current = settingsOpen;
    if (!returned || job || !api.model) return;
    let active = true; setCheckingConfiguration(true);
    void (async () => {
      const next = modelValue(await api.model!.getConfiguration()); if (!active) return;
      if (next.revision !== configuration?.revision) {
        setConfiguration(next); setPreview(null); setPreviewStale(true); setError('');
        if (preview) await api.generation.discardPreview({ previewId: preview.previewId });
      }
    })().catch(cause => { if (active) setError((cause as Error).message); }).finally(() => { if (active) setCheckingConfiguration(false); });
    return () => { active = false; setCheckingConfiguration(false); };
  }, [settingsOpen]);
  useEffect(() => {
    if (!job) return; let active = true; let timer: ReturnType<typeof setTimeout>;
    const poll = async () => { try {
      const next = modelValue(await api.generation.get({ jobId: job.jobId })); if (!active) return; setJob(next);
      if (next.state === 'completed' && next.candidateId) { const result = modelValue(await api.generation.getCandidate({ jobId: next.jobId })); if (active) setCandidate(result); }
      else if (['queued','running','persistencePending'].includes(next.state)) timer = setTimeout(() => void poll(), next.state === 'persistencePending' ? 1000 : 300);
    } catch (cause) { if (active) setError((cause as Error).message); } };
    void poll(); return () => { active = false; clearTimeout(timer); };
  }, [job?.jobId, job?.state, adoptionVersion]);
  const running = job && ['queued','running'].includes(job.state), pending = job?.state === 'persistencePending';
  const sendActions = <div className="generation-send-footer"><p className="generation-consent">仅发送批准的 Markdown、内置模板和所选图片，可能产生服务费用。生成后由你决定采用。</p>
    <div className="actions generation-send-action">{preview ?
      <button className="primary" disabled={busy} onClick={() => void run(async () => { const started = modelValue(await api.generation.start({ previewId: preview.previewId })); setJob(modelValue(await api.generation.get({ jobId: started.jobId }))); })}>发送并生成</button> :
      <button className="primary" disabled={busy || !configuration || selected?.length === 0} onClick={() => void run(async () => prepare())}>更新发送预览</button>}</div></div>;
  return <aside className="generation-panel" aria-label="AI 整理">
    <header className="generation-heading"><div className="generation-heading-title"><Icon name="sparkles" /><h2>AI 整理</h2>{candidate && <span className="candidate-ready">待采用</span>}</div><div className="generation-header-actions">
      {candidate && job && <><IconButton icon="refresh" label="再次整理" disabled={busy} onClick={() => onBeforeAction(() => void run(async () => { setJob(null); setCandidate(null); await prepare(true); }))} /><ActionMenu label="候选操作" disabled={busy} items={[
        { label: '模型设置', onClick: onSettings },
        { label: '放弃候选', onClick: () => onBeforeAction(() => void run(async () => { modelValue(await api.generation.resolveCandidate({ jobId: job.jobId, action: 'discard' })); onClose(); })) },
      ]} /></>}
      {!candidate && <IconButton icon="settings" label="模型设置" disabled={busy} onClick={onSettings} />}
      <IconButton icon="close" label={running ? '后台继续' : '关闭'} title={running ? '关闭侧栏，后台继续整理' : '关闭 AI 整理'} disabled={busy} onClick={onClose} /></div></header>
    <div className="generation-panel-scroll">
    {!candidate && configuration && <p className="model-destination">发送至 {configuration.baseURL || '尚未配置'} · {configuration.model || '未选模型'}{configuration.baseURL.startsWith('http:') ? ' · HTTP 未加密传输' : ''}</p>}
    {error && <p role="alert" className="form-error">{error}</p>}
    {!job && <><label>本次要求<input aria-label="本次整理要求" placeholder="例如：重点解释圈画与箭头的关系" value={task} maxLength={10000} disabled={busy} onChange={event => editTask(event.target.value)} /></label>
      {previewStale && <p className="settings-help" role="status">内容或模型已更改，请更新发送预览。</p>}
      <details className="generation-send-details"><summary>发送内容<span>{preview ? `${preview.images.length} 张图片 · ${(preview.requestBytes / 1024).toFixed(1)} KB` : 'Markdown 与图片'}</span></summary>
      <label>待发送 Markdown<textarea aria-label="待发送 Markdown" className="generation-markdown" value={markdown} maxLength={200000} readOnly={Boolean(preview)} disabled={busy} onChange={event => setMarkdown(event.target.value)} /></label>
      <div className="generation-images">{available.map(image => <div key={image.imageId}><label><input type="checkbox" checked={selected?.includes(image.asset.assetId) ?? true} disabled={busy || Boolean(preview)} onChange={event => setSelected(old => event.target.checked ? [...(old ?? []), image.asset.assetId] : (old ?? []).filter(id => id !== image.asset.assetId))} />{image.imageId} · {image.asset.width}×{image.asset.height}</label>
        {preview && preview.images.some(item => item.imageId === image.imageId) && <PreviewImage previewId={preview.previewId} imageId={image.imageId} />}</div>)}</div>
      <button className="quiet" disabled={busy || !preview} onClick={() => void run(async () => { await api.generation.discardPreview({ previewId: preview!.previewId }); setPreview(null); })}>修改发送内容</button></details>
      <details className="generation-options"><summary>整理选项与规则</summary><label className="generation-analysis"><input type="checkbox" checked={analysis} disabled={busy || Boolean(preview)} onChange={event => setAnalysis(event.target.checked)} />添加独立的 AI 延伸分析</label>
      {preview && <p className="settings-help">先在“发送内容”中选择“修改发送内容”，再调整选项。</p>}
      <details><summary>输出 Markdown 模板（开发者内置）</summary><pre aria-label="输出 Markdown 模板">{preview?.template || '按来源摘要与用户问题组织笔记，图片由应用关联。'}</pre></details>
      <details><summary>固定整理规则</summary><pre>{preview?.rules || '更新发送预览后可查看本次完整规则。'}</pre></details></details>
      {actionsTarget ? createPortal(sendActions, actionsTarget) : sendActions}
    </>}
    {job && <section aria-label="生成结果">{running ? <div className="generation-wait" role="status" aria-label="模型正在整理" aria-live="polite" aria-busy="true"><span className="generation-spinner" aria-hidden="true" /><strong>正在整理笔记</strong><p>你可以继续记笔记，完成后再决定是否采用。</p>
      <button className="generation-cancel" disabled={busy} onClick={() => void run(async () => setJob(modelValue(await api.generation.cancel({ jobId: job.jobId }))))}>取消生成</button>
      <small>取消后，服务商仍可能继续处理并计费。</small></div> : !candidate && <p role="status">{pending ? '结果尚未保存在本地' : '本次任务已结束'}</p>}
      {job.errorCode && <p className="form-error">{modelMessage(job.errorCode)}</p>}
      {pending && <div className="actions"><button disabled={busy} onClick={() => void run(async () => setJob(modelValue(await api.generation.cancel({ jobId: job.jobId }))))}>放弃未保存结果</button><button className="primary" disabled={busy} onClick={() => void run(async () => setJob(modelValue(await api.generation.retryPersist({ jobId: job.jobId }))))}>仅重试本地保存</button></div>}
      {candidate && <>{candidate.quality !== 'valid' && <p className="form-error">部分内容或返回格式需要核对，请勿直接视为完整结果。</p>}{candidate.warnings.length > 0 && <ul>{candidate.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
        <CandidatePanel candidate={lastAdoption?.jobId === job.jobId ? { ...candidate, appliedBlockIds: lastAdoption.blockIds } : candidate} jobId={job.jobId} currentMarkdown={currentMarkdown} disabled={busy || editingDisabled} onInsert={onInsert} onAppend={onAppend} onReplace={onReplace} onTitle={onTitle} onBeforeSelectionChange={onBeforeAction} actionsTarget={actionsTarget} placing={placementJobId === job.jobId} onCancelPlacement={onCancelPlacement} />
        <details className="generation-context"><summary>本次结果信息</summary><p>基于发送时的内容，由 {configuration?.model || '配置的模型'} 整理。服务：{configuration?.baseURL}。模型内容仍需核对。</p></details>
        {candidate.quality === 'invalid' && <button disabled={busy} onClick={() => void run(async () => { const latest = modelValue(await api.generation.latest({ draftId })); if (latest) { setCandidate(null); setJob(latest); } })}>返回最近可用结果</button>}</>}
      {!running && !pending && !candidate && <button disabled={busy} onClick={() => void run(async () => { setJob(null); setCandidate(null); if (configuration) await prepare(true); })}>重新准备发送</button>}
    </section>}
    </div>
    <div className="generation-panel-footer" ref={setActionsTarget} hidden={Boolean(job && !candidate)} />
  </aside>;
}
