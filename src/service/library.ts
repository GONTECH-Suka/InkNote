import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import type { DraftContent, DraftSnapshot, DraftSummary, FrozenDecision, Intent, MaterialStamp, NoteSummary, NoteView, PageCursor, RecoveryView, Result, SaveView } from '../shared/contracts';
import { hash, LibraryFiles, type FileSystem } from './storage/files';
import { markdownImages, markdownTitle } from '../shared/markdown';
import { createImages } from './images';
import { createMaterials } from './materials';
import { BusinessError as DomainError } from './errors';
import { sourceSchema, type MaterialSource } from '../shared/annotations';
import type { RectPx } from '../shared/image-geometry';
import { createImageOutputs } from './images/outputs';
import { createGeneration } from './model/generation';
import { ModelError, type ModelRuntime } from '../shared/model';
import type { createModelTransport } from './model/transport';

const fail = (code: string): never => { throw new DomainError(code); };
async function result<T>(run: () => T | Promise<T>): Promise<Result<T>> {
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

export async function openLibrary(options: { selectedRoot: string; fileSystem?: FileSystem; expectedExisting?: boolean; modelRuntime?: ModelRuntime; modelTransport?: ReturnType<typeof createModelTransport> }) {
  const root = await realpath(options.selectedRoot);
  const files = new LibraryFiles(root, options.fileSystem);
  const databasePath = await files.path('library.sqlite');
  let exists = true;
  try { await stat(databasePath); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    exists = false;
  }
  if (!exists && options.expectedExisting) throw new Error('LIBRARY_DATABASE_MISSING');
  // A directory failure must not leave a newly created, uninitialized database behind.
  if (!exists) for (const name of ['notes', 'assets', 'cache', '.staging/save']) await files.ensureDirectory(name);
  const db = new Database(databasePath);
  let closed = false;
  const version = db.pragma('user_version', { simple: true }) as number;
  const applicationId = db.pragma('application_id', { simple: true }) as number;
  if (version > 7) { db.close(); throw new Error('SCHEMA_TOO_NEW'); }
  if (exists && (applicationId !== 0x494e4b4e || version < 1)) { db.close(); throw new Error('LIBRARY_NOT_COMPATIBLE'); }
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = FULL');
  try {
  if (exists) for (const name of ['notes', 'assets', 'cache', '.staging/save']) await files.ensureDirectory(name);
  if (!version) db.transaction(() => {
    db.exec(`
      CREATE TABLE notes (id TEXT PRIMARY KEY, relative_path TEXT NOT NULL UNIQUE,
        title_cache TEXT NOT NULL, body_search_cache TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE drafts (id TEXT PRIMARY KEY, intent TEXT NOT NULL CHECK(intent IN ('create','edit','append')),
        target_note_id TEXT REFERENCES notes(id), lifecycle TEXT NOT NULL CHECK(lifecycle IN ('active','retained','closed','discarded')),
        body_markdown TEXT NOT NULL, attachment_asset_ids TEXT NOT NULL,
        edit_seq INTEGER NOT NULL CHECK(edit_seq >= 0), saved_seq INTEGER,
        context_epoch INTEGER NOT NULL DEFAULT 0, active_operation_id TEXT, updated_at INTEGER NOT NULL);
      CREATE UNIQUE INDEX one_target_draft ON drafts(target_note_id) WHERE lifecycle IN ('active','retained');
      CREATE TABLE save_operations (operation_id TEXT PRIMARY KEY, draft_id TEXT NOT NULL REFERENCES drafts(id),
        submitted_seq INTEGER NOT NULL, attempt_no INTEGER NOT NULL DEFAULT 0,
        intent TEXT NOT NULL, target_note_id TEXT, context_epoch INTEGER NOT NULL,
        note_id TEXT NOT NULL, target_ref TEXT NOT NULL, phase TEXT NOT NULL,
        base_hash TEXT, expected_hash TEXT, stage_ref TEXT, error_code TEXT, result_json TEXT, recovery_draft_id TEXT, warnings_json TEXT,
        UNIQUE(draft_id,submitted_seq));
      CREATE UNIQUE INDEX one_target_operation ON save_operations(note_id) WHERE phase IN ('preparing','prepared');
      CREATE TABLE assets (id TEXT PRIMARY KEY, relative_path TEXT NOT NULL UNIQUE, width INTEGER NOT NULL,
        height INTEGER NOT NULL,mime TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'original',material_id TEXT REFERENCES materials(id));
      CREATE TABLE materials (id TEXT PRIMARY KEY, original_asset_id TEXT NOT NULL REFERENCES assets(id),
        status TEXT NOT NULL DEFAULT 'pending',edit_seq INTEGER NOT NULL DEFAULT 0,state_seq INTEGER NOT NULL DEFAULT 0,
        in_basket INTEGER NOT NULL DEFAULT 1,basket_order INTEGER NOT NULL,created_at INTEGER NOT NULL);
      CREATE TABLE note_assets (note_id TEXT NOT NULL REFERENCES notes(id),asset_id TEXT NOT NULL REFERENCES assets(id),PRIMARY KEY(note_id,asset_id));
      PRAGMA user_version = 1;
      PRAGMA application_id = 1229867854;
    `);
  })();
  if (version < 2) db.transaction(() => {
    db.exec(`CREATE TABLE library_meta (key TEXT PRIMARY KEY,value INTEGER NOT NULL);
      INSERT INTO library_meta VALUES ('basket_revision',0);
      ALTER TABLE materials ADD COLUMN annotations_json TEXT NOT NULL DEFAULT '{"schemaVersion":1,"items":[],"crops":[]}';
      ALTER TABLE materials ADD COLUMN source_json TEXT NOT NULL DEFAULT '{}';
      ALTER TABLE drafts ADD COLUMN input_material_seqs TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE drafts ADD COLUMN decisions_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE save_operations ADD COLUMN pending_effects_json TEXT;
      PRAGMA user_version = 2;`);
  })();
  if (version < 3) db.transaction(() => {
    db.exec(`ALTER TABLE assets ADD COLUMN generated_edit_seq INTEGER;
      ALTER TABLE assets ADD COLUMN output_spec TEXT;
      CREATE UNIQUE INDEX one_image_output ON assets(material_id,generated_edit_seq,output_spec) WHERE output_spec IS NOT NULL;
      PRAGMA user_version = 3;`);
  })();
  if (version < 4) db.transaction(() => {
    db.exec(`CREATE TABLE note_deletions (note_id TEXT PRIMARY KEY REFERENCES notes(id), relative_path TEXT NOT NULL);
      PRAGMA user_version = 4;`);
  })();
  if (version < 5) db.transaction(() => {
    db.exec(`ALTER TABLE materials ADD COLUMN deleted_at INTEGER;
      CREATE TABLE material_cleanup (asset_id TEXT PRIMARY KEY REFERENCES assets(id),relative_path TEXT NOT NULL);
      PRAGMA user_version=5;`);
  })();
  if (version < 6) db.transaction(() => {
    db.exec(`CREATE TABLE generation_jobs (id TEXT PRIMARY KEY,preview_id TEXT NOT NULL UNIQUE,owner TEXT NOT NULL,
      draft_id TEXT REFERENCES drafts(id) ON DELETE CASCADE,context_epoch INTEGER NOT NULL,source_draft_seq INTEGER NOT NULL,
      state TEXT NOT NULL,candidate_id TEXT NOT NULL,candidate_ref TEXT,error_code TEXT,test_kind TEXT,test_result TEXT);
      CREATE TABLE generation_preview_files (preview_id TEXT NOT NULL,relative_path TEXT PRIMARY KEY);
      PRAGMA user_version=6;`);
  })();
  if (version < 7) db.transaction(() => {
    db.exec(`ALTER TABLE generation_jobs ADD COLUMN applied_ids TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE generation_jobs ADD COLUMN asset_ids TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE generation_jobs ADD COLUMN candidate_quality TEXT NOT NULL DEFAULT 'valid';
      CREATE TABLE generation_result_cleanup (relative_path TEXT PRIMARY KEY);
      PRAGMA user_version=7;`);
  })();
  } catch (error) { db.close(); throw error; }
  const images = createImages(db, files);
  const materials = createMaterials(db);
  const outputs = createImageOutputs(db, images);
  const seeds = new Map<string, { owner: string; attachments: string[]; body: string; inputs: MaterialStamp[]; draftId?: string; expires: number }>();
  const assertAvailable = (noteId: string | null) => {
    if (noteId && db.prepare('SELECT note_id FROM note_deletions WHERE note_id=?').get(noteId)) fail('NOTE_DELETE_PENDING');
  };
  const leases = new Map<string, { id: string; owner: string }>();
  const getDraft = (id: string): DraftSnapshot => {
    const row = db.prepare('SELECT * FROM drafts WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return fail('DRAFT_NOT_FOUND');
    return {
      id: row.id as string, intent: row.intent as Intent, targetNoteId: row.target_note_id as string | null,
      lifecycle: row.lifecycle as DraftSnapshot['lifecycle'], bodyMarkdown: row.body_markdown as string,
      attachmentAssetIds: JSON.parse(row.attachment_asset_ids as string) as string[],
      editSeq: row.edit_seq as number, savedSeq: row.saved_seq as number | null,
      contextEpoch: row.context_epoch as number, activeOperationId: row.active_operation_id as string | null,
      updatedAt: row.updated_at as number,
      inputMaterialSeqs: JSON.parse(row.input_material_seqs as string),
      decisions: JSON.parse(row.decisions_json as string),
      selectedAssetIds: [...new Set([...markdownImages(row.body_markdown as string).map(image => image.assetId),
        ...JSON.parse(row.attachment_asset_ids as string) as string[]])].filter(assetId => db.prepare('SELECT id FROM assets WHERE id=?').get(assetId)),
    };
  };
  const getNote = async (id: string): Promise<NoteView> => {
    assertAvailable(id);
    const row = db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as { relative_path: string; updated_at: number } | undefined;
    if (!row) return fail('NOTE_NOT_FOUND');
    const bytes = await files.read(row.relative_path);
    assertAvailable(id);
    if (!db.prepare('SELECT id FROM notes WHERE id=?').get(id)) return fail('NOTE_NOT_FOUND');
    if (!bytes) return fail('NOTE_FILE_MISSING');
    const bodyMarkdown = bytes.toString('utf8');
    const assetIds = [...new Set(markdownImages(bodyMarkdown).map(image => image.assetId))]
      .filter(assetId => db.prepare('SELECT id FROM assets WHERE id=?').get(assetId));
    const noteImages = await Promise.all(assetIds.map(assetId => images.inspect(assetId)));
    return { id, title: titleOf(bodyMarkdown), bodyMarkdown, updatedAt: row.updated_at, images: noteImages };
  };
  const generation = createGeneration({ db, files, images, getDraft, runtime: options.modelRuntime, transport: options.modelTransport, assertOwner(owner, draftId) {
    const lease = leases.get(draftId); if (!lease || lease.owner !== owner) fail('DRAFT_OWNER_CHANGED');
    const draft = getDraft(draftId); assertAvailable(draft.targetNoteId); if (!['active','retained'].includes(draft.lifecycle)) fail('DRAFT_NOT_RESUMABLE');
  } });
  await generation.recover();
  const getOperation = (id: string): Operation => {
    const row = db.prepare('SELECT * FROM save_operations WHERE operation_id=?').get(id) as Operation | undefined;
    return row ?? fail('OPERATION_NOT_FOUND');
  };
  const operationView = (op: Operation): SaveView => {
    if (op.phase === 'applied') return JSON.parse(op.result_json!) as SaveView;
    return { state: op.phase === 'preparing' ? 'saving' : op.phase === 'prepared' ? 'pendingRecovery' : 'aborted',
      operationId: op.operation_id, attemptNo: op.attempt_no,
      allowedActions: op.phase === 'aborted' ? ['retry'] : op.phase === 'prepared' ? ['retry', 'defer', 'abortUnwritten', 'saveAsNew'] : [],
      ...(op.error_code ? { errorCode: op.error_code } : {}) };
  };
  const finish = (op: Operation, body: string): SaveView => db.transaction(() => {
    const current = getOperation(op.operation_id);
    if (current.attempt_no !== op.attempt_no || current.phase !== 'prepared') return operationView(current);
    const draft = getDraft(op.draft_id);
    const prior = db.prepare('SELECT updated_at FROM notes WHERE id=?').get(op.note_id) as { updated_at: number } | undefined;
    const now = Math.max(Date.now(), (prior?.updated_at ?? 0) + 1);
    db.prepare(`INSERT INTO notes VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      title_cache=excluded.title_cache, body_search_cache=excluded.body_search_cache, updated_at=excluded.updated_at`)
      .run(op.note_id, op.target_ref, titleOf(body), body, now);
    db.prepare('DELETE FROM note_assets WHERE note_id=?').run(op.note_id);
    for (const { assetId } of markdownImages(body)) {
      if (db.prepare('SELECT id FROM assets WHERE id=?').get(assetId))
        db.prepare('INSERT OR IGNORE INTO note_assets VALUES (?,?)').run(op.note_id, assetId);
    }
    const decisionWarnings = materials.applyDecisions(op.pending_effects_json ? JSON.parse(op.pending_effects_json) as FrozenDecision[] : []);
    db.prepare(`UPDATE drafts SET intent='edit',target_note_id=?,body_markdown=?,attachment_asset_ids='[]',input_material_seqs='[]',decisions_json='[]',
      edit_seq=edit_seq+1,saved_seq=edit_seq+1,context_epoch=context_epoch+1,active_operation_id=NULL,
      lifecycle=CASE WHEN lifecycle='retained' THEN 'closed' ELSE lifecycle END,updated_at=? WHERE id=?`)
      .run(op.note_id, body, now, op.draft_id);
    queueMicrotask(() => { if (!closed) void generation.afterSave(op.draft_id).catch(() => {}); });
    const view: SaveView = { state: 'saved', operationId: op.operation_id, attemptNo: op.attempt_no,
      noteId: op.note_id, savedSeq: draft.editSeq + 1, allowedActions: [] };
    const warnings = [...new Set([...(op.warnings_json ? JSON.parse(op.warnings_json) as string[] : []), ...decisionWarnings])];
    if (warnings.length) view.warnings = warnings;
    db.prepare("UPDATE save_operations SET phase='applied',result_json=?,stage_ref=NULL,error_code=NULL,pending_effects_json=NULL WHERE operation_id=? AND attempt_no=?")
      .run(JSON.stringify(view), op.operation_id, op.attempt_no);
    return view;
  })();
  const execute = async (op: Operation): Promise<SaveView> => {
    try {
      const draft = getDraft(op.draft_id);
      const base = await files.read(op.target_ref);
      if (op.intent !== 'create' && !base) return fail('NOTE_FILE_MISSING');
      let body = op.intent === 'append' ? `${base!.toString('utf8')}\n\n${draft.bodyMarkdown}` : draft.bodyMarkdown;
      const oldImages = new Set(base ? markdownImages(base.toString('utf8')).map(image => image.assetId) : []);
      let hasMissingOldImage = false;
      for (const { assetId } of markdownImages(body)) {
        if (!db.prepare('SELECT id FROM assets WHERE id=?').get(assetId)) continue;
        const image = await images.inspect(assetId);
        if (image.availability !== 'ready') {
          if (!oldImages.has(assetId)) return fail('IMAGE_NOT_READY');
          hasMissingOldImage = true;
        }
      }
      const already = new Set(markdownImages(body).map(image => image.assetId));
      const extra: string[] = [];
      for (const assetId of draft.attachmentAssetIds) {
        const image = await images.inspect(assetId);
        if (image.availability !== 'ready') return fail('IMAGE_NOT_READY');
        if (!already.has(assetId)) {
          extra.push(`![截图](../assets/${assetId}.${image.mime === 'image/png' ? 'png' : 'jpg'})`);
          already.add(assetId);
        }
      }
      if (extra.length) body += `${body ? '\n\n' : ''}## 相关图片\n\n${extra.join('\n\n')}`;
      const bytes = Buffer.from(body);
      const stageRef = await files.stage(op.operation_id, op.attempt_no, bytes);
      db.prepare(`UPDATE save_operations SET phase='prepared',base_hash=?,expected_hash=?,stage_ref=?,warnings_json=?
        WHERE operation_id=? AND attempt_no=? AND phase='preparing'`)
        .run(base ? hash(base) : null, hash(bytes), stageRef, hasMissingOldImage ? '["EXISTING_IMAGE_NOT_READY"]' : null, op.operation_id, op.attempt_no);
      op = getOperation(op.operation_id);
      const check = await files.read(op.target_ref);
      if ((check ? hash(check) : null) !== op.base_hash) return operationView(op);
      await files.write(op.target_ref, bytes);
      const saved = finish(op, body);
      await files.cleanStage(stageRef).catch(() => {});
      return saved;
    } catch (error) {
      const current = getOperation(op.operation_id);
      if (current.phase === 'preparing') db.transaction(() => {
        db.prepare("UPDATE save_operations SET phase='aborted',error_code=? WHERE operation_id=? AND attempt_no=?")
          .run(error instanceof DomainError ? error.message : 'SAVE_PREPARATION_FAILED', op.operation_id, op.attempt_no);
        db.prepare('UPDATE drafts SET active_operation_id=NULL WHERE id=? AND active_operation_id=?').run(op.draft_id, op.operation_id);
      })();
      return operationView(getOperation(op.operation_id));
    }
  };
  const running = new Map<string, Promise<SaveView>>();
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
      const target = await files.read(op.target_ref);
      const currentHash = target ? hash(target) : null;
      if (target && currentHash === op.expected_hash) return finish(op, target.toString('utf8'));
      if (currentHash !== op.base_hash) return { ...operationView(op), errorCode: 'TARGET_CHANGED' };
      const stage = op.stage_ref ? await files.read(op.stage_ref) : null;
      if (!stage || hash(stage) !== op.expected_hash) return { ...operationView(op), errorCode: 'STAGE_NOT_AVAILABLE' };
      await files.write(op.target_ref, stage);
      const saved = finish(op, stage.toString('utf8'));
      await files.cleanStage(op.stage_ref!).catch(() => {});
      return saved;
    } catch { return { ...operationView(getOperation(op.operation_id)), errorCode: 'SAVE_RETRY_FAILED' }; }
  };
  // A preparing operation has never been allowed to write its target.
  db.transaction(() => {
    db.prepare("UPDATE drafts SET active_operation_id=NULL WHERE active_operation_id IN (SELECT operation_id FROM save_operations WHERE phase='preparing')").run();
    db.prepare("UPDATE save_operations SET phase='aborted',error_code='PREPARATION_INTERRUPTED' WHERE phase='preparing'").run();
  })();
  const pending = db.prepare("SELECT * FROM save_operations WHERE phase='prepared'").all() as Operation[];
  for (const op of pending) {
    try {
      const target = await files.read(op.target_ref);
      if (target && hash(target) === op.expected_hash) {
        finish(op, target.toString('utf8'));
        if (op.stage_ref) await files.cleanStage(op.stage_ref).catch(() => {});
      }
    } catch { /* Retain the operation and its lock when a file cannot be inspected. */ }
  }
  async function completeDeletion(noteId: string, ref: string) {
    try { await files.removeNote(ref); }
    catch {
      let existing: Buffer | null;
      try { existing = await files.read(ref); } catch { return fail('NOTE_DELETE_PENDING'); }
      if (existing) {
        db.prepare('DELETE FROM note_deletions WHERE note_id=?').run(noteId);
        return fail('NOTE_DELETE_FAILED');
      }
    }
    const drafts = db.prepare('SELECT id FROM drafts WHERE target_note_id=?').all(noteId) as { id: string }[];
    try { db.transaction(() => {
      for (const { id } of drafts) generation.invalidateDraft(id);
      db.prepare('DELETE FROM save_operations WHERE note_id=? OR draft_id IN (SELECT id FROM drafts WHERE target_note_id=?)').run(noteId, noteId);
      db.prepare('DELETE FROM drafts WHERE target_note_id=?').run(noteId);
      db.prepare('DELETE FROM note_assets WHERE note_id=?').run(noteId);
      db.prepare('DELETE FROM note_deletions WHERE note_id=?').run(noteId);
      db.prepare('DELETE FROM notes WHERE id=?').run(noteId);
    })(); } catch { return fail('NOTE_DELETE_PENDING'); }
    for (const { id } of drafts) leases.delete(id);
    return { noteId };
  }
  // The intent is durable before unlink: interruption cannot resurrect a deleted note.
  for (const entry of db.prepare('SELECT * FROM note_deletions').all() as { note_id: string; relative_path: string }[]) {
    await completeDeletion(entry.note_id, entry.relative_path).catch(() => {});
  }
  const deleting = new Map<string, Promise<{ noteId: string }>>();
  async function cleanupMaterials(retained: string[] = []) {
    const protectedIds = new Set([...retained, ...generation.retainedAssetIds()]);
    for (const row of db.prepare("SELECT body_markdown,attachment_asset_ids FROM drafts WHERE lifecycle IN ('active','retained')").all() as { body_markdown: string; attachment_asset_ids: string }[]) {
      for (const image of markdownImages(row.body_markdown)) protectedIds.add(image.assetId);
      for (const id of JSON.parse(row.attachment_asset_ids) as string[]) protectedIds.add(id);
    }
    let retainedCount = 0, pendingCount = 0;
    for (const row of db.prepare('SELECT * FROM material_cleanup').all() as { asset_id: string; relative_path: string }[]) {
      if (protectedIds.has(row.asset_id) || db.prepare('SELECT 1 FROM note_assets WHERE asset_id=? LIMIT 1').get(row.asset_id)) {
        db.prepare('DELETE FROM material_cleanup WHERE asset_id=?').run(row.asset_id); retainedCount++; continue;
      }
      try { await files.removeAsset(row.relative_path); db.prepare('DELETE FROM material_cleanup WHERE asset_id=?').run(row.asset_id); }
      catch { pendingCount++; }
    }
    return { retainedCount, pendingCount };
  }
  await cleanupMaterials();
  return {
    close() { if (!closed) { generation.close(); db.close(); closed = true; } },
    readPreviewImage: (owner: string, input: { previewId: string; imageId: string }) => result(() => generation.readPreviewImage(owner, input)),
    disconnect(owner: string) { for (const [id, lease] of leases) if (lease.owner === owner) leases.delete(id); outputs.releaseOwner(owner); },
    importCaptured: (input: { importId: string; bytes: Buffer; selection?: RectPx; source?: MaterialSource }) => result(async () => {
      const old = db.prepare('SELECT original_asset_id,deleted_at FROM materials WHERE id=?').get(input.importId) as { original_asset_id: string; deleted_at: number | null } | undefined;
      if (old?.deleted_at) return fail('MATERIAL_NOT_FOUND');
      if (old) return { materialId: input.importId, asset: await images.inspect(old.original_asset_id) };
      const source = sourceSchema.parse(input.source ?? {});
      const bytes = input.selection ? await images.cropCaptured(input.bytes, input.selection) : input.bytes;
      const published = await images.publishOriginal(input.importId, bytes);
      db.transaction(() => {
        if (db.prepare('SELECT id FROM materials WHERE id=?').get(input.importId)) return;
        db.prepare('INSERT INTO assets(id,relative_path,width,height,mime) VALUES (?,?,?,?,?)')
          .run(published.id, published.ref, published.width, published.height, published.mime);
        db.prepare('INSERT INTO materials(id,original_asset_id,in_basket,basket_order,created_at) VALUES (?,?,0,(SELECT COALESCE(MAX(basket_order),0)+1 FROM materials),?)')
          .run(input.importId, published.id, Date.now());
        db.prepare('UPDATE assets SET material_id=? WHERE id=?').run(input.importId, published.id);
        db.prepare('UPDATE materials SET source_json=? WHERE id=?').run(JSON.stringify(source), input.importId);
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
        generation: Object.fromEntries(Object.entries(generation.connect(owner)).map(([name, method]) => [name, (input: never) => result<unknown>(() => method(input))])) as {
          [K in keyof ReturnType<typeof generation.connect>]: (input: Parameters<ReturnType<typeof generation.connect>[K]>[0]) => Promise<Result<Awaited<ReturnType<ReturnType<typeof generation.connect>[K]>>>>
        },
        images: {
          prepareOutput: (input: Parameters<typeof outputs.prepare>[1]) => result(() => outputs.prepare(owner, input)),
          completeOutput: (input: Parameters<typeof outputs.complete>[1]) => result(() => outputs.complete(owner, input)),
        },
        basket: {
          list: (input: Parameters<typeof materials.list>[0]) => result(() => materials.list(input)),
          update: (input: Parameters<typeof materials.update>[0]) => result(() => materials.update(input)),
        },
        materials: {
          remove: (input: { materialIds: string[]; expectedBasketRevision: number; retainedAssetIds?: string[] }) => result(async () => {
            const page = materials.list({ usage: 'all', limit: 1 });
            if (page.basketRevision !== input.expectedBasketRevision) return fail('BASKET_STALE');
            if (!input.materialIds.length || new Set(input.materialIds).size !== input.materialIds.length) return fail('INVALID_SELECTION');
            for (const id of input.materialIds) if (materials.get({ materialId: id }).used) return fail('MATERIAL_IN_USE');
            db.transaction(() => {
              for (const id of input.materialIds) {
                db.prepare('UPDATE materials SET deleted_at=?,in_basket=0 WHERE id=?').run(Date.now(), id);
                db.prepare('INSERT OR IGNORE INTO material_cleanup SELECT id,relative_path FROM assets WHERE material_id=? OR id=(SELECT original_asset_id FROM materials WHERE id=?)').run(id, id);
              }
              db.prepare("UPDATE library_meta SET value=value+1 WHERE key='basket_revision'").run();
            })();
            return { removed: input.materialIds.length, ...await cleanupMaterials(input.retainedAssetIds) };
          }),
          get: (input: Parameters<typeof materials.get>[0]) => result(() => materials.get(input)),
          updateAnnotations: (input: Parameters<typeof materials.updateAnnotations>[0]) => result(() => materials.updateAnnotations(input)),
          setStatus: (input: Parameters<typeof materials.setStatus>[0]) => result(() => materials.setStatus(input)),
          prepareDraft: (input: { orderedMaterialIds: string[]; expectedEditSeqs: number[]; selectedAssetIds: string[]; trackUsageOnly?: boolean }) => result(async () => {
            const frozen = materials.freeze(input);
            for (const assetId of frozen.attachments) if ((await images.inspect(assetId)).availability !== 'ready') return fail('IMAGE_NOT_READY');
            for (const [id, seed] of seeds) if (seed.expires < Date.now()) seeds.delete(id);
            const seedId = randomUUID();
            seeds.set(seedId, { owner, ...frozen, ...(input.trackUsageOnly ? { inputs: [] } : {}), expires: Date.now() + 1_800_000 });
            return { seedId };
          }),
        },
        drafts: {
          open: (input: { intent: Intent; noteId?: string; seedId?: string }) => result(async () => {
            const seed = input.seedId ? seeds.get(input.seedId) : undefined;
            if (input.seedId && (!seed || seed.owner !== owner || seed.expires < Date.now())) return fail('SEED_EXPIRED');
            if (seed?.draftId) return getDraft(seed.draftId);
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
            const note = input.noteId ? await getNote(input.noteId) : null;
            if (seed?.draftId) return getDraft(seed.draftId);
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
              bodyMarkdown: input.intent === 'edit' ? note!.bodyMarkdown : seed?.body ?? '', attachmentAssetIds: seed?.attachments ?? [],
              editSeq: 0, savedSeq: input.intent === 'edit' ? 0 : null, contextEpoch: 0,
              activeOperationId: null, updatedAt: Date.now(),
              inputMaterialSeqs: seed?.inputs ?? [], decisions: [], selectedAssetIds: seed?.attachments ?? [],
            };
            db.prepare(`INSERT INTO drafts(id,intent,target_note_id,lifecycle,body_markdown,attachment_asset_ids,
              edit_seq,saved_seq,context_epoch,active_operation_id,updated_at,input_material_seqs,decisions_json)
              VALUES (@id,@intent,@targetNoteId,@lifecycle,@bodyMarkdown,@attachments,@editSeq,@savedSeq,@contextEpoch,@activeOperationId,@updatedAt,@inputs,'[]')`)
              .run({ ...draft, attachments: JSON.stringify(draft.attachmentAssetIds), inputs: JSON.stringify(draft.inputMaterialSeqs) });
            if (seed) seed.draftId = draft.id;
            return draft;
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
                editSeq: draft.editSeq, savedSeq: draft.savedSeq, activeOperationId: draft.activeOperationId, updatedAt: draft.updatedAt };
            });
            const last = items.at(-1);
            return { items, ...(rows.length > size && last ? { nextCursor: { updatedAt: last.updatedAt, id: last.id } } : {}) };
          }),
          resume: ({ draftId }: { draftId: string }) => result(() => {
            const draft = getDraft(draftId);
            assertAvailable(draft.targetNoteId);
            if (!['active', 'retained'].includes(draft.lifecycle)) return fail('DRAFT_NOT_RESUMABLE');
            db.prepare("UPDATE drafts SET lifecycle='active' WHERE id=?").run(draftId);
            return getDraft(draftId);
          }),
          close: ({ draftId, leaseId, action }: { draftId: string; leaseId: string; action: 'retain' | 'discard' }) => result(() => {
            own(draftId, leaseId);
            const draft = getDraft(draftId);
            if (action === 'discard' && draft.activeOperationId) return fail('DRAFT_LOCKED');
            const clean = draft.savedSeq !== null && draft.savedSeq === draft.editSeq && !draft.activeOperationId;
            const lifecycle = action === 'discard' ? 'discarded' : clean ? 'closed' : 'retained';
            if (lifecycle === 'discarded' || lifecycle === 'closed') generation.invalidateDraft(draftId, Boolean(draft.targetNoteId));
            db.prepare('UPDATE drafts SET lifecycle=?,context_epoch=context_epoch+?,updated_at=? WHERE id=?')
              .run(lifecycle, action === 'discard' ? 1 : 0, Date.now(), draftId);
            leases.delete(draftId);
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
          remove: ({ noteId, expectedUpdatedAt }: { noteId: string; expectedUpdatedAt: number }) => result(async () => {
            const row = db.prepare('SELECT relative_path,updated_at FROM notes WHERE id=?').get(noteId) as { relative_path: string; updated_at: number } | undefined;
            if (!row) return { noteId };
            if (row.updated_at !== expectedUpdatedAt) return fail('NOTE_CHANGED');
            if (db.prepare("SELECT operation_id FROM save_operations WHERE note_id=? AND phase IN ('preparing','prepared')").get(noteId)) return fail('NOTE_SAVE_PENDING');
            const drafts = db.prepare('SELECT id FROM drafts WHERE target_note_id=?').all(noteId) as { id: string }[];
            if (drafts.some(({ id }) => leases.has(id) && leases.get(id)!.owner !== owner)) return fail('NOTE_IN_USE');
            const active = deleting.get(noteId); if (active) return active;
            db.prepare('INSERT OR IGNORE INTO note_deletions VALUES (?,?)').run(noteId, row.relative_path);
            const task = completeDeletion(noteId, row.relative_path).finally(() => deleting.delete(noteId));
            deleting.set(noteId, task); return task;
          }),
          read: ({ noteId }: { noteId: string }) => result(() => getNote(noteId)),
          search: ({ query, limit = 50, cursor }: { query: string; limit?: number; cursor?: PageCursor }) => result(() => {
            if (query.length > 200) return fail('QUERY_TOO_LONG');
            const size = Math.max(1, Math.min(200, limit));
            const pattern = `%${query.replace(/[\\%_]/g, '\\$&')}%`;
            const rows = db.prepare(`SELECT id,title_cache,updated_at FROM notes
              WHERE (title_cache LIKE @pattern ESCAPE '\\' OR body_search_cache LIKE @pattern ESCAPE '\\')
              AND (@at IS NULL OR updated_at < @at OR (updated_at = @at AND id < @id))
              ORDER BY updated_at DESC,id DESC LIMIT @limit`).all({ pattern, at: cursor?.updatedAt ?? null,
              id: cursor?.id ?? '', limit: size + 1 }) as { id: string; title_cache: string; updated_at: number }[];
            const items: NoteSummary[] = rows.slice(0, size).map(row => ({ id: row.id, title: row.title_cache, updatedAt: row.updated_at }));
            const last = items.at(-1);
            return { items, ...(rows.length > size && last ? { nextCursor: { updatedAt: last.updatedAt, id: last.id } } : {}) };
          }),
          getOperation: ({ operationId }: { operationId: string }) => result(() => operationView(getOperation(operationId))),
          recover: (input: { operationId: string; expectedAttempt: number; action: 'retry' | 'defer' | 'abortUnwritten' | 'saveAsNew' }) => result(async (): Promise<RecoveryView> => {
            let op = getOperation(input.operationId);
            own(op.draft_id);
            if (op.attempt_no !== input.expectedAttempt) return { ...recoveryView(operationView(op)), warningCode: 'OPERATION_ATTEMPT_STALE' };
            if (input.action === 'defer' || op.phase === 'applied') return recoveryView(operationView(op));
            if (running.has(op.operation_id)) return recoveryView(await running.get(op.operation_id)!);
            if (input.action === 'saveAsNew') {
              if (op.recovery_draft_id) return { ...recoveryView(operationView(op)), draftId: op.recovery_draft_id };
              const bytes = op.stage_ref ? await files.read(op.stage_ref) : null;
              const body = bytes && hash(bytes) === op.expected_hash ? bytes.toString('utf8') : getDraft(op.draft_id).bodyMarkdown;
              const draftId = db.transaction(() => {
                const existing = getOperation(op.operation_id).recovery_draft_id;
                if (existing) return existing;
                const id = randomUUID();
                db.prepare(`INSERT INTO drafts(id,intent,lifecycle,body_markdown,attachment_asset_ids,edit_seq,context_epoch,updated_at)
                  VALUES (?,'create','active',?,'[]',0,0,?)`).run(id, body, Date.now());
                db.prepare("UPDATE save_operations SET recovery_draft_id=?,pending_effects_json='[]' WHERE operation_id=?").run(id, op.operation_id);
                db.prepare("UPDATE drafts SET decisions_json='[]' WHERE id=?").run(op.draft_id);
                return id;
              })();
              return { ...recoveryView(operationView(op)), draftId,
                warningCode: bytes ? 'ORIGINAL_MAY_HAVE_BEEN_WRITTEN' : 'RECOVERED_CONTENT_MAY_BE_PARTIAL' };
            }
            if (op.phase === 'prepared' && input.action === 'abortUnwritten') {
              try {
                const target = await files.read(op.target_ref);
                const currentHash = target ? hash(target) : null;
                if (target && currentHash === op.expected_hash) return recoveryView(finish(op, target.toString('utf8')));
                if (currentHash !== op.base_hash) return { ...recoveryView(operationView(op)), state: 'unresolved' };
                db.transaction(() => {
                  db.prepare("UPDATE save_operations SET phase='aborted',error_code='USER_ABORTED_UNWRITTEN' WHERE operation_id=? AND attempt_no=?")
                    .run(op.operation_id, op.attempt_no);
                  db.prepare('UPDATE drafts SET active_operation_id=NULL WHERE id=? AND active_operation_id=?').run(op.draft_id, op.operation_id);
                })();
                return recoveryView(operationView(getOperation(op.operation_id)));
              } catch { return recoveryView(operationView(op)); }
            }
            if (op.phase === 'aborted' && input.action === 'retry') {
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
          }),
          save: ({ draftId, expectedEditSeq }: { draftId: string; expectedEditSeq: number }) => result(async (): Promise<SaveView> => {
            own(draftId);
            const old = db.prepare('SELECT * FROM save_operations WHERE draft_id=? AND submitted_seq=?')
              .get(draftId, expectedEditSeq) as Operation | undefined;
            if (old) return operationView(old);
            const draft = getDraft(draftId);
            if (draft.editSeq !== expectedEditSeq) return fail('STALE_DRAFT');
            if (draft.activeOperationId) return fail('DRAFT_LOCKED');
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
}

export type Library = Awaited<ReturnType<typeof openLibrary>>;
export type LibrarySession = ReturnType<Library['connect']>;
