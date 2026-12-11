import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ModelError, type ModelRuntime } from '../../shared/model';
import type { DraftSnapshot } from '../../shared/contracts';
import type { GenerationCandidate, GenerationJob, GenerationPrepare, GenerationPreview, GenerationState } from '../../shared/generation';
import type { LibraryFiles } from '../storage/files';
import { hash } from '../storage/files';
import { BusinessError } from '../errors';
import type { createImages } from '../images';
import { createModelTransport, modelPayload, type ApprovedModelRequest } from './transport';
import { MATERIAL_PROMPT, purposePrompt } from './prompts';
import { defaultGenerationPurpose, generationInputError, generationPurposeSchema } from '../../shared/assistant';
import { candidateBlocks, flattenBlocks, insertMarkdown, nestMarkdownHeadings, replaceTitle, sourceDocument } from '../../shared/composition';
import { localAssetPath, markdownImages, markdownTitle, relativeAssetUrl } from '../../shared/markdown';
import { approveMaterialGroups, materialRequestMarkdown } from '../../shared/material-organization';
import { assetExtension, maxImageBytes } from '../../shared/images';

interface JobRow { id: string; preview_id: string; owner: string; draft_id: string | null; context_epoch: number; source_draft_seq: number; state: GenerationState; candidate_id: string; candidate_ref: string | null; error_code: string | null; test_kind: 'text' | 'vision' | null; test_result: 'success' | 'needsReview' | 'failed' | null }
interface Preview { externalRevision?: string; view: GenerationPreview; owner: string; contextEpoch: number; sourceDraftSeq: number; sourceContentHash: string; assetIds: string[]; requestMarkdown: string; refs: { imageId: string; ref: string; hash: string; mime: string }[] }
interface StoredCandidate extends GenerationCandidate { sourceContentHash?: string }
const contentHash = (draft: DraftSnapshot) => hash(Buffer.from(JSON.stringify([draft.bodyMarkdown, draft.attachmentAssetIds])));
type ModelResponse = Awaited<ReturnType<ReturnType<typeof createModelTransport>['generate']>>;
const outputSchema = z.object({ title: z.string().min(1).max(300), sourceMarkdown: z.string().min(1).max(100000),
  imageReports: z.array(z.object({ imageId: z.string().max(100), state: z.enum(['readable', 'uncertain', 'unreadable']), warning: z.string().max(3000) })).max(20) });
const materialOutputSchema = outputSchema.extend({ sourceMarkdown: z.string().max(100000).default(''),
  materialSections: z.array(z.object({ label: z.string().max(100), markdown: z.string().max(100000) })).max(20).default([]) });
type ModelOutput = z.infer<typeof materialOutputSchema>;
const stripImages = (body: string) => body.replace(/!\[[^\]]*\]\([^)]*\)/g, '[模型图片引用已省略]').replace(/(?:\.\.\/)*assets\/(?:(?:screenshots|images|svg)\/)?[a-f0-9-]+\.(?:png|jpg|svg)/gi, '[模型图片路径已省略]');
type Picture = (image: GenerationPreview['images'][number], label?: string) => string;

function materialCandidate(available: GenerationPreview['images'], groups: NonNullable<GenerationPreview['materialGroups']>, output: ModelOutput | undefined, raw: string, picture: Picture) {
  const sections = output?.materialSections ?? [];
  const legacyAnswer = !sections.length && groups.length === 1 ? output?.sourceMarkdown.trim() : undefined;
  const images = new Map(available.map(image => [image.imageId, image]));
  let complete = Boolean(legacyAnswer) || sections.length === groups.length;
  const body = groups.map(group => {
    const matches = sections.filter(section => section.label === group.label);
    const answer = legacyAnswer ?? (matches.length === 1 ? matches[0].markdown.trim() : '');
    if (!answer) complete = false;
    const pictures = group.imageIds.flatMap(id => { const image = images.get(id); return image ? [picture(image, group.label)] : []; });
    return [`## ${group.label}`, ...pictures, nestMarkdownHeadings(group.markdown, 3),
      answer && `### 回答\n\n${nestMarkdownHeadings(stripImages(answer), 4)}`].filter(Boolean).join('\n\n');
  });
  const extra = legacyAnswer ? '' : (output?.sourceMarkdown ?? raw).trim();
  if (extra) body.push(`## ${complete ? '综合整理' : '待核对的解答'}\n\n${nestMarkdownHeadings(stripImages(extra), 3)}`);
  return { body: replaceTitle(body.join('\n\n'), output?.title ?? '待核对的模型返回'), complete };
}
export function createGeneration(options: { db: Database.Database; files: LibraryFiles; images: ReturnType<typeof createImages>; getDraft(id: string): DraftSnapshot; assertOwner(owner: string, draftId: string): void; assertFileCurrent?(draftId: string): Promise<void>; externalRevision?(draftId: string): string; runtime?: ModelRuntime; transport?: ReturnType<typeof createModelTransport> }) {
  const { db, files, images, runtime } = options, transport = options.transport ?? createModelTransport();
  const previews = new Map<string, Preview>(), controllers = new Map<string, AbortController>(), persisting = new Map<string, Promise<void>>(), pendingFailures = new Set<string>();
  const pending = new Map<string, { preview: Preview; response: ModelResponse }>();
  const preparing = new Set<string>();
  const writingResults = new Set<string>();
  let slot: string | null = null, closed = false;
  db.prepare("UPDATE generation_jobs SET state='interrupted',error_code='GENERATION_INTERRUPTED' WHERE state IN ('queued','running','persistencePending')").run();
  const row = (jobId: string) => { const value = db.prepare('SELECT * FROM generation_jobs WHERE id=?').get(jobId) as JobRow | undefined; if (!value) throw new ModelError('JOB_NOT_FOUND'); return value; };
  function retire(job: JobRow) { if (job.candidate_ref) db.prepare('INSERT OR IGNORE INTO generation_result_cleanup VALUES (?)').run(job.candidate_ref); }
  async function cleanupResults() {
    for (const { relative_path: ref } of db.prepare('SELECT relative_path FROM generation_result_cleanup').all() as { relative_path: string }[]) {
      if (!/^\.staging\/generation-results\/[a-f0-9-]{36}\.json$/.test(ref)) continue;
      if (writingResults.has(ref) || pending.has(ref.slice('.staging/generation-results/'.length, -5))) continue;
      if (db.prepare('SELECT 1 FROM generation_jobs WHERE candidate_ref=?').get(ref)) { db.prepare('DELETE FROM generation_result_cleanup WHERE relative_path=?').run(ref); continue; }
      try { await files.cleanStage(ref); if (closed) return; db.prepare('DELETE FROM generation_result_cleanup WHERE relative_path=?').run(ref); }
      catch (cause) { if (!closed && (cause as NodeJS.ErrnoException).code === 'ENOENT') db.prepare('DELETE FROM generation_result_cleanup WHERE relative_path=?').run(ref); }
    }
  }
  async function cleanupPreview(previewId: string) {
    if (closed) return; previews.delete(previewId);
    const refs = db.prepare('SELECT relative_path FROM generation_preview_files WHERE preview_id=?').all(previewId) as { relative_path: string }[];
    for (const { relative_path: ref } of refs) {
      if (!/^\.staging\/generation\/[a-f0-9-]{36}\/image_[0-9]+$/.test(ref)) continue;
      try { await files.cleanStage(ref); if (closed) return; db.prepare('DELETE FROM generation_preview_files WHERE relative_path=?').run(ref); } catch { /* Retry indexed private files on restart. */ }
    }
  }
  function current(job: JobRow) { if (!job.draft_id) return true; try { const draft = options.getDraft(job.draft_id); return ['active', 'retained'].includes(draft.lifecycle); } catch { return false; } }
  function state(jobId: string, state: GenerationState, code: string | null = null) { db.prepare('UPDATE generation_jobs SET state=?,error_code=? WHERE id=?').run(state, code, jobId); }
  function view(job: JobRow): GenerationJob {
    return { jobId: job.id, draftId: job.draft_id, state: pendingFailures.has(job.id) ? 'persistencePending' : job.state, ...(job.error_code ? { errorCode: job.error_code } : {}),
      ...(job.state === 'completed' && job.candidate_ref ? { candidateId: job.candidate_id } : {}), resultAvailable: pending.has(job.id) || Boolean(job.candidate_ref),
      allowedActions: pending.has(job.id) ? ['retryPersist', 'cancel'] : ['queued', 'running'].includes(job.state) ? ['cancel'] : [], ...(job.test_kind ? { testKind: job.test_kind, ...(job.test_result ? { testResult: job.test_result } : {}) } : {}) };
  }
  function owned(owner: string, jobId: string) { const job = row(jobId); if (job.draft_id) options.assertOwner(owner, job.draft_id); else if (job.owner !== owner) throw new ModelError('UNAUTHORIZED_JOB'); return job; }
  async function request(preview: Preview): Promise<ApprovedModelRequest> {
    const sent = [];
    for (const [index, ref] of preview.refs.entries()) { const bytes = await files.read(ref.ref); if (!bytes || hash(bytes) !== ref.hash) throw new ModelError('PREVIEW_CORRUPTED'); const asset = preview.view.images[index].asset; sent.push({ imageId: ref.imageId, width: asset.width, height: asset.height, dataURL: `data:${ref.mime};base64,${bytes.toString('base64')}` }); }
    if (preview.view.materialGroups) return { markdown: preview.view.markdown, template: preview.view.template, rules: preview.view.rules, taskText: preview.view.taskText, images: sent };
    let markdown = preview.requestMarkdown;
    for (const [index, id] of preview.assetIds.entries()) markdown = markdown.replace(new RegExp(`\\.\\./assets/${id}\\.(?:png|jpg|svg)`, 'gi'), preview.view.images.some(image => image.asset.assetId === id) ? `image_${index + 1}` : `[未发送图片 image_${index + 1}]`);
    return { markdown, template: preview.view.template, rules: preview.view.rules, taskText: preview.view.taskText, images: sent };
  }
  function candidate(job: JobRow, preview: Preview, raw: ModelResponse, available: GenerationPreview['images']): StoredCandidate {
    let quality: GenerationCandidate['quality'] = 'valid'; const warnings: string[] = [];
    const text = raw.text.trim().replace(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i, '$1'); let data: ModelOutput | undefined;
    const groups = preview.view.materialGroups;
    try {
      const parsed = JSON.parse(text);
      data = groups ? materialOutputSchema.parse(parsed) : { ...outputSchema.parse(parsed), materialSections: [] };
    } catch { quality = 'invalid'; warnings.push('MODEL_RESPONSE_INVALID'); }
    if (data) {
      const ids = preview.view.images.map(image => image.imageId);
      if (data.imageReports.length !== ids.length || new Set(data.imageReports.map(report => report.imageId)).size !== ids.length || data.imageReports.some(report => !ids.includes(report.imageId))) { quality = 'partial'; warnings.push('IMAGE_REPORTS_INCOMPLETE'); }
      for (const report of data.imageReports) if (report.state !== 'readable' || report.warning) { quality = 'partial'; warnings.push(`${report.imageId}: ${report.warning || report.state}`); }
    }
    if (raw.finishReason !== 'stop') { if (quality !== 'invalid') quality = 'partial'; warnings.push('MODEL_OUTPUT_INCOMPLETE'); }
    if (available.length !== preview.view.images.length) {
      if (quality === 'valid') quality = 'partial';
      warnings.push('GENERATION_ORIGINAL_IMAGE_MISSING');
    }
    const noteRef = options.getDraft(job.draft_id!).noteRef ?? 'notes/new.md';
    const picture: Picture = ({ imageId, asset }, label = imageId) => {
      const ref = images.assetRef(asset.assetId);
      const url = ref && relativeAssetUrl(noteRef, ref);
      const link = url && localAssetPath(url) ? url : `../assets/${asset.assetId}.${assetExtension(asset.mime)}`;
      return `![${label}](${link})`;
    };
    let body: string;
    if (groups) {
      const grouped = materialCandidate(available, groups, data, raw.text, picture);
      body = grouped.body;
      if (data && !grouped.complete) { quality = 'partial'; warnings.push('MATERIAL_ANSWERS_INCOMPLETE'); }
    } else {
      body = data ? stripImages(data.sourceMarkdown) : `# 待核对的模型返回\n\n${stripImages(raw.text)}`;
      if (data && !/^#\s/m.test(body)) body = `# ${data.title}\n\n${body}`;
      if (available.length) {
        const pictures = `## 相关图片\n\n${available.map(image => picture(image)).join('\n\n')}`;
        body = insertMarkdown(body, candidateBlocks(body)[0]?.from ?? body.length, pictures);
      }
    }
    return { candidateId: job.candidate_id, draftId: job.draft_id!, sourceDraftSeq: job.source_draft_seq, sourceContentHash: preview.sourceContentHash, scope: preview.view.scope,
      suggestedTitle: preview.view.scope === 'partial' ? undefined : data?.title.replace(/[\r\n]+/g, ' ').trim(), bodyMarkdown: body, warnings, quality, purpose: preview.view.purpose, promptVersion: preview.view.promptVersion };
  }
  async function persist(jobId: string) {
    const running = persisting.get(jobId); if (running) return running;
    const task = (async () => {
      const job = row(jobId), result = pending.get(jobId); if (!result) return;
      if (!current(job) || ['cancelled', 'superseded'].includes(job.state)) { pending.delete(jobId); pendingFailures.delete(jobId); if (!['cancelled', 'superseded'].includes(job.state)) state(jobId, 'superseded'); return; }
      try {
        if (options.getDraft(job.draft_id!).activeOperationId) throw new ModelError('DRAFT_LOCKED');
        const available: GenerationPreview['images'] = [];
        for (const image of result.preview.view.images) {
          const id = image.asset.assetId;
          if (images.assetRef(id) && (await images.inspect(id)).availability === 'ready') available.push(image);
        }
        if (closed || !pending.has(jobId)) return;
        const output = candidate(job, result.preview, result.response, available);
        await files.ensureDirectory('.staging/generation-results'); const ref = `.staging/generation-results/${jobId}.json`;
        // Until the candidate commits, this durable marker owns any late or
        // interrupted write. Active writes/pending retries are protected above.
        db.prepare('INSERT OR IGNORE INTO generation_result_cleanup VALUES (?)').run(ref);
        writingResults.add(ref);
        try { await files.write(ref, Buffer.from(JSON.stringify(output))); }
        finally { writingResults.delete(ref); }
        if (closed) return;
        db.transaction(() => {
          const latest = row(jobId); if (!current(latest) || ['cancelled', 'superseded'].includes(latest.state)) { if (!['cancelled', 'superseded'].includes(latest.state)) state(jobId, 'superseded'); return; }
          const noteId = options.getDraft(job.draft_id!).targetNoteId;
          for (const old of db.prepare(`SELECT j.* FROM generation_jobs j JOIN drafts d ON d.id=j.draft_id
            WHERE j.id<>@jobId AND j.candidate_ref IS NOT NULL AND (@usable=1 OR j.candidate_quality='invalid') AND (j.draft_id=@draftId OR (@noteId IS NOT NULL AND d.target_note_id=@noteId))`)
            .all({ jobId, draftId: job.draft_id, noteId, usable: output.quality === 'invalid' ? 0 : 1 }) as JobRow[]) { retire(old); db.prepare("UPDATE generation_jobs SET candidate_ref=NULL,state='superseded' WHERE id=?").run(old.id); }
          db.prepare("UPDATE generation_jobs SET state='completed',candidate_ref=?,candidate_quality=?,asset_ids=?,error_code=NULL WHERE id=?")
            .run(ref, output.quality, JSON.stringify(available.map(image => image.asset.assetId)), jobId);
          db.prepare('DELETE FROM generation_result_cleanup WHERE relative_path=?').run(ref);
        })(); pending.delete(jobId); pendingFailures.delete(jobId); await cleanupPreview(job.preview_id);
      } catch (cause) { if (!closed && pending.has(jobId)) { pendingFailures.add(jobId); try { state(jobId, 'persistencePending', cause instanceof ModelError ? cause.message : 'RESULT_PERSISTENCE_FAILED'); } catch { /* In-memory result remains authoritative during disk failure. */ } } }
    })().finally(async () => { persisting.delete(jobId); if (!closed) await cleanupResults(); }); persisting.set(jobId, task); return task;
  }
  async function run(jobId: string, preview: Preview, controller: AbortController) {
    try {
      const approved = await request(preview); if (closed || controller.signal.aborted) return;
      const config = await runtime!.getRequestConfig(preview.view.configRevision); if (closed || controller.signal.aborted) return;
      await options.assertFileCurrent?.(preview.view.draftId);
      if (closed || controller.signal.aborted) return;
      if (options.externalRevision?.(preview.view.draftId) !== preview.externalRevision) throw new ModelError('GENERATION_CONTEXT_CHANGED');
      if (!current(row(jobId))) { state(jobId, 'superseded'); return; } state(jobId, 'running');
      const response = await transport.generate(config, approved, controller.signal);
      if (closed || controller.signal.aborted || !current(row(jobId)) || row(jobId).state !== 'running') return;
      pending.set(jobId, { preview, response });
      if (slot === jobId) slot = null; await persist(jobId);
    } catch (cause) { if (!closed && !controller.signal.aborted) state(jobId, current(row(jobId)) ? 'failed' : 'superseded', cause instanceof ModelError || cause instanceof BusinessError ? cause.message : 'MODEL_REQUEST_FAILED'); }
    finally { if (slot === jobId) slot = null; controllers.delete(jobId); if (!pending.has(jobId)) await cleanupPreview(preview.view.previewId); }
  }
  async function runTest(jobId: string, configRevision: string, kind: 'text' | 'vision', controller: AbortController) {
    try {
      const config = await runtime!.getRequestConfig(configRevision); if (closed || controller.signal.aborted) return; state(jobId, 'running');
      const output = await transport.test(config, kind, controller.signal); if (closed || controller.signal.aborted) return;
      const testResult = kind === 'vision' || output.text.trim().toLowerCase().replace(/[.!。]/g, '') === 'inknote_ok' ? 'success' : 'needsReview';
      await runtime!.recordTestResult(configRevision, kind, { state: testResult, at: Date.now() }); if (closed || controller.signal.aborted) return;
      db.prepare("UPDATE generation_jobs SET state='completed',test_result=? WHERE id=?").run(testResult, jobId);
    } catch (cause) {
      if (!closed && !controller.signal.aborted) {
        const code = cause instanceof ModelError ? cause.message : 'MODEL_REQUEST_FAILED'; state(jobId, 'failed', code);
        await runtime!.recordTestResult(configRevision, kind, { state: 'failed', errorCode: code, at: Date.now() }).catch(() => {});
      }
    } finally { if (slot === jobId) slot = null; controllers.delete(jobId); }
  }
  return {
    async recover() {
      db.prepare(`INSERT OR IGNORE INTO generation_result_cleanup
        SELECT '.staging/generation-results/' || id || '.json' FROM generation_jobs
        WHERE candidate_ref IS NULL AND test_kind IS NULL AND state IN ('cancelled','superseded','interrupted','failed')`).run();
      for (const row of db.prepare('SELECT DISTINCT preview_id FROM generation_preview_files').all() as { preview_id: string }[]) await cleanupPreview(row.preview_id);
      for (const job of db.prepare("SELECT * FROM generation_jobs WHERE candidate_ref IS NOT NULL AND asset_ids='[]'").all() as JobRow[]) {
        const bytes = await files.read(job.candidate_ref!); if (bytes) try { db.prepare('UPDATE generation_jobs SET asset_ids=? WHERE id=?').run(JSON.stringify(markdownImages(JSON.parse(bytes.toString('utf8')).bodyMarkdown).map(image => image.assetId)), job.id); } catch { /* Corrupt candidate remains unavailable for adoption. */ }
      }
      await cleanupResults();
    },
    retainedAssetIds() { return [...new Set([...previews.values()].flatMap(preview => preview.view.images.map(image => image.asset.assetId)).concat(
      (db.prepare('SELECT asset_ids FROM generation_jobs WHERE candidate_ref IS NOT NULL').all() as { asset_ids: string }[]).flatMap(job => JSON.parse(job.asset_ids) as string[])))]; },
    close() { closed = true; for (const controller of controllers.values()) controller.abort(); },
    async afterSave(draftId: string) { for (const jobId of pending.keys()) { if (closed) return; if (row(jobId).draft_id === draftId) await persist(jobId); } },
    invalidateDraft(draftId: string, preserveCompleted = false) {
      for (const job of db.prepare("SELECT * FROM generation_jobs WHERE draft_id=? AND (state IN ('queued','running','persistencePending') OR candidate_ref IS NOT NULL)").all(draftId) as JobRow[]) {
        if (preserveCompleted && job.state === 'completed') continue;
        retire(job);
        state(job.id, 'superseded'); db.prepare('UPDATE generation_jobs SET candidate_ref=NULL WHERE id=?').run(job.id);
        queueMicrotask(() => { if (closed) return; const committed = db.prepare('SELECT state FROM generation_jobs WHERE id=?').get(job.id) as { state: string } | undefined;
          if (committed && committed.state !== 'superseded') return; // The surrounding transaction may have rolled back.
          pending.delete(job.id); pendingFailures.delete(job.id); controllers.get(job.id)?.abort(); void cleanupPreview(job.preview_id);
        });
      }
    },
    async readPreviewImage(owner: string, input: { previewId: string; imageId: string }) { const preview = previews.get(input.previewId); if (!preview || preview.owner !== owner || preview.view.expiresAt < Date.now()) throw new ModelError('PREVIEW_EXPIRED'); const ref = preview.refs.find(image => image.imageId === input.imageId); if (!ref) throw new ModelError('INVALID_ASSET'); const bytes = await files.read(ref.ref); if (!bytes || hash(bytes) !== ref.hash) throw new ModelError('PREVIEW_CORRUPTED'); return { bytes: new Uint8Array(bytes), mime: ref.mime }; },
    connect(owner: string) { return {
      test: async ({ kind, configRevision }: { kind: 'text' | 'vision'; configRevision: string }) => {
        if (!runtime) throw new ModelError('MODEL_NOT_CONFIGURED'); const config = await runtime.getConfiguration(); if (config.revision !== configRevision) throw new ModelError('MODEL_CONFIG_CHANGED'); if (!config.tokenConfigured) throw new ModelError('MODEL_NOT_CONFIGURED'); if (slot) throw new ModelError('MODEL_BUSY');
        const jobId = randomUUID(); db.prepare("INSERT INTO generation_jobs(id,preview_id,owner,context_epoch,source_draft_seq,state,candidate_id,test_kind) VALUES (?,?,?,0,0,'queued',?,?)").run(jobId, randomUUID(), owner, randomUUID(), kind);
        slot = jobId; const controller = new AbortController(); controllers.set(jobId, controller); void runTest(jobId, configRevision, kind, controller); return { jobId };
      },
      prepare: async (input: GenerationPrepare): Promise<GenerationPreview> => {
        options.assertOwner(owner, input.draftId); await options.assertFileCurrent?.(input.draftId);
        for (const [id, existing] of previews) if (existing.view.expiresAt < Date.now() && !db.prepare("SELECT id FROM generation_jobs WHERE preview_id=? AND state IN ('queued','running','persistencePending')").get(id)) await cleanupPreview(id);
        for (const { preview_id: id } of db.prepare('SELECT DISTINCT preview_id FROM generation_preview_files').all() as { preview_id: string }[]) {
          if (!previews.has(id) && !preparing.has(id) && !db.prepare("SELECT id FROM generation_jobs WHERE preview_id=? AND state IN ('queued','running','persistencePending')").get(id)) await cleanupPreview(id);
        }
        if (!runtime) throw new ModelError('MODEL_NOT_CONFIGURED'); options.assertOwner(owner, input.draftId); const draft = options.getDraft(input.draftId);
        if (draft.editSeq !== input.expectedDraftSeq) throw new ModelError('STALE_DRAFT'); if (draft.activeOperationId) throw new ModelError('DRAFT_LOCKED');
        if (pending.size) throw new ModelError('RESULT_PERSISTENCE_PENDING');
        const config = await runtime.getConfiguration(); if (config.revision !== input.configRevision) throw new ModelError('MODEL_CONFIG_CHANGED'); if (!config.tokenConfigured) throw new ModelError('MODEL_NOT_CONFIGURED');
        const ids = input.assetIds ?? []; if (ids.length > 10 || new Set(ids).size !== ids.length || ids.some(id => !draft.selectedAssetIds.includes(id))) throw new ModelError('INVALID_IMAGE_SELECTION');
        const document = sourceDocument(draft.bodyMarkdown, url => images.resolveLink(draft.noteRef ?? 'notes/new.md', url)), blockIds = input.selectedBlockIds ?? [], validIds = new Set(document.all.map(block => block.id));
        if (blockIds.length > 200000 || blockIds.some(id => !validIds.has(id))) throw new ModelError('INVALID_SELECTION');
        const selection = document.selection(blockIds), markdown = selection.markdown;
        if (markdown.length > 200000 || input.taskText.length > 10000) throw new ModelError('REQUEST_TOO_LARGE');
        const scope = !draft.bodyMarkdown.trim() && !draft.selectedAssetIds.length ? 'empty' : selection.complete && draft.selectedAssetIds.every(id => ids.includes(id)) ? 'full' : 'partial';
        const parsedPurpose = generationPurposeSchema.safeParse(input.purpose ?? defaultGenerationPurpose(ids.length));
        if (!parsedPurpose.success) throw new ModelError('INVALID_GENERATION_PURPOSE');
        const purpose = parsedPurpose.data, inputError = generationInputError(purpose, markdown, input.taskText, ids.length);
        if (inputError) throw new ModelError(inputError);
        const prompt = draft.materialSourceGroups ? MATERIAL_PROMPT : purposePrompt(purpose, scope);
        const previewId = randomUUID(), directory = `.staging/generation/${previewId}`;
        preparing.add(previewId);
        try {
          if (ids.length) await files.ensureDirectory(directory);
          const rows: GenerationPreview['images'] = [], refs: Preview['refs'] = [];
          for (const id of ids) {
            const asset = await images.inspect(id);
            if (asset.availability !== 'ready') throw new ModelError('IMAGE_NOT_READY');
            const image = await images.read(id);
            if (image.bytes.byteLength > maxImageBytes) throw new ModelError('IMAGE_TOO_LARGE');
            const imageId = `image_${draft.selectedAssetIds.indexOf(id) + 1}`, ref = `${directory}/${imageId}`;
            db.prepare('INSERT INTO generation_preview_files VALUES (?,?)').run(previewId, ref);
            await files.write(ref, Buffer.from(image.bytes));
            rows.push({ imageId, asset });
            refs.push({ imageId, ref, hash: hash(Buffer.from(image.bytes)), mime: image.mime });
          }
          const materialGroups = draft.materialSourceGroups ? approveMaterialGroups(draft.bodyMarkdown, draft.materialSourceGroups, selection.ranges, new Map(rows.map(image => [image.asset.assetId, image.imageId]))) : undefined;
          const view: GenerationPreview = { previewId, draftId: draft.id, configRevision: config.revision, baseURL: config.baseURL, model: config.model, expiresAt: Date.now() + 1800000, scope, purpose, markdown: materialGroups ? materialRequestMarkdown(materialGroups) : markdown, template: prompt.template, rules: prompt.rules, taskText: input.taskText, promptVersion: prompt.version, requestBytes: 0, images: rows,
            ...(materialGroups ? { materialGroups } : {}) };
          const preview = { externalRevision: options.externalRevision?.(draft.id), view, refs, owner, contextEpoch: draft.contextEpoch,
            sourceDraftSeq: draft.editSeq, sourceContentHash: contentHash(draft), assetIds: draft.selectedAssetIds, requestMarkdown: selection.requestMarkdown };
          view.requestBytes = Buffer.byteLength(JSON.stringify(modelPayload(config.model, await request(preview)))); if (view.requestBytes > 32 * 1024 * 1024) throw new ModelError('REQUEST_TOO_LARGE');
          options.assertOwner(owner, draft.id); if (!['active','retained'].includes(options.getDraft(draft.id).lifecycle)) throw new ModelError('GENERATION_CONTEXT_CHANGED');
          if (materialGroups) db.prepare('UPDATE material_organizations SET selection_json=? WHERE draft_id=?')
            .run(JSON.stringify({ blockIds, assetIds: ids, taskText: input.taskText }), draft.id);
          previews.set(previewId, preview); return view;
        } catch (cause) { await cleanupPreview(previewId).catch(() => {}); throw cause; }
        finally { preparing.delete(previewId); }
      },
      discardPreview: async ({ previewId }: { previewId: string }) => { const preview = previews.get(previewId); if (preview?.owner === owner && !db.prepare("SELECT id FROM generation_jobs WHERE preview_id=? AND state IN ('queued','running','persistencePending')").get(previewId)) await cleanupPreview(previewId); },
      start: async ({ previewId }: { previewId: string }) => {
        const existing = db.prepare('SELECT * FROM generation_jobs WHERE preview_id=?').get(previewId) as JobRow | undefined;
        if (existing) { owned(owner, existing.id); return { jobId: existing.id, draftId: existing.draft_id! }; }
        const preview = previews.get(previewId); if (!runtime || !preview || preview.owner !== owner || preview.view.expiresAt < Date.now()) throw new ModelError('PREVIEW_EXPIRED');
        options.assertOwner(owner, preview.view.draftId); if (!['active','retained'].includes(options.getDraft(preview.view.draftId).lifecycle)) throw new ModelError('GENERATION_CONTEXT_CHANGED');
        await options.assertFileCurrent?.(preview.view.draftId);
        const source = options.getDraft(preview.view.draftId);
        if (options.externalRevision?.(source.id) !== preview.externalRevision) throw new ModelError('GENERATION_CONTEXT_CHANGED');
        const config = await runtime.getConfiguration(); if (config.revision !== preview.view.configRevision) throw new ModelError('MODEL_CONFIG_CHANGED');
        const duplicate = db.prepare('SELECT * FROM generation_jobs WHERE preview_id=?').get(previewId) as JobRow | undefined; if (duplicate) return { jobId: duplicate.id, draftId: duplicate.draft_id! };
        if (slot) throw new ModelError('MODEL_BUSY'); if (pending.size) throw new ModelError('RESULT_PERSISTENCE_PENDING');
        const draft = options.getDraft(preview.view.draftId); if (draft.activeOperationId) throw new ModelError('DRAFT_LOCKED'); if (!['active','retained'].includes(draft.lifecycle)) throw new ModelError('GENERATION_CONTEXT_CHANGED');
        const jobId = randomUUID(); db.prepare("INSERT INTO generation_jobs(id,preview_id,owner,draft_id,context_epoch,source_draft_seq,state,candidate_id) VALUES (?,?,?,?,?,?,'queued',?)").run(jobId, previewId, owner, draft.id, draft.contextEpoch, preview.sourceDraftSeq, randomUUID());
        db.prepare('UPDATE generation_jobs SET asset_ids=? WHERE id=?').run(JSON.stringify(preview.view.images.map(image => image.asset.assetId)), jobId);
        slot = jobId; const controller = new AbortController(); controllers.set(jobId, controller); void run(jobId, preview, controller); return { jobId, draftId: draft.id };
      },
      get: async ({ jobId }: { jobId: string }) => view(owned(owner, jobId)),
      latest: async ({ draftId }: { draftId: string }) => {
        options.assertOwner(owner, draftId); const draft = options.getDraft(draftId);
        const job = db.prepare(`SELECT j.* FROM generation_jobs j JOIN drafts d ON d.id=j.draft_id
          WHERE j.draft_id=@draftId OR (@noteId IS NOT NULL AND d.target_note_id=@noteId)
          ORDER BY CASE WHEN j.state IN ('queued','running','persistencePending') THEN 0 WHEN j.candidate_ref IS NOT NULL AND j.candidate_quality<>'invalid' THEN 1 WHEN j.candidate_ref IS NOT NULL THEN 2 ELSE 3 END,j.rowid DESC LIMIT 1`)
          .get({ draftId, noteId: draft.targetNoteId }) as JobRow | undefined;
        if (job?.candidate_ref && job.draft_id !== draftId) { db.prepare('UPDATE generation_jobs SET draft_id=? WHERE id=?').run(draftId, job.id); job.draft_id = draftId; }
        return job ? view(job) : null;
      },
      cancel: async ({ jobId }: { jobId: string }) => { const job = owned(owner, jobId); if (['queued','running','persistencePending'].includes(job.state) || pending.has(jobId)) { state(jobId, 'cancelled'); pending.delete(jobId); pendingFailures.delete(jobId); controllers.get(jobId)?.abort(); await cleanupPreview(job.preview_id); await cleanupResults(); } return view(row(jobId)); },
      retryPersist: async ({ jobId }: { jobId: string }) => { const job = owned(owner, jobId); if (job.state === 'completed') return view(job); if (!pending.has(jobId)) throw new ModelError('RESULT_NOT_AVAILABLE'); await persist(jobId); return view(row(jobId)); },
      getCandidate: async ({ jobId }: { jobId: string }): Promise<GenerationCandidate> => {
        const job = owned(owner, jobId); if (!current(job)) throw new ModelError('CANDIDATE_CONTEXT_CHANGED');
        if (job.state !== 'completed' || !job.candidate_ref) throw new ModelError('RESULT_NOT_AVAILABLE');
        const bytes = await files.read(job.candidate_ref); if (!bytes) throw new ModelError('RESULT_NOT_AVAILABLE');
        const latest = owned(owner, jobId); if (!current(latest) || latest.candidate_ref !== job.candidate_ref) throw new ModelError('CANDIDATE_CONTEXT_CHANGED');
        const { sourceContentHash, ...output } = JSON.parse(bytes.toString('utf8')) as StoredCandidate;
        const applied = db.prepare('SELECT applied_ids FROM generation_jobs WHERE id=?').get(jobId) as { applied_ids: string };
        return { ...output, sourceChanged: sourceContentHash !== contentHash(options.getDraft(latest.draft_id!)),
          suggestedTitle: output.scope !== 'full' && output.scope !== 'empty' ? undefined : output.suggestedTitle ?? (output.quality === 'invalid' ? undefined : markdownTitle(output.bodyMarkdown)), draftId: latest.draft_id!, appliedBlockIds: JSON.parse(applied.applied_ids) };
      },
      markApplied: async ({ jobId, blockIds }: { jobId: string; blockIds: string[] }) => {
        const job = owned(owner, jobId); if (!current(job) || !job.candidate_ref || job.state !== 'completed') throw new ModelError('RESULT_NOT_AVAILABLE');
        const bytes = await files.read(job.candidate_ref); if (!bytes) throw new ModelError('RESULT_NOT_AVAILABLE');
        const output = JSON.parse(bytes.toString('utf8')) as GenerationCandidate;
        const valid = new Set([...(output.scope === 'full' || output.scope === 'empty' ? ['title'] : []), ...flattenBlocks(candidateBlocks(output.bodyMarkdown)).map(block => block.id)]);
        if (blockIds.length > 10000 || blockIds.some(id => !valid.has(id))) throw new ModelError('INVALID_SELECTION');
        if (!current(row(jobId)) || row(jobId).candidate_ref !== job.candidate_ref) throw new ModelError('CANDIDATE_CONTEXT_CHANGED');
        db.prepare('UPDATE generation_jobs SET applied_ids=? WHERE id=?').run(JSON.stringify([...new Set(blockIds)]), jobId); return { blockIds };
      },
      resolveCandidate: async ({ jobId, action }: { jobId: string; action: 'accept' | 'discard' }): Promise<{ bodyMarkdown: string }> => {
        const job = owned(owner, jobId); if (!current(job)) throw new ModelError('CANDIDATE_CONTEXT_CHANGED');
        if (options.getDraft(job.draft_id!).activeOperationId) throw new ModelError('DRAFT_LOCKED');
        if (!job.candidate_ref || job.state !== 'completed') throw new ModelError('RESULT_NOT_AVAILABLE');
        const bytes = action === 'accept' ? await files.read(job.candidate_ref) : null;
        if (action === 'accept' && !bytes) throw new ModelError('RESULT_NOT_AVAILABLE');
        if (!current(owned(owner, jobId))) throw new ModelError('CANDIDATE_CONTEXT_CHANGED');
        if (action === 'discard') { db.transaction(() => { retire(job); db.prepare('UPDATE generation_jobs SET candidate_ref=NULL WHERE id=?').run(jobId); })(); await cleanupResults(); }
        return { bodyMarkdown: bytes ? (JSON.parse(bytes.toString('utf8')) as GenerationCandidate).bodyMarkdown : '' };
      },
    }; },
  };
}
