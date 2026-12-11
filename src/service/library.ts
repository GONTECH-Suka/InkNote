import { openLibraryDatabase } from './storage/database';
import { openWorkspaceStorage } from './storage/workspaces';
import { backupWorkspace } from './storage/backup';
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { basename, extname, join, relative } from 'node:path';
import type { DraftContent, DraftSnapshot, DraftSummary, FrozenDecision, Intent, MaterialStamp, NoteView, PageCursor, RecoveryView, Result, SaveView } from '../shared/contracts';
import { hash, isWorkspaceNoteRef, LibraryFiles, type FileSystem } from './storage/files';
import { markdownImages, markdownImageUrls, markdownTitle, noteImageReferences, relativeAssetUrl, rewriteMarkdownImages, workspaceAssetPath, workspaceNoteImagePath } from '../shared/markdown';
import type { CommandPayload } from '../shared/commands';
import { insertMarkdown, sourceDocument } from '../shared/composition';
import { legacyMaterialGroups, type MaterialAdoption, type MaterialSelection, type MaterialSourceGroup } from '../shared/material-organization';
import { createImages } from './images';
import { createMaterials } from './materials';
import { createNoteCatalog } from './note-catalog';
import { createMaterialCatalog } from './material-catalog';
import { createExternalSync } from './notes/external-sync';
import { createFolderImport } from './notes/folder-import';
import type { FolderImportConfirm, FolderImportProgress } from '../shared/folder-import';
import { noteTitle, projectNote } from './notes/projection';
import type { ResolveExternalInput, ExternalResolution } from '../shared/external-notes';
import { BusinessError as DomainError } from './errors';
import { sourceSchema, type MaterialSource } from '../shared/annotations';
import type { RectPx } from '../shared/image-geometry';
import { createImageOutputs } from './images/outputs';
import { createGeneration } from './model/generation';
import { ModelError, type ModelRuntime } from '../shared/model';
import type { createModelTransport } from './model/transport';
import { workspaceIdentityFile, workspaceStamp } from './storage/workspace-location';
import { assetDirectories, imageMimeForPath, maxImageBytes } from '../shared/images';
import { normalizeMaterialName } from '../shared/materials';

const fail = (code: string): never => { throw new DomainError(code); };
function assertNoteHash(path: string, expected: string | null) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info && !info.isFile()) return fail('EXTERNAL_CHANGE');
  let current = null;
  try { if (info) current = hash(readFileSync(path)); }
  catch (cause) { if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause; }
  if (current !== expected) return fail('EXTERNAL_CHANGE');
}
async function withResult<T>(run: () => T | Promise<T>): Promise<Result<T>> {
  try { return { ok: true, value: await run() }; }
  catch (error) {
    const code = error instanceof DomainError || error instanceof ModelError ? error.message : 'STORAGE_UNAVAILABLE';
    return { ok: false, error: { code, messageKey: code, actions: [] } };
  }
}

const titleOf = markdownTitle;

interface Operation {
  operation_id: string; draft_id: string; submitted_seq: number; attempt_no: number;
  intent: Intent; target_note_id: string | null; context_epoch: number;
  note_id: string; target_ref: string; phase: 'preparing' | 'prepared' | 'applied' | 'aborted';
  base_hash: string | null; expected_hash: string | null; stage_ref: string | null;
  error_code: string | null; result_json: string | null;
  recovery_draft_id: string | null;
  warnings_json: string | null;
  pending_effects_json: string | null;
}

export async function openLibrary(options: { selectedRoot: string; dataRoot?: string; fileSystem?: FileSystem; expectedExisting?: boolean; reuseClearedPath?: boolean; modelRuntime?: ModelRuntime; modelTransport?: ReturnType<typeof createModelTransport> }) {
  const root = await realpath(options.selectedRoot);
  if (options.reuseClearedPath && relative(options.selectedRoot, root)) throw Error('WORKSPACE_REUSE_CHANGED');
  const storage = options.dataRoot ? await openWorkspaceStorage({ root, dataRoot: options.dataRoot, fileSystem: options.fileSystem, expectedExisting: options.expectedExisting, reuseClearedPath: options.reuseClearedPath }) : null;
  const files = storage?.files ?? new LibraryFiles(root, options.fileSystem);
  const db = storage?.db ?? await openLibraryDatabase(files, options.expectedExisting);
  let maintaining = false;
  let maintenance: Promise<unknown> | undefined;
  let folderPublication: Promise<unknown> | undefined;
  const commands = new Set<Promise<unknown>>();
  function result<T>(run: () => T | Promise<T>): Promise<Result<T>> {
    if (folderPublication && maintenance) return maintenance.catch(() => {}).then(() => result(run));
    if (maintaining) return withResult(() => fail('WORKSPACE_BUSY'));
    const task = withResult(run); commands.add(task); void task.finally(() => commands.delete(task)); return task;
  }
  let closed = false;
  const images = createImages(db, files);
  const materials = createMaterials(db);
  const catalog = createNoteCatalog(db);
  const materialCatalog = createMaterialCatalog(db);
  const openedWorkspace = workspaceStamp(root);
  function workspaceIsCurrent() {
    try {
      return Boolean(openedWorkspace && workspaceStamp(root) === openedWorkspace &&
        (!storage || JSON.parse(readFileSync(join(root, workspaceIdentityFile), 'utf8')).id === storage.id));
    } catch { return false; }
  }
  function assertWorkspaceCurrent() {
    if (!workspaceIsCurrent()) fail('WORKSPACE_DISCONNECTED');
  }
  async function workspaceIsPresent() {
    try {
      if (storage) {
        const marker = await files.read(workspaceIdentityFile);
        if (!marker || JSON.parse(marker.toString('utf8')).id !== storage.id) return false;
      }
      return workspaceIsCurrent();
    } catch { return false; }
  }
  const external = createExternalSync(db, files, images, {
    workspaceIsPresent,
    removeNote(noteId) {
      const drafts = noteDrafts(noteId);
      if (drafts.some(draft => leases.has(draft.id) ||
          ['active', 'retained'].includes(draft.lifecycle) && draft.edit_seq !== draft.saved_seq)) return false;
      forgetNote(noteId, drafts);
      return true;
    },
  });
  async function maintain<T>(run: () => Promise<T>, publishingFolder = false) {
    maintaining = true;
    const task = (maintenance?.catch(() => {}) ?? Promise.all([...commands])).then(run);
    maintenance = task;
    if (publishingFolder) folderPublication = task;
    try { return await task; }
    finally {
      if (folderPublication === task) folderPublication = undefined;
      if (maintenance === task) { maintenance = undefined; maintaining = false; }
    }
  }
  const folderImport = createFolderImport({ db, files, images, catalog, record: external.record,
    publish: run => maintain(run, true), changed: external.notify, assertWorkspaceCurrent, dataRoot: options.dataRoot });
  const outputs = createImageOutputs(db, images);
  const seeds = new Map<string, { owner: string; attachments: string[]; body: string; organizationMarkdown: string; groups: MaterialSourceGroup[]; inputs: MaterialStamp[]; materialIds: string[]; draftId?: string; expires: number }>();
  const assertAvailable = (noteId: string | null) => {
    if (noteId && db.prepare('SELECT note_id FROM note_deletions WHERE note_id=?').get(noteId)) fail('NOTE_DELETE_PENDING');
  };
  const leases = new Map<string, { id: string; owner: string }>();
  const resolutions = new Map<string, { id: string; owner: string; task: Promise<Result<ExternalResolution>> }>();
  function noteRef(noteId: string | null) {
    const row = noteId ? db.prepare('SELECT relative_path FROM notes WHERE id=?').get(noteId) as { relative_path: string } | undefined : undefined;
    return row?.relative_path ?? 'notes/new.md';
  }
  const getDraft = (id: string): DraftSnapshot => {
    const row = db.prepare('SELECT * FROM drafts WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return fail('DRAFT_NOT_FOUND');
    const organization = db.prepare('SELECT groups_json,selection_json FROM material_organizations WHERE draft_id=?').get(id) as
      { groups_json: string | null; selection_json: string | null } | undefined;
    const groups = organization ? organization.groups_json ? JSON.parse(organization.groups_json) as MaterialSourceGroup[] : legacyMaterialGroups(row.body_markdown as string) : undefined;
    const ref = noteRef(row.target_note_id as string | null);
    return {
      id: row.id as string, intent: row.intent as Intent, targetNoteId: row.target_note_id as string | null,
      lifecycle: row.lifecycle as DraftSnapshot['lifecycle'], bodyMarkdown: row.body_markdown as string,
      attachmentAssetIds: JSON.parse(row.attachment_asset_ids as string) as string[],
      editSeq: row.edit_seq as number, savedSeq: row.saved_seq as number | null,
      contextEpoch: row.context_epoch as number, activeOperationId: row.active_operation_id as string | null,
      updatedAt: row.updated_at as number,
      inputMaterialSeqs: JSON.parse(row.input_material_seqs as string),
      decisions: JSON.parse(row.decisions_json as string),
      ...(groups ? { materialOrganization: true as const, materialSourceGroups: groups,
        ...(organization?.selection_json ? { materialSelection: JSON.parse(organization.selection_json) as MaterialSelection } : {}) } : {}),
      ...(row.target_note_id ? { noteRef: ref } : {}),
      selectedAssetIds: [...new Set(groups ? groups.flatMap(group => group.assetIds) : [...markdownImages(row.body_markdown as string, url => images.resolveLink(ref, url)).map(image => image.assetId),
        ...JSON.parse(row.attachment_asset_ids as string) as string[]])].filter(assetId => db.prepare('SELECT id FROM assets WHERE id=?').get(assetId)),
    };
  };
  async function readNoteFile(id: string) {
    assertAvailable(id);
    const row = db.prepare('SELECT relative_path,updated_at FROM notes WHERE id=?').get(id) as { relative_path: string; updated_at: number } | undefined;
    if (!row) return fail('NOTE_NOT_FOUND');
    const bytes = await files.read(row.relative_path, 'notes');
    assertAvailable(id);
    if (!db.prepare('SELECT id FROM notes WHERE id=?').get(id)) return fail('NOTE_NOT_FOUND');
    return { row, bytes };
  }
  async function noteImageIsReferenced(path: string, sourcePath: string, currentDraft: DraftSnapshot) {
    const key = path.toLowerCase(), checked = new Set<string>();
    async function references(body: string, noteRef: string) {
      for (const candidate of noteImageReferences(body, noteRef, path)) {
        if (key === candidate.toLowerCase()) return true;
        if (checked.has(candidate)) continue;
        checked.add(candidate);
        try {
          const entry = await inspectNoteImage(candidate);
          if (entry && !entry.movable && !relative(sourcePath, entry.realPath)) return true;
        } catch (error) {
          if (!(error instanceof Error) || error.message !== 'PATH_NOT_ALLOWED') throw error;
        }
      }
      return false;
    }
    if (await references(currentDraft.bodyMarkdown, currentDraft.noteRef ?? 'notes/new.md')) return true;
    for (const ref of await external.discoverPaths()) {
      const bytes = await files.read(ref, 'notes');
      if (bytes && await references(new TextDecoder('utf-8', { fatal: true }).decode(bytes), ref)) return true;
    }
    const drafts = db.prepare(`SELECT d.body_markdown, COALESCE(n.relative_path,'notes/new.md') AS ref FROM drafts d
      LEFT JOIN notes n ON n.id=d.target_note_id WHERE d.id<>? AND d.lifecycle IN ('active','retained')`).all(currentDraft.id) as
      { body_markdown: string; ref: string }[];
    for (const draft of drafts) if (await references(draft.body_markdown, draft.ref)) return true;
    for (const { ref, bodies } of external.retainedEdits()) {
      for (const body of bodies) if (await references(body, ref)) return true;
    }
    return false;
  }
  async function inspectNoteImage(ref: string) {
    try {
      const path = await files.path(ref, 'notes');
      const info = await stat(path);
      if (info.isFile()) {
        const realPath = await realpath(path);
        return { info, realPath, movable: !relative(path, realPath) };
      }
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    }
  }
  async function moveNoteImage(input: CommandPayload<'images.moveFromNotes'>, assertOwner: () => void) {
    assertOwner();
    assertWorkspaceCurrent();
    const draft = getDraft(input.draftId);
    if (draft.lifecycle !== 'active' || draft.materialOrganization) return fail('INVALID_TARGET');
    if (draft.editSeq !== input.expectedEditSeq) return fail('STALE_DRAFT');
    const noteId = draft.targetNoteId;
    if (draft.activeOperationId || noteId && db.prepare("SELECT 1 FROM save_operations WHERE note_id=? AND phase IN ('preparing','prepared')").get(noteId)) return fail('DRAFT_LOCKED');
    const ref = noteRef(noteId);
    const pathKey = input.relativePath.toLowerCase();
    const matches = (url: string) => workspaceNoteImagePath(ref, url)?.toLowerCase() === pathKey;
    const url = markdownImageUrls(draft.bodyMarkdown).find(matches);
    const source = url && workspaceNoteImagePath(ref, url);
    if (!source) return fail('IMAGE_MISSING');
    const inspected = await inspectNoteImage(source);
    if (!inspected) return fail('IMAGE_MISSING');
    if (!inspected.movable) return fail('NOTE_IMAGE_LINKED');
    if (inspected.info.size > maxImageBytes) return fail('IMAGE_TOO_LARGE');
    const bytes = await files.read(source, 'notes');
    if (!bytes) return fail('IMAGE_MISSING');

    const saved = noteId ? await readNoteFile(noteId) : null;
    if (noteId) await external.assertBaseline(draft.id, ref);
    const savedBody = saved?.bytes?.toString('utf8');
    const assertOwnerAndWorkspace = () => {
      assertOwner();
      assertWorkspaceCurrent();
    };
    const { ref: assetRef, prepared: { destination, nextDraft, nextSaved } } = await images.publishMovedImage(
      basename(inspected.realPath), bytes, inspected.info.mtimeMs, assertOwnerAndWorkspace, candidate => {
        const destination = relativeAssetUrl(ref, candidate);
        const rewrite = (body: string) => rewriteMarkdownImages(body, link => matches(link) ? destination : link);
        const nextDraft = rewrite(draft.bodyMarkdown);
        const nextSaved = savedBody === undefined ? undefined : savedBody === draft.bodyMarkdown ? nextDraft : rewrite(savedBody);
        if (nextDraft.length > 2_000_000 || (nextSaved?.length ?? 0) > 2_000_000) return fail('REQUEST_TOO_LARGE');
        return { destination, nextDraft, nextSaved };
    });
    if (!(await files.read(assetRef, 'assets'))?.equals(bytes) || !(await files.read(source, 'notes'))?.equals(bytes)) return fail('NOTE_IMAGE_CHANGED');
    const noteChanged = noteId && nextSaved !== undefined && nextSaved !== savedBody;
    let mtime = 0;
    if (noteChanged && saved?.bytes) {
      const notePath = await files.path(ref, 'notes');
      const expected = Buffer.from(nextSaved!);
      const baseline = hash(saved.bytes);
      try {
        await files.write(ref, expected, 'notes', assertOwnerAndWorkspace, target => {
          assertOwnerAndWorkspace();
          assertNoteHash(target, baseline);
        });
      } catch (error) {
        // The filesystem may acknowledge the write late even after the replacement landed.
        if (error instanceof DomainError || !(await files.read(ref, 'notes'))?.equals(expected)) throw error;
      }
      const info = await stat(notePath).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      });
      if (!info || !(await files.read(ref, 'notes'))?.equals(expected)) return fail('EXTERNAL_CHANGE');
      mtime = info.mtimeMs;
    }
    assertWorkspaceCurrent();
    db.transaction(() => {
      if (noteChanged) {
        projectNote(db, { id: noteId, ref, body: nextSaved!, updatedAt: Math.max(Date.now(), saved!.row.updated_at + 1) }, link => images.resolveLink(ref, link));
        external.loaded(draft.id, nextSaved!);
        external.record(noteId, hash(Buffer.from(nextSaved!)), mtime);
      }
      db.prepare(`UPDATE drafts SET body_markdown=?,edit_seq=edit_seq+1,saved_seq=CASE WHEN saved_seq=edit_seq THEN edit_seq+1 ELSE saved_seq END,
        context_epoch=context_epoch+1,updated_at=? WHERE id=?`).run(nextDraft, Date.now(), draft.id);
    })();
    const updatedDraft = getDraft(draft.id);
    let moved = false;
    // The original is removed only after the revised note and draft can read the managed copy.
    try {
      if (!input.keepOriginal && !await noteImageIsReferenced(source, inspected.realPath, updatedDraft) &&
          (await files.read(assetRef, 'assets'))?.equals(bytes) && (await files.read(source, 'notes'))?.equals(bytes)) {
        assertWorkspaceCurrent();
        await files.removeNote(source);
        moved = true;
      }
    } catch { /* Both copies remain usable if a reference or file cannot be checked. */ }
    external.notify(noteChanged ? [noteId] : []);
    return { draft: updatedDraft, destination, moved };
  }
  const getNote = async (id: string): Promise<NoteView> => {
    const { row, bytes } = await readNoteFile(id);
    if (!bytes) return fail('NOTE_FILE_MISSING');
    const bodyMarkdown = bytes.toString('utf8');
    const assetIds = [...new Set(markdownImages(bodyMarkdown, url => images.resolveLink(row.relative_path, url)).map(image => image.assetId))]
      .filter(assetId => db.prepare('SELECT id FROM assets WHERE id=?').get(assetId));
    const noteImages = await Promise.all(assetIds.map(assetId => images.inspect(assetId)));
    return { id, title: noteTitle(bodyMarkdown, row.relative_path), bodyMarkdown, updatedAt: row.updated_at, images: noteImages, fileRevision: hash(bytes) };
  };
  const generation = createGeneration({ db, files, images, getDraft, runtime: options.modelRuntime, transport: options.modelTransport,
    externalRevision: external.revision,
    async assertFileCurrent(draftId) {
      const draft = getDraft(draftId);
      if (draft.targetNoteId) {
        assertAvailable(draft.targetNoteId);
        const target = db.prepare('SELECT relative_path FROM notes WHERE id=?').get(draft.targetNoteId) as { relative_path: string } | undefined;
        if (!target) return fail('NOTE_NOT_FOUND');
        await external.assertBaseline(draftId, target.relative_path);
        assertAvailable(draft.targetNoteId);
      }
    }, assertOwner(owner, draftId) {
    const lease = leases.get(draftId); if (!lease || lease.owner !== owner) fail('DRAFT_OWNER_CHANGED');
    const draft = getDraft(draftId); assertAvailable(draft.targetNoteId); if (!['active','retained'].includes(draft.lifecycle)) fail('DRAFT_NOT_RESUMABLE');
  } });
  await generation.recover();
  const getOperation = (id: string): Operation => {
    const row = db.prepare('SELECT * FROM save_operations WHERE operation_id=?').get(id) as Operation | undefined;
    return row ?? fail('OPERATION_NOT_FOUND');
  };
  const needsConflictResolution = (op: Operation) => Boolean(op.target_note_id && op.error_code === 'EXTERNAL_CHANGE');
  const operationView = (op: Operation): SaveView => {
    if (op.phase === 'applied') return JSON.parse(op.result_json!) as SaveView;
    return { state: op.phase === 'preparing' ? 'saving' : op.phase === 'prepared' ? 'pendingRecovery' : 'aborted',
      operationId: op.operation_id, attemptNo: op.attempt_no,
      allowedActions: op.phase === 'aborted' && !needsConflictResolution(op) ? ['retry'] : op.phase === 'prepared' ? ['retry', 'defer', 'abortUnwritten', 'saveAsNew'] : [],
      ...(op.error_code ? { errorCode: op.error_code } : {}) };
  };
  async function releaseConflictingSave(op: Operation): Promise<SaveView> {
    if (!op.target_note_id) return { ...operationView(op), errorCode: 'TARGET_CHANGED' };
    const released = db.transaction(() => {
      const updated = db.prepare(`UPDATE save_operations SET phase='aborted',error_code='EXTERNAL_CHANGE',stage_ref=NULL
        WHERE operation_id=? AND attempt_no=? AND phase='prepared'`).run(op.operation_id, op.attempt_no);
      if (updated.changes) db.prepare('UPDATE drafts SET active_operation_id=NULL WHERE id=? AND active_operation_id=?').run(op.draft_id, op.operation_id);
      return updated.changes > 0;
    })();
    if (released && op.stage_ref) await files.cleanStage(op.stage_ref).catch(() => {});
    return operationView(getOperation(op.operation_id));
  }
  const finish = (op: Operation, body: string, mtime: number): SaveView => db.transaction(() => {
    const current = getOperation(op.operation_id);
    if (current.attempt_no !== op.attempt_no || current.phase !== 'prepared') return operationView(current);
    const draft = getDraft(op.draft_id);
    const prior = db.prepare('SELECT updated_at FROM notes WHERE id=?').get(op.note_id) as { updated_at: number } | undefined;
    const now = Math.max(Date.now(), (prior?.updated_at ?? 0) + 1);
    projectNote(db, { id: op.note_id, ref: op.target_ref, body, updatedAt: now }, url => images.resolveLink(op.target_ref, url));
    catalog.applyDraft(op.draft_id,op.note_id);
    external.loaded(op.draft_id, body);
    external.record(op.note_id, op.expected_hash!, mtime);
    const decisionWarnings = materials.applyDecisions(op.pending_effects_json ? JSON.parse(op.pending_effects_json) as FrozenDecision[] : []);
    db.prepare(`UPDATE drafts SET intent='edit',target_note_id=?,body_markdown=?,attachment_asset_ids='[]',input_material_seqs='[]',decisions_json='[]',
      edit_seq=edit_seq+1,saved_seq=edit_seq+1,context_epoch=context_epoch+1,active_operation_id=NULL,
      lifecycle=CASE WHEN lifecycle='retained' THEN 'closed' ELSE lifecycle END,updated_at=? WHERE id=?`)
      .run(op.note_id, body, now, op.draft_id);
    external.complete(getDraft(op.draft_id));
    queueMicrotask(() => { if (!closed) void generation.afterSave(op.draft_id).catch(() => {}); });
    const view: SaveView = { state: 'saved', operationId: op.operation_id, attemptNo: op.attempt_no,
      noteId: op.note_id, savedSeq: draft.editSeq + 1, allowedActions: [] };
    const warnings = [...new Set([...(op.warnings_json ? JSON.parse(op.warnings_json) as string[] : []), ...decisionWarnings])];
    if (warnings.length) view.warnings = warnings;
    db.prepare("UPDATE save_operations SET phase='applied',result_json=?,stage_ref=NULL,error_code=NULL,pending_effects_json=NULL WHERE operation_id=? AND attempt_no=?")
      .run(JSON.stringify(view), op.operation_id, op.attempt_no);
    return view;
  })();
  async function commitSavedTarget(op: Operation): Promise<SaveView> {
    const info = await stat(await files.path(op.target_ref, 'notes')).catch(cause => {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw cause;
    });
    const bytes = await files.read(op.target_ref, 'notes');
    assertWorkspaceCurrent();
    if (!info || !bytes || hash(bytes) !== op.expected_hash) return releaseConflictingSave(op);
    const saved = finish(op, bytes.toString('utf8'), info.mtimeMs);
    if (op.stage_ref) await files.cleanStage(op.stage_ref).catch(() => {});
    return saved;
  }
  const execute = async (op: Operation): Promise<SaveView> => {
    try {
      const draft = getDraft(op.draft_id);
      const resolveImage = (url: string) => images.resolveLink(op.target_ref, url);
      const base = await files.read(op.target_ref, 'notes');
      if (op.intent !== 'create' && !base) return fail('NOTE_FILE_MISSING');
      if (op.intent !== 'create') await external.assertBaseline(draft.id, op.target_ref, draft.bodyMarkdown);
      else if (base) return fail('EXTERNAL_CHANGE');
      let body = op.intent === 'append' ? `${base!.toString('utf8')}\n\n${draft.bodyMarkdown}` : draft.bodyMarkdown;
      const oldImages = new Set(base ? markdownImages(base.toString('utf8'), resolveImage).map(image => image.assetId) : []);
      let hasMissingOldImage = false;
      for (const { assetId } of markdownImages(body, resolveImage)) {
        if (!db.prepare('SELECT id FROM assets WHERE id=?').get(assetId)) continue;
        const image = await images.inspect(assetId);
        if (image.availability !== 'ready') {
          if (!oldImages.has(assetId)) return fail('IMAGE_NOT_READY');
          hasMissingOldImage = true;
        }
      }
      const already = new Set(markdownImages(body, resolveImage).map(image => image.assetId));
      const extra: string[] = [];
      for (const assetId of draft.attachmentAssetIds) {
        const image = await images.inspect(assetId);
        if (image.availability !== 'ready') return fail('IMAGE_NOT_READY');
        if (!already.has(assetId)) {
          extra.push(`![截图](${relativeAssetUrl(op.target_ref, images.assetRef(assetId)!)})`);
          already.add(assetId);
        }
      }
      if (extra.length) body += `${body ? '\n\n' : ''}## 相关图片\n\n${extra.join('\n\n')}`;
      body = rewriteMarkdownImages(body, url => {
        const image = resolveImage(url), assetRef = image && images.assetRef(image.assetId);
        return assetRef && workspaceAssetPath(op.target_ref, url) !== assetRef ? relativeAssetUrl(op.target_ref, assetRef) : url;
      });
      const bytes = Buffer.from(body);
      const stageRef = await files.stage(op.operation_id, op.attempt_no, bytes);
      db.prepare(`UPDATE save_operations SET phase='prepared',base_hash=?,expected_hash=?,stage_ref=?,warnings_json=?
        WHERE operation_id=? AND attempt_no=? AND phase='preparing'`)
        .run(base ? hash(base) : null, hash(bytes), stageRef, hasMissingOldImage ? '["EXISTING_IMAGE_NOT_READY"]' : null, op.operation_id, op.attempt_no);
      op = getOperation(op.operation_id);
      assertWorkspaceCurrent();
      const check = await files.read(op.target_ref, 'notes');
      assertWorkspaceCurrent();
      if ((check ? hash(check) : null) !== op.base_hash) return await releaseConflictingSave(op);
      await files.write(op.target_ref, bytes, 'notes', assertWorkspaceCurrent, target => {
        assertWorkspaceCurrent();
        assertNoteHash(target, op.base_hash);
      });
      return await commitSavedTarget(op);
    } catch (error) {
      const current = getOperation(op.operation_id);
      if (current.phase === 'prepared' && error instanceof DomainError && error.message === 'EXTERNAL_CHANGE') return releaseConflictingSave(current);
      if (current.phase === 'preparing') db.transaction(() => {
        db.prepare("UPDATE save_operations SET phase='aborted',error_code=? WHERE operation_id=? AND attempt_no=?")
          .run(error instanceof DomainError ? error.message : 'SAVE_PREPARATION_FAILED', op.operation_id, op.attempt_no);
        db.prepare('UPDATE drafts SET active_operation_id=NULL WHERE id=? AND active_operation_id=?').run(op.draft_id, op.operation_id);
      })();
      const view = operationView(getOperation(op.operation_id));
      return error instanceof DomainError && error.message === 'WORKSPACE_DISCONNECTED' ? { ...view, errorCode: error.message } : view;
    }
  };
  const running = new Map<string, Promise<SaveView>>();
  const recovering = new Map<string, Promise<RecoveryView>>();
  const run = (op: Operation, executeAttempt: () => Promise<SaveView> = () => execute(op)) => {
    const existing = running.get(op.operation_id);
    if (existing) return existing;
    const task = executeAttempt().finally(() => running.delete(op.operation_id));
    running.set(op.operation_id, task);
    return task;
  };
  const recoveryView = (view: SaveView): RecoveryView => ({
    state: view.state === 'saved' ? 'applied' : view.state === 'aborted' ? 'aborted' : 'retryable',
    operationId: view.operationId, attemptNo: view.attemptNo, allowedActions: view.allowedActions,
    ...(view.noteId ? { noteId: view.noteId } : {}),
  });
  const continuePrepared = async (op: Operation): Promise<SaveView> => {
    try {
      assertWorkspaceCurrent();
      const target = await files.read(op.target_ref, 'notes');
      assertWorkspaceCurrent();
      const currentHash = target ? hash(target) : null;
      if (target && currentHash === op.expected_hash) return await commitSavedTarget(op);
      if (currentHash !== op.base_hash) return await releaseConflictingSave(op);
      const stage = op.stage_ref ? await files.read(op.stage_ref) : null;
      if (!stage || hash(stage) !== op.expected_hash) return { ...operationView(op), errorCode: 'STAGE_NOT_AVAILABLE' };
      const latest = await files.read(op.target_ref, 'notes');
      assertWorkspaceCurrent();
      if (latest && hash(latest) === op.expected_hash) return await commitSavedTarget(op);
      if ((latest ? hash(latest) : null) !== op.base_hash) return await releaseConflictingSave(op);
      await files.write(op.target_ref, stage, 'notes', assertWorkspaceCurrent, target => {
        assertWorkspaceCurrent();
        assertNoteHash(target, op.base_hash);
      });
      return await commitSavedTarget(op);
    } catch (cause) {
      if (cause instanceof DomainError && cause.message === 'EXTERNAL_CHANGE') return releaseConflictingSave(op);
      return { ...operationView(getOperation(op.operation_id)),
        errorCode: cause instanceof DomainError && cause.message === 'WORKSPACE_DISCONNECTED' ? cause.message : 'SAVE_RETRY_FAILED' };
    }
  };
  // A preparing operation has never been allowed to write its target.
  db.transaction(() => {
    db.prepare("UPDATE drafts SET active_operation_id=NULL WHERE active_operation_id IN (SELECT operation_id FROM save_operations WHERE phase='preparing')").run();
    db.prepare("UPDATE save_operations SET phase='aborted',error_code='PREPARATION_INTERRUPTED' WHERE phase='preparing'").run();
  })();
  const pending = db.prepare("SELECT * FROM save_operations WHERE phase='prepared'").all() as Operation[];
  for (const op of pending) {
    try {
      const target = await files.read(op.target_ref, 'notes');
      const currentHash = target ? hash(target) : null;
      if (target && currentHash === op.expected_hash) await commitSavedTarget(op);
      else if (op.target_note_id && currentHash !== op.base_hash) await releaseConflictingSave(op);
    } catch { /* Retain the operation and its lock when a file cannot be inspected. */ }
  }
  function noteDrafts(noteId: string) {
    return db.prepare('SELECT id,lifecycle,edit_seq,saved_seq FROM drafts WHERE target_note_id=?').all(noteId) as
      { id: string; lifecycle: string; edit_seq: number; saved_seq: number | null }[];
  }
  function forgetNote(noteId: string, drafts = noteDrafts(noteId)) {
    db.transaction(() => {
      for (const { id } of drafts) generation.invalidateDraft(id);
      db.prepare('DELETE FROM save_operations WHERE note_id=? OR draft_id IN (SELECT id FROM drafts WHERE target_note_id=?)').run(noteId, noteId);
      db.prepare('DELETE FROM drafts WHERE target_note_id=?').run(noteId);
      db.prepare('DELETE FROM note_assets WHERE note_id=?').run(noteId);
      db.prepare('DELETE FROM note_deletions WHERE note_id=?').run(noteId);
      db.prepare('DELETE FROM notes WHERE id=?').run(noteId);
    })();
    for (const { id } of drafts) leases.delete(id);
  }
  async function completeDeletion(noteId: string, ref: string, expectedHash: string | null) {
    let bytes: Buffer | null;
    try { bytes = await files.read(ref, 'notes'); } catch { return fail('NOTE_DELETE_PENDING'); }
    if (bytes && hash(bytes) !== expectedHash) {
      db.prepare('DELETE FROM note_deletions WHERE note_id=?').run(noteId);
      return fail('EXTERNAL_CHANGE');
    }
    try { if (bytes) await files.removeNote(ref); }
    catch {
      let existing: Buffer | null;
      try { existing = await files.read(ref, 'notes'); } catch { return fail('NOTE_DELETE_PENDING'); }
      if (existing) {
        db.prepare('DELETE FROM note_deletions WHERE note_id=?').run(noteId);
        return fail('NOTE_DELETE_FAILED');
      }
    }
    try { forgetNote(noteId); } catch { return fail('NOTE_DELETE_PENDING'); }
    return { noteId };
  }
  // The intent is durable before unlink: interruption cannot resurrect a deleted note.
  for (const entry of db.prepare('SELECT * FROM note_deletions').all() as { note_id: string; relative_path: string; expected_hash: string | null }[]) {
    await completeDeletion(entry.note_id, entry.relative_path, entry.expected_hash).catch(() => {});
  }
  const deleting = new Map<string, Promise<{ noteId: string }>>();
  function queueMaterialRemoval(id: string) {
    db.prepare('UPDATE materials SET deleted_at=?,in_basket=0 WHERE id=?').run(Date.now(), id);
    db.prepare('DELETE FROM material_collection_memberships WHERE material_id=?').run(id);
    db.prepare('INSERT OR IGNORE INTO material_cleanup SELECT id,relative_path FROM assets WHERE material_id=? OR id=(SELECT original_asset_id FROM materials WHERE id=?)').run(id, id);
    db.prepare('DELETE FROM pending_captures WHERE material_id=?').run(id);
  }
  async function discardUnindexedCapture(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id) || db.prepare('SELECT id FROM assets WHERE id=?').get(id)) return fail('INVALID_CAPTURE');
    for (const directory of ['assets', assetDirectories.screenshots]) {
      for (const extension of ['png', 'jpg']) await files.removeAsset(`${directory}/${id}.${extension}`);
    }
    db.prepare('DELETE FROM pending_captures WHERE material_id=?').run(id);
  }
  async function cleanupMaterials(retained: string[] = []) {
    const queued = db.prepare('SELECT * FROM material_cleanup').all() as { asset_id: string; relative_path: string }[];
    if (!queued.length) return { retainedCount: 0, pendingCount: 0 };
    try { await external.reconcile(undefined, true); }
    catch { return { retainedCount: 0, pendingCount: queued.length }; }
    const protectedIds = new Set([...retained, ...generation.retainedAssetIds(), ...external.retainedAssetIds()]);
    for (const row of db.prepare("SELECT body_markdown,attachment_asset_ids,target_note_id FROM drafts WHERE lifecycle IN ('active','retained')").all() as { body_markdown: string; attachment_asset_ids: string; target_note_id: string | null }[]) {
      const ref = noteRef(row.target_note_id);
      for (const image of markdownImages(row.body_markdown, url => images.resolveLink(ref, url))) protectedIds.add(image.assetId);
      for (const id of JSON.parse(row.attachment_asset_ids) as string[]) protectedIds.add(id);
    }
    let retainedCount = 0, pendingCount = 0;
    for (const row of queued) {
      if (protectedIds.has(row.asset_id) || db.prepare('SELECT 1 FROM note_assets WHERE asset_id=? LIMIT 1').get(row.asset_id)) {
        db.prepare('DELETE FROM material_cleanup WHERE asset_id=?').run(row.asset_id); retainedCount++; continue;
      }
      try { await files.removeAsset(row.relative_path); db.prepare('DELETE FROM material_cleanup WHERE asset_id=?').run(row.asset_id); }
      catch { pendingCount++; }
    }
    return { retainedCount, pendingCount };
  }
  for (const { material_id: id } of db.prepare('SELECT material_id FROM pending_captures').all() as { material_id: string }[]) {
    if (db.prepare('SELECT 1 FROM materials WHERE id=?').get(id)) db.transaction(() => queueMaterialRemoval(id))();
    else await discardUnindexedCapture(id).catch(() => {});
  }
  await folderImport.recover();
  await cleanupMaterials();
  const library = {
    workspaceIsPresent,
    folderImport: {
      prepare: (owner: string, source: string, progress: (value: FolderImportProgress) => void = () => {}) =>
        withResult(() => folderImport.prepare(owner, source, progress)),
      confirm: (owner: string, input: FolderImportConfirm, progress: (value: FolderImportProgress) => void = () => {}) =>
        withResult(() => folderImport.confirm(owner, input, progress)),
      cancel: (owner?: string, id?: string) => withResult(() => folderImport.cancel(owner, id)),
    },
    reconcileNotes: (noteIds?: string[]) => result(() => external.reconcile(noteIds)),
    locateNoteFile: ({ noteId }: { noteId: string }) => result(async () => {
      async function findFile() {
        assertAvailable(noteId);
        const note = db.prepare('SELECT relative_path FROM notes WHERE id=?').get(noteId) as { relative_path: string } | undefined;
        if (!note) return fail('NOTE_NOT_FOUND');
        if (!isWorkspaceNoteRef(note.relative_path)) return fail('NOTE_LOCATION_UNAVAILABLE');
        try {
          const path = await files.path(note.relative_path, 'notes');
          return (await stat(path)).isFile() ? path : null;
        } catch (cause) {
          if (['ENOENT', 'ENOTDIR'].includes((cause as NodeJS.ErrnoException).code ?? '')) return null;
          return fail('NOTE_LOCATION_UNAVAILABLE');
        }
      }
      const existing = await findFile();
      if (existing) return { path: existing };
      await external.reconcile([noteId]);
      const relocated = await findFile();
      return relocated ? { path: relocated } : fail('NOTE_FILE_MISSING');
    }),
    startWatchingNotes: (): Promise<void> => external.startWatching(async ids => {
      while (maintenance) await maintenance.catch(() => {});
      return library.reconcileNotes(ids);
    }),
    onNotesChanged: (listener: (ids: string[]) => void) => external.subscribe(listener),
    discardCaptured: (input: { materialId: string }): Promise<Result<void>> => {
      // Drain operations already authorized for this overlay before deleting its files.
      const pending = [...commands];
      return result(async () => {
        await Promise.all(pending);
        const row = db.prepare('SELECT in_basket,deleted_at FROM materials WHERE id=?').get(input.materialId) as {in_basket: number; deleted_at: number | null} | undefined;
        if (!row) {
          await discardUnindexedCapture(input.materialId);
          return;
        }
        if (row.in_basket) return fail('CAPTURE_ALREADY_SAVED');
        if (db.prepare('SELECT 1 FROM pending_captures WHERE material_id=?').get(input.materialId)) {
          db.transaction(() => queueMaterialRemoval(input.materialId))();
          await cleanupMaterials();
          return;
        }
        if (row.deleted_at === null) {
          const page = materials.list({ usage: 'all', limit: 1 });
          const removed = await library.connect('capture-discard').materials.remove({ materialIds: [input.materialId], expectedBasketRevision: page.basketRevision });
          if (!removed.ok) return fail(removed.error.code);
          if (removed.value.pendingCount || removed.value.retainedCount) return fail('STORAGE_UNAVAILABLE');
        } else if ((await cleanupMaterials()).pendingCount) return fail('STORAGE_UNAVAILABLE');
      });
    },
    backup: (input: { destination: string }) => withResult(() => maintain(async () => {
      if (!options.dataRoot) return fail('BACKUP_NOT_AVAILABLE');
      await external.reconcile();
      for (const row of db.prepare("SELECT id FROM drafts WHERE target_note_id IS NOT NULL AND lifecycle IN ('active','retained')").all() as { id: string }[]) {
        const draft = getDraft(row.id), state = await external.inspect(draft);
        if (state.kind !== 'unchanged' && state.diskBody !== draft.bodyMarkdown) return fail('EXTERNAL_CONFLICT_PENDING');
      }
      return await backupWorkspace({ db, files, dataRoot: options.dataRoot, destination: input.destination });
    })),
    close() { if (!closed) { external.close(); generation.close(); db.close(); closed = true; } },
    readPreviewImage: (owner: string, input: { previewId: string; imageId: string }) => result(() => generation.readPreviewImage(owner, input)),
    disconnect(owner: string) { for (const [id, lease] of leases) if (lease.owner === owner) leases.delete(id); outputs.releaseOwner(owner); folderImport.disconnect(owner); },
    importCaptured: (input: { importId: string; bytes: Buffer; selection?: RectPx; source?: MaterialSource; materialCollectionId?: string; importKind?: 'screenshot' | 'clipboard' | 'file'; fileName?: string; pendingCapture?: boolean }) => result(async () => {
      const old = db.prepare('SELECT original_asset_id,deleted_at FROM materials WHERE id=?').get(input.importId) as { original_asset_id: string; deleted_at: number | null } | undefined;
      if (old?.deleted_at) return fail('MATERIAL_NOT_FOUND');
      if (old) return { materialId: input.importId, asset: await images.inspect(old.original_asset_id) };
      const source = sourceSchema.parse(input.source ?? {});
      const bytes = input.selection ? await images.cropCaptured(input.bytes, input.selection) : input.bytes;
      const expectedMime = input.fileName && imageMimeForPath(input.fileName);
      if (input.importKind === 'file' && !expectedMime) return fail('IMAGE_FORMAT_UNSUPPORTED');
      // Write the intent before publishing the image so startup also recovers a
      // crash between the atomic file write and the material transaction.
      if (input.pendingCapture) db.prepare('INSERT OR IGNORE INTO pending_captures VALUES (?)').run(input.importId);
      const published = await images.publishOriginal(input.importId, bytes, {
        expectedMime: expectedMime || undefined, screenshot: !input.importKind || input.importKind === 'screenshot',
      });
      db.transaction(() => {
        if (db.prepare('SELECT id FROM materials WHERE id=?').get(input.importId)) return;
        db.prepare('INSERT INTO assets(id,relative_path,width,height,mime) VALUES (?,?,?,?,?)')
          .run(published.id, published.ref, published.width, published.height, published.mime);
        const createdAt = Date.now(), date = new Date(createdAt), pad = (part: number) => String(part).padStart(2, '0');
        const label = input.importKind === 'file' ? 'Imported Image' : input.importKind === 'clipboard' ? 'Clipboard Image' : 'Screenshot';
        const fileName = input.fileName && normalizeMaterialName(basename(input.fileName, extname(input.fileName)));
        const name = fileName || `${label} ${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())} ${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
        db.prepare('INSERT INTO materials(id,original_asset_id,in_basket,basket_order,created_at) VALUES (?,?,0,(SELECT COALESCE(MAX(basket_order),0)+1 FROM materials),?)')
          .run(input.importId, published.id, createdAt);
        db.prepare('UPDATE assets SET material_id=? WHERE id=?').run(input.importId, published.id);
        db.prepare("UPDATE materials SET source_json=?,name=? WHERE id=?").run(JSON.stringify(source), name, input.importId);
        materialCatalog.bindImported(input.importId, input.materialCollectionId);
      })();
      return { materialId: input.importId, asset: await images.inspect(published.id) };
    }),
    inspectAsset: ({ assetId }: { assetId: string }) => result(() => images.inspect(assetId)),
    readAsset: ({ assetId }: { assetId: string }) => result(() => images.read(assetId)),
    connect(owner: string) {
      const own = (draftId: string, leaseId?: string) => {
        const lease = leases.get(draftId);
        if (!lease || lease.owner !== owner || (leaseId && lease.id !== leaseId)) fail('DRAFT_OWNER_CHANGED');
        assertAvailable(getDraft(draftId).targetNoteId);
      };
      return {
        collections: {
          list: (input: Parameters<typeof catalog.list>[0]) => result(() => catalog.list(input)),
          create: (input: Parameters<typeof catalog.create>[0]) => result(() => catalog.create(input)),
          rename: (input: Parameters<typeof catalog.rename>[0]) => result(() => catalog.rename(input)),
          remove: (input: Parameters<typeof catalog.remove>[0]) => result(() => catalog.remove(input)),
          updateMemberships: (input: Parameters<typeof catalog.updateMemberships>[0]) => result(() => catalog.updateMemberships(input)),
        },
        generation: Object.fromEntries(Object.entries(generation.connect(owner)).map(([name, method]) => [name, (input: never) => result<unknown>(() => method(input))])) as {
          [K in keyof ReturnType<typeof generation.connect>]: (input: Parameters<ReturnType<typeof generation.connect>[K]>[0]) => Promise<Result<Awaited<ReturnType<ReturnType<typeof generation.connect>[K]>>>>
        },
        images: {
          inspect: ({ assetId }: { assetId: string }) => result(() => images.inspect(assetId)),
          getSvgSource: ({ materialId }: CommandPayload<'images.getSvgSource'>) => result(() => images.getSvgSource(materials.get({ materialId }).originalAssetId)),
          previewSvg: ({ source }: CommandPayload<'images.previewSvg'>) => result(() => images.previewSvg(source)),
          saveSvg: (input: CommandPayload<'images.saveSvg'>) => withResult(() => maintain(async () => {
            assertWorkspaceCurrent();
            const { materialId, source, expectedRevision } = input;
            const { originalAssetId } = materials.get({ materialId });
            const saved = await images.saveSvg(materialId, originalAssetId, source, expectedRevision, assertWorkspaceCurrent);
            external.notify([]);
            return { ...saved, material: materials.get({ materialId }) };
          }, true)),
          resolveLinks: ({ draftId, urls }: { draftId: string; urls: string[] }) => result(() => {
            own(draftId);
            const ref = noteRef(getDraft(draftId).targetNoteId);
            return Promise.all(urls.map(async url => {
              const path = workspaceNoteImagePath(ref, url);
              if (path) {
                try {
                  const inspected = await inspectNoteImage(path);
                  if (inspected) return { url, asset: null, misplacedPath: path, movable: inspected.movable };
                } catch { /* Only report a confirmed file within the notes directory. */ }
              }
              return { url, asset: images.resolveLink(ref, url) };
            }));
          }),
          moveFromNotes: (input: CommandPayload<'images.moveFromNotes'>) => withResult(() =>
            maintain(() => moveNoteImage(input, () => own(input.draftId, input.leaseId)), true)),
          prepareOutput: (input: Parameters<typeof outputs.prepare>[1]) => result(() => outputs.prepare(owner, input)),
          completeOutput: (input: Parameters<typeof outputs.complete>[1]) => result(() => outputs.complete(owner, input)),
        },
        basket: {
          list: (input: Parameters<typeof materials.list>[0]) => result(() => materials.list(input)),
          update: (input: Parameters<typeof materials.update>[0]) => result(() => materials.update(input)),
        },
        materialCollections: {
          list: (input: Record<string, never>) => result(() => materialCatalog.list(input)),
          create: (input: { name: string }) => result(() => materialCatalog.create(input)),
          rename: (input: { collectionId: string; name: string }) => result(() => materialCatalog.rename(input)),
          remove: (input: { collectionId: string }) => result(() => materialCatalog.remove(input)),
          updateMemberships: (input: Parameters<typeof materialCatalog.updateMemberships>[0]) => result(() => materialCatalog.updateMemberships(input)),
        },
        materials: {
          remove: (input: { materialIds: string[]; expectedBasketRevision: number; retainedAssetIds?: string[] }) => result(async () => {
            if (!input.materialIds.length || new Set(input.materialIds).size !== input.materialIds.length) return fail('INVALID_SELECTION');
            await external.reconcile(undefined, true);
            const page = materials.list({ usage: 'all', limit: 1 });
            if (page.basketRevision !== input.expectedBasketRevision) return fail('BASKET_STALE');
            for (const id of input.materialIds) if (materials.get({ materialId: id }).used) return fail('MATERIAL_IN_USE');
            db.transaction(() => {
              for (const id of input.materialIds) queueMaterialRemoval(id);
              db.prepare("UPDATE library_meta SET value=value+1 WHERE key='basket_revision'").run();
            })();
            return { removed: input.materialIds.length, ...await cleanupMaterials(input.retainedAssetIds) };
          }),
          get: (input: Parameters<typeof materials.get>[0]) => result(() => materials.get(input)),
          search: (input: Parameters<typeof materials.search>[0]) => result(() => materials.search(input)),
          rename: (input: Parameters<typeof materials.rename>[0]) => result(() => materials.rename(input)),
          updateAnnotations: (input: Parameters<typeof materials.updateAnnotations>[0]) => result(() => materials.updateAnnotations(input)),
          setStatus: (input: Parameters<typeof materials.setStatus>[0]) => result(() => materials.setStatus(input)),
          prepareDraft: (input: { orderedMaterialIds: string[]; expectedEditSeqs: number[]; selectedAssetIds: string[]; trackUsageOnly?: boolean }) => result(async () => {
            const frozen = materials.freeze(input);
            for (const assetId of frozen.attachments) if ((await images.inspect(assetId)).availability !== 'ready') return fail('IMAGE_NOT_READY');
            for (const [id, seed] of seeds) if (seed.expires < Date.now()) seeds.delete(id);
            const seedId = randomUUID();
            seeds.set(seedId, { owner, ...frozen, ...(input.trackUsageOnly ? { inputs: [] } : {}), materialIds: input.orderedMaterialIds, expires: Date.now() + 1_800_000 });
            return { seedId, insertionMarkdown: frozen.insertionMarkdown };
          }),
        },
        drafts: {
          open: (input: { intent: Intent; noteId?: string; seedId?: string; collectionId?: string; organizeMaterials?: true }) => result(async () => {
            const seed = input.seedId ? seeds.get(input.seedId) : undefined;
            if (input.seedId && (!seed || seed.owner !== owner || seed.expires < Date.now())) return fail('SEED_EXPIRED');
            if (input.organizeMaterials && (input.intent !== 'create' || !seed?.attachments.length || input.collectionId)) return fail('INVALID_TARGET');
            const usedSeed = () => {
              if (!seed?.draftId) return;
              const draft = getDraft(seed.draftId);
              if (draft.materialOrganization !== input.organizeMaterials) return fail('INVALID_TARGET');
              return draft;
            };
            const seeded = usedSeed(); if (seeded) return seeded;
            if (input.intent !== 'create' && !input.noteId) return fail('NOTE_REQUIRED');
            if (input.intent === 'create' && input.noteId) return fail('INVALID_TARGET');
            if (input.noteId) {
              assertAvailable(input.noteId);
              const existing = db.prepare("SELECT id FROM drafts WHERE target_note_id=? AND lifecycle IN ('active','retained')")
                .get(input.noteId) as { id: string } | undefined;
              if (existing) {
                const found = getDraft(existing.id);
                if (found.intent !== input.intent || seed) return fail('EXISTING_DRAFT');
                db.prepare("UPDATE drafts SET lifecycle='active' WHERE id=?").run(found.id);
                return getDraft(found.id);
              }
            }
            const note = input.noteId ? await getNote(input.noteId).catch(cause => {
              if (input.intent !== 'edit' || !(cause instanceof DomainError && cause.message === 'NOTE_FILE_MISSING' || (cause as NodeJS.ErrnoException).code === 'ENOENT')) throw cause;
              const cached = db.prepare('SELECT title_cache,body_search_cache,updated_at FROM notes WHERE id=?').get(input.noteId) as { title_cache: string; body_search_cache: string; updated_at: number } | undefined;
              if (!cached) return fail('NOTE_NOT_FOUND');
              return { id: input.noteId!, title: cached.title_cache, bodyMarkdown: cached.body_search_cache, updatedAt: cached.updated_at, images: [] } satisfies NoteView;
            }) : null;
            const concurrentSeed = usedSeed(); if (concurrentSeed) return concurrentSeed;
            // File reads above yield; recheck target ownership immediately before insertion.
            if (input.noteId) {
              assertAvailable(input.noteId);
              if (!db.prepare('SELECT id FROM notes WHERE id=?').get(input.noteId)) return fail('NOTE_NOT_FOUND');
              const concurrent = db.prepare("SELECT id,intent FROM drafts WHERE target_note_id=? AND lifecycle IN ('active','retained')")
                .get(input.noteId) as { id: string; intent: Intent } | undefined;
              if (concurrent) {
                if (concurrent.intent !== input.intent || seed) return fail('EXISTING_DRAFT');
                db.prepare("UPDATE drafts SET lifecycle='active' WHERE id=?").run(concurrent.id);
                return getDraft(concurrent.id);
              }
            }
            const draft: DraftSnapshot = {
              id: randomUUID(), intent: input.intent, targetNoteId: note?.id ?? null, lifecycle: 'active',
              bodyMarkdown: input.organizeMaterials ? seed!.organizationMarkdown : input.intent === 'edit' ? note!.bodyMarkdown : seed?.body ?? '',
              attachmentAssetIds: input.organizeMaterials ? [] : seed?.attachments ?? [],
              editSeq: 0, savedSeq: input.intent === 'edit' ? 0 : null, contextEpoch: 0,
              activeOperationId: null, updatedAt: Date.now(),
              inputMaterialSeqs: seed?.inputs ?? [], decisions: [], selectedAssetIds: seed?.attachments ?? [],
              ...(input.organizeMaterials ? { materialOrganization: input.organizeMaterials } : {}),
            };
            db.transaction(()=>{db.prepare(`INSERT INTO drafts(id,intent,target_note_id,lifecycle,body_markdown,attachment_asset_ids,
              edit_seq,saved_seq,context_epoch,active_operation_id,updated_at,input_material_seqs,decisions_json)
              VALUES (@id,@intent,@targetNoteId,@lifecycle,@bodyMarkdown,@attachments,@editSeq,@savedSeq,@contextEpoch,@activeOperationId,@updatedAt,@inputs,'[]')`)
              .run({ ...draft, attachments: JSON.stringify(draft.attachmentAssetIds), inputs: JSON.stringify(draft.inputMaterialSeqs) });
              if(input.collectionId){if(input.intent!=='create')return fail('INVALID_TARGET');catalog.bindDraft(draft.id,input.collectionId);}
              if (input.organizeMaterials) {
                if (db.prepare(`SELECT 1 FROM material_organizations o JOIN drafts d ON d.id=o.draft_id
                  WHERE d.lifecycle IN ('active','retained') LIMIT 1`).get()) return fail('MATERIAL_ORGANIZATION_ACTIVE');
                db.prepare('INSERT INTO material_organizations(draft_id,groups_json) VALUES (?,?)').run(draft.id, JSON.stringify(seed!.groups));
              }
              if (seed) {
                const promote = db.prepare('DELETE FROM pending_captures WHERE material_id=?');
                for (const id of seed.materialIds) { materials.get({ materialId: id }); promote.run(id); }
              }
            })();
            if (seed) seed.draftId = draft.id;
            if (note) external.loaded(draft.id, note.bodyMarkdown);
            return getDraft(draft.id);
          }),
          getMaterialOrganization: ({ draftId }: { draftId?: string }) => result(() => {
            const row = (draftId ? db.prepare(`SELECT o.draft_id,o.adopted_target_id,d.lifecycle FROM material_organizations o
              JOIN drafts d ON d.id=o.draft_id WHERE o.draft_id=?`).get(draftId) : db.prepare(`SELECT o.draft_id,o.adopted_target_id,d.lifecycle
              FROM material_organizations o JOIN drafts d ON d.id=o.draft_id WHERE d.lifecycle IN ('active','retained') LIMIT 1`).get()) as
              { draft_id: string; adopted_target_id: string | null; lifecycle: DraftSnapshot['lifecycle'] } | undefined;
            if (row?.adopted_target_id) {
              const target = getDraft(row.adopted_target_id);
              if (['active', 'retained'].includes(target.lifecycle)) return { adopted: target };
            }
            return row && ['active','retained'].includes(row.lifecycle) ? { draft: getDraft(row.draft_id) } : null;
          }),
          rememberMaterialSelection: ({ draftId, selection }: { draftId: string; selection: MaterialSelection }) => result(() => {
            own(draftId);
            const source = getDraft(draftId);
            if (!source.materialOrganization || source.lifecycle !== 'active') return fail('INVALID_TARGET');
            const blockIds = new Set(sourceDocument(source.bodyMarkdown).all.map(block => block.id));
            if (selection.blockIds.some(id => !blockIds.has(id)) || selection.assetIds.some(id => !source.selectedAssetIds.includes(id))) return fail('INVALID_SELECTION');
            db.prepare('UPDATE material_organizations SET selection_json=? WHERE draft_id=?').run(JSON.stringify(selection), draftId);
          }),
          adoptMaterialOrganization: (input: MaterialAdoption) => result(async () => {
            if (input.targetDraftId && (input.expectedTargetEditSeq === undefined || input.collectionId) ||
              !input.targetDraftId && input.expectedTargetEditSeq !== undefined) return fail('INVALID_TARGET');
            const fingerprint = hash(Buffer.from(JSON.stringify([input.targetDraftId, input.expectedTargetEditSeq, input.collectionId, input.markdown])));
            const adopted = () => {
              const row = db.prepare('SELECT adopted_target_id,adoption_hash FROM material_organizations WHERE draft_id=?').get(input.draftId) as
                { adopted_target_id: string | null; adoption_hash: string | null } | undefined;
              if (row?.adopted_target_id && row.adoption_hash === fingerprint) return getDraft(row.adopted_target_id);
            };
            const prior = adopted(); if (prior) return prior;
            function verify() {
              own(input.draftId);
              const source = getDraft(input.draftId);
              if (!source.materialOrganization || source.lifecycle !== 'active' || !input.markdown.trim()) return fail('INVALID_TARGET');
              if (!input.targetDraftId) return;
              own(input.targetDraftId);
              const target = getDraft(input.targetDraftId);
              if (target.materialOrganization || target.lifecycle !== 'active' || target.intent === 'append') return fail('INVALID_TARGET');
              if (target.activeOperationId) return fail('DRAFT_LOCKED');
              if (target.editSeq !== input.expectedTargetEditSeq) return fail('STALE_DRAFT');
              return target;
            }
            const target = verify();
            if (target?.targetNoteId) {
              const note = db.prepare('SELECT relative_path FROM notes WHERE id=?').get(target.targetNoteId) as { relative_path: string } | undefined;
              if (!note) return fail('NOTE_NOT_FOUND');
              await external.assertBaseline(target.id, note.relative_path);
            }
            const concurrent = adopted(); if (concurrent) return concurrent;
            const current = verify();
            const priorBody = current?.bodyMarkdown ?? '';
            const markdown = insertMarkdown(priorBody, priorBody.length, input.markdown);
            if (markdown.length > 2_000_000) return fail('REQUEST_TOO_LARGE');
            const destinationId = current?.id ?? randomUUID();
            db.transaction(() => {
              const now = Date.now();
              if (current) db.prepare('UPDATE drafts SET body_markdown=?,edit_seq=edit_seq+1,updated_at=? WHERE id=?').run(markdown, now, destinationId);
              else {
                db.prepare(`INSERT INTO drafts(id,intent,lifecycle,body_markdown,attachment_asset_ids,edit_seq,updated_at)
                  VALUES (?,'create','active',?,'[]',1,?)`).run(destinationId, markdown, now);
                if (input.collectionId) catalog.bindDraft(destinationId, input.collectionId);
              }
              db.prepare("UPDATE drafts SET lifecycle='discarded',context_epoch=context_epoch+1,updated_at=? WHERE id=?").run(Date.now(), input.draftId);
              db.prepare('UPDATE material_organizations SET adopted_target_id=?,adoption_hash=? WHERE draft_id=?').run(destinationId, fingerprint, input.draftId);
              generation.invalidateDraft(input.draftId);
            })();
            leases.delete(input.draftId);
            return getDraft(destinationId);
          }),
          get: ({ draftId }: { draftId: string }) => result(() => getDraft(draftId)),
          list: ({ limit = 50, cursor }: { filter: 'resumable'; limit?: number; cursor?: PageCursor }) => result(() => {
            const size = Math.max(1, Math.min(200, limit));
            const rows = db.prepare(`SELECT id FROM drafts WHERE lifecycle IN ('active','retained')
              AND (@at IS NULL OR updated_at < @at OR (updated_at = @at AND id < @id))
              ORDER BY updated_at DESC,id DESC LIMIT @limit`).all({ at: cursor?.updatedAt ?? null,
                id: cursor?.id ?? '', limit: size + 1 }) as { id: string }[];
            const items: DraftSummary[] = rows.slice(0, size).map(({ id }) => {
              const draft = getDraft(id);
              return { id, title: titleOf(draft.bodyMarkdown), intent: draft.intent, targetNoteId: draft.targetNoteId,
                editSeq: draft.editSeq, savedSeq: draft.savedSeq, activeOperationId: draft.activeOperationId, updatedAt: draft.updatedAt,
                ...(draft.materialOrganization ? { materialOrganization: draft.materialOrganization } : {}) };
            });
            const last = items.at(-1);
            return { items, ...(rows.length > size && last ? { nextCursor: { updatedAt: last.updatedAt, id: last.id } } : {}) };
          }),
          resume: ({ draftId,collectionId }: { draftId: string;collectionId?:string }) => result(() => {
            const draft = getDraft(draftId);
            assertAvailable(draft.targetNoteId);
            if (!['active', 'retained'].includes(draft.lifecycle)) return fail('DRAFT_NOT_RESUMABLE');
            if(collectionId&&draft.intent==='create'&&!draft.targetNoteId){
              if(leases.has(draftId)&&leases.get(draftId)!.owner!==owner)return fail('DRAFT_OWNER_CHANGED');
              catalog.bindDraft(draftId,collectionId);
            }
            db.prepare("UPDATE drafts SET lifecycle='active' WHERE id=?").run(draftId);
            return getDraft(draftId);
          }),
          close: ({ draftId, leaseId, action }: { draftId: string; leaseId: string; action: 'retain' | 'discard' }) => result(async () => {
            own(draftId, leaseId);
            const draft = getDraft(draftId);
            if (action === 'discard' && draft.activeOperationId) return fail('DRAFT_LOCKED');
            const clean = draft.savedSeq !== null && draft.savedSeq === draft.editSeq && !draft.activeOperationId;
            const lifecycle = action === 'discard' ? 'discarded' : clean ? 'closed' : 'retained';
            if (lifecycle === 'discarded' || lifecycle === 'closed') generation.invalidateDraft(draftId, Boolean(draft.targetNoteId));
            db.prepare('UPDATE drafts SET lifecycle=?,context_epoch=context_epoch+?,updated_at=? WHERE id=?')
              .run(lifecycle, action === 'discard' ? 1 : 0, Date.now(), draftId);
            if (lifecycle === 'discarded' || lifecycle === 'closed') external.release(draftId);
            leases.delete(draftId);
            if (draft.targetNoteId && db.prepare("SELECT 1 FROM note_files WHERE note_id=? AND status='missing'").get(draft.targetNoteId)) {
              await external.reconcile([draft.targetNoteId]).catch(() => {});
            }
          }),
          acquireEditor: ({ draftId }: { draftId: string }) => result(() => {
            const draft = getDraft(draftId);
            assertAvailable(draft.targetNoteId);
            if (draft.lifecycle !== 'active') return fail('DRAFT_NOT_RESUMABLE');
            const old = leases.get(draftId);
            if (old && old.owner !== owner) return fail('DRAFT_OWNER_CHANGED');
            const lease = old ?? { id: randomUUID(), owner };
            leases.set(draftId, lease);
            return { leaseId: lease.id, draft };
          }),
          save: (input: { draftId: string; leaseId: string; editSeq: number; content: DraftContent }) => result(() => {
            own(input.draftId, input.leaseId);
            const draft = getDraft(input.draftId);
            if (draft.materialOrganization) return fail('INVALID_TARGET');
            if (draft.activeOperationId) return fail('DRAFT_LOCKED');
            if (draft.lifecycle !== 'active') return fail('DRAFT_NOT_RESUMABLE');
            if (!Number.isSafeInteger(input.editSeq) || input.editSeq < 0) return fail('INVALID_SEQUENCE');
            if (input.editSeq < draft.editSeq) return fail('STALE_DRAFT');
            if (input.editSeq === draft.editSeq) {
              if (draft.bodyMarkdown !== input.content.bodyMarkdown ||
                  JSON.stringify(draft.attachmentAssetIds) !== JSON.stringify(input.content.attachmentAssetIds) ||
                  JSON.stringify(draft.decisions) !== JSON.stringify(input.content.decisions ?? [])) return fail('SEQUENCE_CONFLICT');
              return draft;
            }
            if ((input.content.decisions ?? []).some(item => !draft.inputMaterialSeqs.some(stamp => stamp.materialId === item.materialId)) ||
                new Set((input.content.decisions ?? []).map(item => item.materialId)).size !== (input.content.decisions ?? []).length) return fail('INVALID_DECISION');
            db.prepare('UPDATE drafts SET body_markdown=?, attachment_asset_ids=?, decisions_json=?,edit_seq=?, updated_at=? WHERE id=?')
              .run(input.content.bodyMarkdown, JSON.stringify(input.content.attachmentAssetIds), JSON.stringify(input.content.decisions ?? []), input.editSeq, Date.now(), draft.id);
            return getDraft(draft.id);
          }),
        },
        notes: {
          reassociate: (input: { draftId: string; relativePath: string }) => result(async () => {
            own(input.draftId); const draft = getDraft(input.draftId);
            if (!draft.targetNoteId || draft.activeOperationId || !isWorkspaceNoteRef(input.relativePath)) return fail('INVALID_TARGET');
            await files.path(input.relativePath, 'notes');
            const row = db.prepare('SELECT relative_path FROM notes WHERE id=?').get(draft.targetNoteId) as { relative_path: string };
            let old: Buffer | null; try { old = await files.read(row.relative_path, 'notes'); } catch (cause) { if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause; old = null; }
            if (old) return fail('NOTE_ALREADY_AVAILABLE');
            if (db.prepare('SELECT 1 FROM notes WHERE relative_path=? AND id<>?').get(input.relativePath, draft.targetNoteId)) return fail('NOTE_FILE_IN_USE');
            if (!await files.read(input.relativePath, 'notes')) return fail('NOTE_FILE_MISSING');
            own(input.draftId);
            if (getDraft(draft.id).editSeq !== draft.editSeq) return fail('STALE_DRAFT');
            db.prepare('UPDATE notes SET relative_path=? WHERE id=? AND relative_path=?').run(input.relativePath, draft.targetNoteId, row.relative_path);
            return external.inspect(draft);
          }),
          getExternalRecovery: ({ draftId }: { draftId: string }) => result(() => { own(draftId); return external.recovery(draftId); }),
          rememberExternalMerge: (input: { draftId: string; expectedEditSeq: number; diskRevision: string; bodyMarkdown: string }) => result(() => {
            own(input.draftId); const draft = getDraft(input.draftId);
            if (draft.editSeq !== input.expectedEditSeq) return fail('STALE_DRAFT');
            const row = db.prepare('SELECT resolution_json FROM external_edits WHERE draft_id=?').get(draft.id) as { resolution_json: string | null } | undefined;
            const prior = row?.resolution_json ? JSON.parse(row.resolution_json) : {};
            external.writeJournal(draft.id, { ...prior, pending: true, mergeBody: input.bodyMarkdown, comparedRevision: input.diskRevision, before: prior.before ?? draft, createdAt: Date.now() });
          }),
          getExternalState: ({ draftId }: { draftId: string }) => result(() => { own(draftId); return external.inspect(getDraft(draftId)); }),
          resolveExternalChange: (input: ResolveExternalInput): Promise<Result<ExternalResolution>> => {
            const pending = resolutions.get(input.draftId);
            if (pending) return pending.id === input.resolutionId && pending.owner === owner ? pending.task : withResult(() => fail('WORKSPACE_BUSY'));
            const task = result(async (): Promise<ExternalResolution> => {
            own(input.draftId);
            const draft = getDraft(input.draftId);
            const old = db.prepare('SELECT resolution_json FROM external_edits WHERE draft_id=?').get(draft.id) as { resolution_json: string | null } | undefined;
            const journal = old?.resolution_json ? JSON.parse(old.resolution_json) : null;
            if (journal?.id === input.resolutionId && journal.result) return journal.result as ExternalResolution;
            if (draft.editSeq !== input.expectedEditSeq || draft.activeOperationId) return fail('STALE_DRAFT');
            const state = await external.inspect(draft);
            own(input.draftId);
            const latest = getDraft(draft.id);
            if (state.diskRevision !== input.diskRevision || latest.editSeq !== input.expectedEditSeq || latest.activeOperationId) return fail('EXTERNAL_CHANGE');
            if (input.action === 'copy') {
              const copyApi = library.connect(owner);
              const existingCopy: string | undefined = journal?.id === input.resolutionId ? journal.copyDraftId : undefined;
              const opened = existingCopy ? await copyApi.drafts.get({ draftId: existingCopy }) : await copyApi.drafts.open({ intent: 'create' });
              if (!opened.ok) return fail(opened.error.code);
              const copyBody = (existingCopy ? journal.copyBody : undefined) ?? rewriteMarkdownImages(input.bodyMarkdown ?? draft.bodyMarkdown, url => {
                const ref = noteRef(draft.targetNoteId), match = images.resolveLink(ref, url);
                const assetPath = (match && images.assetRef(match.assetId)) || workspaceAssetPath(ref, url);
                return assetPath ? relativeAssetUrl('notes/copy.md', assetPath) : url;
              });
              external.writeJournal(draft.id, { id: input.resolutionId, before: draft, disk: state.diskBody, createdAt: Date.now(), copyDraftId: opened.value.id, copyBody });
              const editor = await copyApi.drafts.acquireEditor({ draftId: opened.value.id }); if (!editor.ok) return fail(editor.error.code);
              if (opened.value.editSeq === 0) {
                const staged = await copyApi.drafts.save({ draftId: opened.value.id, leaseId: editor.value.leaseId, editSeq: 1,
                  content: { bodyMarkdown: copyBody, attachmentAssetIds: input.attachmentAssetIds ?? draft.attachmentAssetIds } });
                if (!staged.ok) return fail(staged.error.code);
              }
              if (!opened.value.targetNoteId) {
                const saved = await copyApi.notes.save({ draftId: opened.value.id, expectedEditSeq: 1 });
                if (!saved.ok) return fail('SAVE_RETRY_FAILED');
                if (saved.value.state !== 'saved') {
                  if (!existingCopy || !saved.value.allowedActions.includes('retry')) return fail('SAVE_RETRY_FAILED');
                  const recovered = await copyApi.notes.recover({ operationId: saved.value.operationId, expectedAttempt: saved.value.attemptNo, action: 'retry' });
                  if (!recovered.ok || recovered.value.state !== 'applied') return fail('SAVE_RETRY_FAILED');
                }
              }
              const output = { draft: getDraft(opened.value.id), saveAsNew: true };
              if (draft.targetNoteId) db.prepare(`INSERT OR IGNORE INTO note_collection_memberships
                SELECT ?,collection_id FROM note_collection_memberships WHERE note_id=?`).run(output.draft.targetNoteId, draft.targetNoteId);
              external.writeJournal(draft.id, { id: input.resolutionId, before: draft, disk: state.diskBody, createdAt: Date.now(), result: output });
              return output;
            }
            if (state.diskBody === null) return fail('NOTE_FILE_MISSING');
            if (input.action === 'reload') {
              const recovery = db.prepare('SELECT resolution_json FROM external_edits WHERE draft_id=?').get(draft.id) as typeof old;
              if (journal?.pending || recovery?.resolution_json !== old?.resolution_json || latest.editSeq !== latest.savedSeq &&
                (latest.bodyMarkdown !== state.diskBody || latest.attachmentAssetIds.length || latest.decisions.length)) return fail('EXTERNAL_CHANGE');
            }
            if (input.action === 'merge' && typeof input.bodyMarkdown !== 'string') return fail('INVALID_COMMAND');
            const output = db.transaction(() => {
              external.loaded(draft.id, state.diskBody!);
              db.prepare(`UPDATE drafts SET body_markdown=?,intent='edit',attachment_asset_ids='[]',decisions_json='[]',input_material_seqs='[]',
                edit_seq=edit_seq+1,saved_seq=CASE WHEN ? THEN edit_seq+1 ELSE saved_seq END,context_epoch=context_epoch+1,updated_at=? WHERE id=?`)
                .run(input.action === 'merge' ? input.bodyMarkdown : state.diskBody, input.action !== 'merge' ? 1 : 0, Date.now(), draft.id);
              const output = { draft: getDraft(draft.id) };
              if (input.action !== 'reload') external.writeJournal(draft.id, { id: input.resolutionId, before: draft, disk: state.diskBody, createdAt: Date.now(), ...(input.action === 'adopt' ? { result: output } : { pending: true, mergeBody: input.bodyMarkdown }) });
              return output;
            })();
            if (input.action === 'reload') external.reloaded(draft.id);
            if (input.action === 'merge') {
              const saved = await library.connect(owner).notes.save({ draftId: draft.id, expectedEditSeq: output.draft.editSeq });
              if (!saved.ok) return fail(saved.error.code);
              if (saved.value.state !== 'saved') return fail('SAVE_RETRY_FAILED');
              output.draft = getDraft(draft.id);
              external.writeJournal(draft.id, { id: input.resolutionId, before: draft, disk: state.diskBody, createdAt: Date.now(), result: output });
            }
            return output;
            });
            resolutions.set(input.draftId, { id: input.resolutionId, owner, task });
            void task.finally(() => { resolutions.delete(input.draftId); });
            return task;
          },
          remove: ({ noteId, expectedUpdatedAt, expectedFileRevision }: { noteId: string; expectedUpdatedAt: number; expectedFileRevision?: string | null }) => result(async () => {
            const assertCanDelete = () => {
              if (db.prepare("SELECT 1 FROM save_operations WHERE note_id=? AND phase IN ('preparing','prepared')").get(noteId)) return fail('NOTE_SAVE_PENDING');
              const drafts = db.prepare('SELECT id FROM drafts WHERE target_note_id=?').all(noteId) as { id: string }[];
              if (drafts.some(({ id }) => leases.has(id) && leases.get(id)!.owner !== owner)) return fail('NOTE_IN_USE');
            };
            const row = db.prepare('SELECT relative_path,updated_at,body_search_cache FROM notes WHERE id=?').get(noteId) as { relative_path: string; updated_at: number; body_search_cache: string } | undefined;
            if (!row) return { noteId };
            if (row.updated_at !== expectedUpdatedAt) return fail('NOTE_CHANGED');
            assertCanDelete();
            const active = deleting.get(noteId); if (active) return active;
            const bytes = await files.read(row.relative_path, 'notes');
            const concurrent = deleting.get(noteId); if (concurrent) return concurrent;
            assertCanDelete();
            const latest = db.prepare('SELECT updated_at,relative_path FROM notes WHERE id=?').get(noteId) as Pick<typeof row, 'updated_at' | 'relative_path'> | undefined;
            if (!latest || latest.updated_at !== expectedUpdatedAt || latest.relative_path !== row.relative_path) return fail('NOTE_CHANGED');
            const known = db.prepare('SELECT content_hash FROM note_files WHERE note_id=?').get(noteId) as { content_hash: string | null } | undefined;
            const expectedHash = bytes ? hash(bytes) : null;
            if (expectedFileRevision !== undefined && expectedFileRevision !== expectedHash) return fail('NOTE_CHANGED');
            if (bytes && expectedHash !== (known?.content_hash ?? hash(Buffer.from(row.body_search_cache)))) return fail('EXTERNAL_CHANGE');
            db.prepare('INSERT INTO note_deletions(note_id,relative_path,expected_hash) VALUES (?,?,?) ON CONFLICT(note_id) DO UPDATE SET relative_path=excluded.relative_path,expected_hash=excluded.expected_hash').run(noteId, row.relative_path, expectedHash);
            const task = completeDeletion(noteId, row.relative_path, expectedHash).finally(() => deleting.delete(noteId));
            deleting.set(noteId, task); return task;
          }),
          getDeletionInfo: ({ noteId }: { noteId: string }) => result(async () => {
            const { row, bytes } = await readNoteFile(noteId);
            return { noteId, expectedUpdatedAt: row.updated_at, expectedFileRevision: bytes ? hash(bytes) : null };
          }),
          read: ({ noteId }: { noteId: string }) => result(() => getNote(noteId)),
          search: (input: Parameters<typeof catalog.search>[0]) => result(() => catalog.search(input)),
          getOperation: ({ operationId }: { operationId: string }) => result(() => operationView(getOperation(operationId))),
          recover: (input: { operationId: string; expectedAttempt: number; action: 'retry' | 'defer' | 'abortUnwritten' | 'saveAsNew' }) => result(async (): Promise<RecoveryView> => {
            const current = getOperation(input.operationId); own(current.draft_id);
            if (current.attempt_no !== input.expectedAttempt) return { ...recoveryView(operationView(current)), warningCode: 'OPERATION_ATTEMPT_STALE' };
            const active = recovering.get(input.operationId); if (active) return active;
            const task = Promise.resolve().then(async (): Promise<RecoveryView> => {
              let op = getOperation(input.operationId);
              own(op.draft_id);
              if (op.attempt_no !== input.expectedAttempt) return { ...recoveryView(operationView(op)), warningCode: 'OPERATION_ATTEMPT_STALE' };
              if (input.action === 'defer' || op.phase === 'applied') return recoveryView(operationView(op));
              if (running.has(op.operation_id)) return recoveryView(await running.get(op.operation_id)!);
              if (input.action === 'saveAsNew') {
                if (op.phase === 'prepared' && op.target_note_id) {
                  const target = await files.read(op.target_ref, 'notes');
                  const currentHash = target ? hash(target) : null;
                  if (currentHash !== op.expected_hash && currentHash !== op.base_hash) {
                    await releaseConflictingSave(op);
                    op = getOperation(op.operation_id);
                  }
                }
                if (op.recovery_draft_id) return { ...recoveryView(operationView(op)), draftId: op.recovery_draft_id };
                const bytes = op.stage_ref ? await files.read(op.stage_ref) : null;
                const original = getDraft(op.draft_id);
                const frozen = bytes && hash(bytes) === op.expected_hash;
                const body = frozen ? bytes.toString('utf8') : original.bodyMarkdown;
                const attachments = !frozen && op.error_code === 'EXTERNAL_CHANGE' ? original.attachmentAssetIds : [];
                const draftId = db.transaction(() => {
                  const existing = getOperation(op.operation_id).recovery_draft_id;
                  if (existing) return existing;
                  const id = randomUUID();
                  db.prepare(`INSERT INTO drafts(id,intent,lifecycle,body_markdown,attachment_asset_ids,edit_seq,context_epoch,updated_at)
                    VALUES (?,'create','active',?,?,0,0,?)`).run(id, body, JSON.stringify(attachments), Date.now());
                  db.prepare("UPDATE save_operations SET recovery_draft_id=?,pending_effects_json='[]' WHERE operation_id=?").run(id, op.operation_id);
                  if (op.error_code !== 'EXTERNAL_CHANGE') db.prepare("UPDATE drafts SET decisions_json='[]' WHERE id=?").run(op.draft_id);
                  return id;
                })();
                return { ...recoveryView(operationView(op)), draftId,
                  warningCode: bytes ? 'ORIGINAL_MAY_HAVE_BEEN_WRITTEN' : 'RECOVERED_CONTENT_MAY_BE_PARTIAL' };
              }
              if (op.phase === 'prepared' && input.action === 'abortUnwritten') {
                try {
                  const target = await files.read(op.target_ref, 'notes');
                  const currentHash = target ? hash(target) : null;
                  if (target && currentHash === op.expected_hash) return recoveryView(await commitSavedTarget(op));
                  if (currentHash !== op.base_hash) {
                    const view = await releaseConflictingSave(op);
                    return view.state === 'aborted' ? recoveryView(view) : { ...recoveryView(view), state: 'unresolved' };
                  }
                  db.transaction(() => {
                    const changed = db.prepare("UPDATE save_operations SET phase='aborted',error_code='USER_ABORTED_UNWRITTEN' WHERE operation_id=? AND attempt_no=? AND phase='prepared'")
                      .run(op.operation_id, op.attempt_no);
                    if (changed.changes) db.prepare('UPDATE drafts SET active_operation_id=NULL WHERE id=? AND active_operation_id=?').run(op.draft_id, op.operation_id);
                  })();
                  return recoveryView(operationView(getOperation(op.operation_id)));
                } catch { return recoveryView(operationView(op)); }
              }
              if (op.phase === 'aborted' && !needsConflictResolution(op) && input.action === 'retry') {
                const draft = getDraft(op.draft_id);
                if (draft.editSeq !== op.submitted_seq || draft.intent !== op.intent || draft.targetNoteId !== op.target_note_id ||
                    draft.contextEpoch !== op.context_epoch || draft.activeOperationId) return fail('SAVE_RETRY_CONTEXT_CHANGED');
                materials.validateDecisions(draft.inputMaterialSeqs, draft.decisions);
                db.transaction(() => {
                  db.prepare(`UPDATE save_operations SET phase='preparing',attempt_no=attempt_no+1,error_code=NULL,stage_ref=NULL,
                    base_hash=NULL,expected_hash=NULL WHERE operation_id=? AND attempt_no=? AND phase='aborted'`)
                    .run(op.operation_id, op.attempt_no);
                  db.prepare('UPDATE drafts SET active_operation_id=? WHERE id=?').run(op.operation_id, op.draft_id);
                })();
                op = getOperation(op.operation_id);
                return recoveryView(await run(op));
              }
              if (op.phase === 'prepared' && input.action === 'retry') {
                const view = await run(op, () => continuePrepared(op));
                return { ...recoveryView(view),
                  ...(['TARGET_CHANGED', 'STAGE_NOT_AVAILABLE'].includes(view.errorCode ?? '') ? { state: 'unresolved' as const } : {}) };
              }
              return recoveryView(operationView(op));
            });
            recovering.set(input.operationId, task);
            try { return await task; } finally { recovering.delete(input.operationId); }
          }),
          save: ({ draftId, expectedEditSeq }: { draftId: string; expectedEditSeq: number }) => result(async (): Promise<SaveView> => {
            own(draftId);
            const old = db.prepare('SELECT * FROM save_operations WHERE draft_id=? AND submitted_seq=?')
              .get(draftId, expectedEditSeq) as Operation | undefined;
            if (old) return operationView(old);
            const draft = getDraft(draftId);
            if (draft.materialOrganization) return fail('INVALID_TARGET');
            if (draft.editSeq !== expectedEditSeq) return fail('STALE_DRAFT');
            if (draft.activeOperationId) return fail('DRAFT_LOCKED');
            if (draft.targetNoteId) {
              const target = db.prepare('SELECT relative_path FROM notes WHERE id=?').get(draft.targetNoteId) as { relative_path: string } | undefined;
              if (!target) return fail('NOTE_NOT_FOUND');
              await external.assertBaseline(draft.id, target.relative_path, draft.bodyMarkdown);
              own(draftId);
              const duplicate = db.prepare('SELECT * FROM save_operations WHERE draft_id=? AND submitted_seq=?').get(draftId, expectedEditSeq) as Operation | undefined;
              if (duplicate) return running.get(duplicate.operation_id) ?? operationView(duplicate);
              if (getDraft(draftId).editSeq !== expectedEditSeq) return fail('STALE_DRAFT');
              if (getDraft(draftId).activeOperationId) return fail('DRAFT_LOCKED');
            }
            const effects = materials.validateDecisions(draft.inputMaterialSeqs, draft.decisions);
            const noteId = draft.targetNoteId ?? randomUUID();
            const existing = db.prepare('SELECT relative_path FROM notes WHERE id=?').get(noteId) as { relative_path: string } | undefined;
            const safeTitle = Array.from(titleOf(draft.bodyMarkdown)).filter(char => char.charCodeAt(0) >= 32)
              .join('').replace(/[<>:"/\\|?*]/g, '_').slice(0, 60);
            const ref = existing?.relative_path ?? `notes/${safeTitle}--${noteId}.md`;
            const id = randomUUID();
            db.transaction(() => {
              db.prepare(`INSERT INTO save_operations(operation_id,draft_id,submitted_seq,intent,target_note_id,context_epoch,note_id,target_ref,phase,pending_effects_json)
                VALUES (?,?,?,?,?,?,?,?,'preparing',?)`).run(id, draftId, expectedEditSeq, draft.intent, draft.targetNoteId, draft.contextEpoch, noteId, ref, JSON.stringify(effects));
              db.prepare('UPDATE drafts SET active_operation_id=? WHERE id=?').run(id, draftId);
            })();
            return run(getOperation(id));
          }),
        },
      };
    },
  };
  return library;
}

export type Library = Awaited<ReturnType<typeof openLibrary>>;
export type LibrarySession = ReturnType<Library['connect']>;
