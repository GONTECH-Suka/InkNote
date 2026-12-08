import { createReadStream, createWriteStream, mkdirSync, renameSync, rmdirSync } from 'node:fs';
import { mkdir, open, readdir, realpath, rename, rm, stat, utimes, type FileHandle } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip, createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import Database from 'better-sqlite3';
import { z } from 'zod';
import { LibraryFiles, hash, isWorkspaceNoteRef, type FileSystem } from './files';
import { BusinessError } from '../errors';
import { discardWorkspaceStorage, openWorkspaceStorage } from './workspaces';
import { LIBRARY_SCHEMA_VERSION } from './database';
import { materialSelectionSchema, materialSourceGroupSchema } from '../../shared/material-organization';
import { readWorkspaceData, workspaceTables, type WorkspaceData } from './workspace-data';
import { annotationSchema, sourceSchema } from '../../shared/annotations';
import { markdownImages } from '../../shared/markdown';

function fail(code: string): never { throw new BusinessError(code); }
const maxRecordLength = 64 * 1024 * 1024;
const fileChunkSize = 1024 * 1024;
const isInside = (root: string, path: string) => { const ref = relative(root, path); return ref === '' || ref !== '..' && !ref.startsWith(`..${sep}`) && !isAbsolute(ref); };
const portableRef = (ref: string) => !ref.includes('\\') && !ref.includes(':') && !ref.includes('\0') &&
  !ref.split('/').some(part => !part || part === '.' || part === '..') &&
  (/^(notes|assets)\/.+/.test(ref) || isWorkspaceNoteRef(ref) || /^\.staging\/generation-results\/[a-f0-9-]{36}\.json$/.test(ref));
const rowSchema = z.record(z.string(), z.union([z.string(), z.number().finite(), z.null()]));
const fileScope = (ref: string) => {
  const folder = ref.split('/')[0];
  return folder === 'assets' ? 'assets' : folder === 'notes' || isWorkspaceNoteRef(ref) ? 'notes' : undefined;
};
function assertUnregistered(db: Database.Database, target: string) {
  const version = Number(db.pragma('user_version', { simple: true }));
  const claim = version >= 3 ? ' AND root_claimed=1' : '';
  if (db.prepare(`SELECT 1 FROM inknote_workspaces WHERE root=? COLLATE NOCASE${claim}`).get(target)) fail('WORKSPACE_TARGET_REGISTERED');
}

// Deleting a material intentionally keeps tombstones for old draft decisions,
// while its unreferenced image files are cleaned up. Those files are not part
// of the live workspace; references from notes, open drafts or candidates still win.
function requiredFiles(data: WorkspaceData): Set<string> {
  const deleted = new Set(data.materials.filter(row => row.deleted_at !== null).map(row => row.id));
  const deletedOriginals = new Set(data.materials.filter(row => deleted.has(row.id)).map(row => row.original_asset_id));
  const needed = new Set(data.assets.filter(row => !deleted.has(row.material_id) && !deletedOriginals.has(row.id)).map(row => row.id));
  for (const row of data.materials) if (!deleted.has(row.id)) needed.add(row.original_asset_id);
  for (const row of data.note_assets) needed.add(row.asset_id);
  for (const row of data.drafts) if (row.lifecycle === 'active' || row.lifecycle === 'retained') {
    for (const id of JSON.parse(String(row.attachment_asset_ids)) as string[]) needed.add(id);
    for (const image of markdownImages(String(row.body_markdown))) needed.add(image.assetId);
  }
  for (const row of data.external_edits) {
    const journal = row.resolution_json ? JSON.parse(String(row.resolution_json)) : null;
    for (const id of journal?.before?.attachmentAssetIds ?? []) needed.add(id);
    for (const body of [row.base_body, journal?.before?.bodyMarkdown, journal?.disk, journal?.mergeBody]) if (typeof body === 'string') for (const image of markdownImages(body)) needed.add(image.assetId);
  }
  for (const row of data.generation_jobs) for (const id of JSON.parse(String(row.asset_ids)) as string[]) needed.add(id);
  return new Set([...data.notes, ...data.assets.filter(row => needed.has(row.id))].map(row => String(row.relative_path)));
}
function validateWorkspaceMetadata(data: WorkspaceData) {
  try {
    const revisions = data.library_meta.filter(row => row.key === 'basket_revision');
    if (revisions.length !== 1 || !Number.isSafeInteger(revisions[0].value) || Number(revisions[0].value) < 0) fail('BACKUP_INVALID');
    const json = (row: WorkspaceData[string][number], key: string, schema: z.ZodType) => schema.parse(JSON.parse(String(row[key])));
    const seq = z.number().int().nonnegative();
    const decision = z.object({ materialId: z.uuid(), decision: z.enum(['adopt','ignore','pending']), expectedEditSeq: seq, expectedStateSeq: seq });
    for (const row of data.materials) { json(row, 'annotations_json', annotationSchema); json(row, 'source_json', sourceSchema); }
    for (const row of data.drafts) {
      json(row, 'attachment_asset_ids', z.array(z.uuid()));
      json(row, 'input_material_seqs', z.array(z.object({ materialId: z.uuid(), editSeq: seq, stateSeq: seq })));
      json(row, 'decisions_json', z.array(decision));
    }
    if (data.material_organizations.length) {
      const drafts = new Map(data.drafts.map(draft => [draft.id, draft]));
      let resumable = 0;
      for (const row of data.material_organizations) {
        z.uuid().parse(row.draft_id);
        z.uuid().nullable().parse(row.adopted_target_id);
        z.string().regex(/^[a-f0-9]{64}$/).nullable().parse(row.adoption_hash);
        const draft = drafts.get(row.draft_id);
        if (!draft || draft.intent !== 'create' || draft.target_note_id !== null || draft.saved_seq !== null || draft.active_operation_id !== null) fail('BACKUP_INVALID');
        if (['active', 'retained'].includes(String(draft.lifecycle)) && ++resumable > 1) fail('BACKUP_INVALID');
        if (row.adopted_target_id !== null && (row.adoption_hash === null || draft.lifecycle !== 'discarded')) fail('BACKUP_INVALID');
        if (row.groups_json !== null) {
          const groups = z.array(materialSourceGroupSchema).max(200).parse(JSON.parse(String(row.groups_json)));
          if (groups.some(group => group.textFrom > group.to || group.to > String(draft.body_markdown).length)) fail('BACKUP_INVALID');
        }
        if (row.selection_json !== null) json(row, 'selection_json', materialSelectionSchema);
      }
    }
    for (const row of data.note_files) {
      z.uuid().parse(row.note_id); z.enum(['present','missing']).parse(row.status);
      z.number().int().nonnegative().parse(row.mtime);
      z.string().regex(/^[a-f0-9]{64}$/).nullable().parse(row.content_hash);
    }
    for (const row of data.external_edits) {
      z.uuid().parse(row.draft_id);
      z.string().nullable().parse(row.base_body);
      z.string().regex(/^[a-f0-9]{64}$/).nullable().parse(row.base_hash);
      if (row.base_body !== null && hash(Buffer.from(String(row.base_body))) !== row.base_hash) fail('BACKUP_INVALID');
      const copy = z.object({ id: z.uuid(), bodyMarkdown: z.string(), attachmentAssetIds: z.array(z.uuid()).max(100) }).passthrough();
      if (row.resolution_json !== null) json(row, 'resolution_json', z.object({ createdAt: z.number().finite().nonnegative(), id: z.uuid().optional(),
        before: copy.optional(), disk: z.string().nullable().optional(), mergeBody: z.string().optional(),
        copyBody: z.string().optional(), copyDraftId: z.uuid().optional(), comparedRevision: z.string().max(100).optional(),
        pending: z.boolean().optional(), resolved: z.boolean().optional(), result: z.object({ draft: copy, saveAsNew: z.boolean().optional() }).passthrough().optional(),
      }).passthrough());
    }
    for (const row of data.generation_jobs) { json(row, 'asset_ids', z.array(z.uuid())); json(row, 'applied_ids', z.array(z.string())); }
    for (const row of data.save_operations) {
      if (row.warnings_json !== null) json(row, 'warnings_json', z.array(z.string()));
      if (row.pending_effects_json !== null) json(row, 'pending_effects_json', z.array(decision.extend({ inputEditSeq: seq })));
      if (row.phase === 'applied') json(row, 'result_json', z.object({ state: z.literal('saved'), noteId: z.uuid(), operationId: z.uuid(), savedSeq: seq }));
    }
  } catch { fail('BACKUP_INVALID'); }
}

async function* filesIn(files: LibraryFiles, ref: string): AsyncGenerator<string> {
  let entries;
  try { entries = await readdir(await files.path(ref, fileScope(ref)), { withFileTypes: true }); }
  catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return; throw cause; }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) fail('PATH_NOT_ALLOWED');
    const child = `${ref}/${entry.name}`;
    if (entry.isDirectory()) yield* filesIn(files, child);
    else if (entry.isFile()) yield child;
    else fail('PATH_NOT_ALLOWED');
  }
}

async function* readBackupFile(files: LibraryFiles, ref: string): AsyncGenerator<Buffer> {
  try {
    const path = await files.path(ref, fileScope(ref));
    yield* createReadStream(path, { highWaterMark: fileChunkSize });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') fail('BACKUP_SOURCE_CHANGED');
    throw cause;
  }
}

export async function backupWorkspace(options: { db: Database.Database; files: LibraryFiles; dataRoot: string; destination: string }) {
  const destination = join(await realpath(dirname(resolve(options.destination))), basename(options.destination));
  const protectedRoots = await Promise.all([
    realpath(options.dataRoot), options.files.path('notes', 'notes'), options.files.path('assets', 'assets'),
  ]);
  if (protectedRoots.some(root => isInside(root, destination))) fail('BACKUP_DESTINATION_INVALID');
  if (options.db.prepare("SELECT 1 FROM save_operations WHERE phase IN ('preparing','prepared')").get() ||
    options.db.prepare("SELECT 1 FROM generation_jobs WHERE state IN ('queued','running','persistencePending')").get() ||
    options.db.prepare('SELECT 1 FROM note_deletions LIMIT 1').get() ||
    options.db.prepare('SELECT 1 FROM pending_captures LIMIT 1').get()) fail('WORKSPACE_BUSY');
  const data = readWorkspaceData(options.db);
  data.generation_jobs = data.generation_jobs.filter(row => row.state === 'completed' && row.candidate_ref !== null && row.test_kind === null);
  data.generation_preview_files = []; data.generation_result_cleanup = [];
  validateWorkspaceMetadata(data);
  const digest = createHash('sha256');
  const captured = new Map<string, string>();
  const notePaths = new Map(data.notes.map(note => [note.id, note.relative_path]));
  const noteHashes = new Map(data.note_files.map(row => [notePaths.get(row.note_id), row.content_hash]));
  const encode = (record: unknown) => {
    const serialized = JSON.stringify(record);
    if (serialized.length > maxRecordLength) fail('BACKUP_RECORD_TOO_LARGE');
    const line = `${serialized}\n`;
    digest.update(line);
    return line;
  };
  async function* records() {
    yield encode({ type: 'header', format: 'InkNoteBackup', version: 2, schemaVersion: LIBRARY_SCHEMA_VERSION });
    for (const table of workspaceTables) for (const row of data[table]) yield encode({ type: 'row', table, row });
    const paths = new Set<string>();
    for (const folder of ['notes', 'assets']) for await (const ref of filesIn(options.files, folder)) paths.add(ref);
    for (const ref of notePaths.values()) if (typeof ref === 'string' && isWorkspaceNoteRef(ref) && !ref.includes('/')) paths.add(ref);
    for (const ref of requiredFiles(data)) if (!paths.has(ref)) fail('BACKUP_SOURCE_CHANGED');
    for (const job of data.generation_jobs) if (typeof job.candidate_ref === 'string') paths.add(job.candidate_ref);
    for (const ref of paths) {
      if (!portableRef(ref)) fail('PATH_NOT_ALLOWED');
      const fileDigest = createHash('sha256');
      yield encode({ type: 'file-start', ref });
      for await (const bytes of readBackupFile(options.files, ref)) {
        fileDigest.update(bytes);
        yield encode({ type: 'file-chunk', bytes: bytes.toString('base64') });
      }
      const fingerprint = fileDigest.digest('hex');
      captured.set(ref, fingerprint);
      if (noteHashes.has(ref) && noteHashes.get(ref) !== fingerprint) fail('BACKUP_SOURCE_CHANGED');
      yield encode({ type: 'file-end', sha256: fingerprint });
    }
    yield `${JSON.stringify({ type: 'end', sha256: digest.digest('hex') })}\n`;
  }
  const temporary = join(dirname(destination), `.inknote-backup-${randomUUID()}.tmp`);
  try {
    await pipeline(Readable.from(records()), createGzip(), createWriteStream(temporary, { flags: 'wx' }));
    for (const [ref, fingerprint] of captured) {
      const current = createHash('sha256');
      for await (const bytes of readBackupFile(options.files, ref)) current.update(bytes);
      if (current.digest('hex') !== fingerprint) fail('BACKUP_SOURCE_CHANGED');
    }
    await rename(temporary, destination);
  } finally { await rm(temporary, { force: true }); }
  return { destination };
}

export async function importWorkspaceBackup(options: { source: string; targetRoot: string; dataRoot: string; fileSystem?: FileSystem }) {
  const target = await realpath(options.targetRoot);
  if ((await readdir(target)).length) fail('WORKSPACE_TARGET_NOT_EMPTY');
  if (isInside(target, resolve(options.dataRoot))) fail('WORKSPACE_LOCATION_INVALID');
  const databasePath = join(options.dataRoot, 'library.sqlite');
  const databaseExists = await stat(databasePath).then(() => true, cause => {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw cause;
  });
  if (databaseExists) {
    const db = new Database(databasePath, { readonly: true, fileMustExist: true });
    try { assertUnregistered(db, target); }
    finally { db.close(); }
  }
  const importRoot = join(options.dataRoot, 'imports', randomUUID());
  // Publish by rename on the target drive; AppData may live on C: while the
  // selected workspace lives on D:. Recovery files still belong to AppData.
  const staging = join(dirname(target), `.inknote-import-${randomUUID()}`);
  await mkdir(importRoot, { recursive: true }); await mkdir(staging);
  const files = new LibraryFiles(staging, options.fileSystem, importRoot);
  const data: WorkspaceData = Object.fromEntries(workspaceTables.map(table => [table, []]));
  const digest = createHash('sha256'), refs = new Set<string>();
  let schemaVersion = 0, formatVersion = 0, ended = false, storage: Awaited<ReturnType<typeof openWorkspaceStorage>> | undefined, published = false;
  let file: { ref: string; handle: FileHandle; digest: ReturnType<typeof createHash> } | undefined;
  const compressed = createReadStream(options.source), unpacked = createGunzip();
  // pipeline propagates source/gzip failures; an explicit rejection handler prevents
  // an unhandled rejection while the line reader is still processing records.
  const pumping = pipeline(compressed, unpacked); void pumping.catch(() => {});
  const lines = createInterface({ input: unpacked, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (line.length > maxRecordLength || ended) fail('BACKUP_INVALID');
      let record: Record<string, unknown>;
      try { record = JSON.parse(line) as Record<string, unknown>; } catch { fail('BACKUP_INVALID'); }
      if (!record || typeof record !== 'object') fail('BACKUP_INVALID');
      if (!schemaVersion) {
        if (record.type !== 'header' || record.format !== 'InkNoteBackup' || record.version !== 1 && record.version !== 2 ||
          ![10, 11, 12, 13, LIBRARY_SCHEMA_VERSION].includes(Number(record.schemaVersion))) fail('BACKUP_NOT_COMPATIBLE');
        formatVersion = record.version;
        schemaVersion = Number(record.schemaVersion);
      } else if (file) {
        if (record.type === 'file-chunk' && typeof record.bytes === 'string' && record.bytes.length <= Math.ceil(fileChunkSize / 3) * 4) {
          const bytes = Buffer.from(record.bytes, 'base64');
          if (!bytes.length || bytes.length > fileChunkSize || bytes.toString('base64') !== record.bytes) fail('BACKUP_INVALID');
          await file.handle.writeFile(bytes);
          file.digest.update(bytes);
        } else if (record.type === 'file-end' && record.sha256 === file.digest.digest('hex')) {
          await file.handle.sync();
          await file.handle.close();
          refs.add(file.ref);
          file = undefined;
        } else fail('BACKUP_INVALID');
      } else if (record.type === 'row') {
        if (typeof record.table !== 'string' || !workspaceTables.includes(record.table as typeof workspaceTables[number])) fail('BACKUP_INVALID');
        const parsed = rowSchema.safeParse(record.row); if (!parsed.success) fail('BACKUP_INVALID');
        data[record.table].push(record.table === 'material_organizations' && schemaVersion === 13
          ? { ...parsed.data, groups_json: null, selection_json: null } : parsed.data);
      } else if (formatVersion === 2 && record.type === 'file-start') {
        const ref = record.ref;
        if (typeof ref !== 'string' || !portableRef(ref) || refs.has(ref)) fail('BACKUP_INVALID');
        if (ref.includes('/')) await files.ensureDirectory(dirname(ref).split(sep).join('/'));
        file = { ref, handle: await open(await files.path(ref, fileScope(ref)), 'wx'), digest: createHash('sha256') };
      } else if (formatVersion === 1 && record.type === 'file') {
        if (typeof record.ref !== 'string' || !portableRef(record.ref) || refs.has(record.ref) || typeof record.bytes !== 'string') fail('BACKUP_INVALID');
        const bytes = Buffer.from(record.bytes, 'base64');
        if (bytes.toString('base64') !== record.bytes || hash(bytes) !== record.sha256) fail('BACKUP_INVALID');
        refs.add(record.ref);
        if (record.ref.includes('/')) await files.ensureDirectory(dirname(record.ref).split(sep).join('/'));
        await files.write(record.ref, bytes, fileScope(record.ref));
      } else if (record.type === 'end') {
        if (record.sha256 !== digest.digest('hex')) fail('BACKUP_INVALID'); ended = true; continue;
      } else fail('BACKUP_INVALID');
      digest.update(`${line}\n`);
    }
    await pumping;
    if (!schemaVersion || !ended) fail('BACKUP_INVALID');
    validateWorkspaceMetadata(data);
    for (const [scope, rows] of [['notes', data.notes], ['assets', data.assets]] as const) {
      for (const row of rows) if (typeof row.relative_path !== 'string' || !portableRef(row.relative_path) || fileScope(row.relative_path) !== scope || scope === 'notes' && !isWorkspaceNoteRef(row.relative_path)) fail('BACKUP_INVALID');
    }
    for (const ref of requiredFiles(data)) if (!refs.has(ref)) fail('BACKUP_INCOMPLETE');
    for (const row of data.generation_jobs) if (row.state !== 'completed' || typeof row.candidate_ref !== 'string' || !refs.has(row.candidate_ref)) fail('BACKUP_INVALID');
    if (data.generation_preview_files.length || data.generation_result_cleanup.length || data.note_deletions.length || data.pending_captures.length ||
      data.save_operations.some(row => ['preparing','prepared'].includes(String(row.phase)))) fail('BACKUP_INVALID');
    const indexedFiles = new Map(data.note_files.map(row => [row.note_id, row]));
    for (const note of data.notes) {
      const indexed = indexedFiles.get(note.id);
      const timestamp = indexed?.status === 'present' ? indexed.mtime : note.updated_at;
      if (typeof timestamp !== 'number' || !Number.isSafeInteger(timestamp) || timestamp < 0) fail('BACKUP_INVALID');
      const path = await files.path(String(note.relative_path), 'notes');
      await utimes(path, timestamp / 1000, timestamp / 1000);
      if (indexed?.status === 'present') indexed.mtime = Math.trunc((await stat(path)).mtimeMs);
    }
    storage = await openWorkspaceStorage({ root: staging, dataRoot: options.dataRoot, restoreData: data, fileSystem: options.fileSystem });
    for (const ref of refs) if (ref.startsWith('.staging/')) {
      const bytes = await files.read(ref); await storage.files.ensureDirectory('.staging/generation-results'); await storage.files.write(ref, bytes!);
    }
    if ((await readdir(target)).length) fail('WORKSPACE_TARGET_NOT_EMPTY');
    const { db, id } = storage;
    db.transaction(() => {
      assertUnregistered(db, target);
      db.prepare('UPDATE inknote_workspaces SET root=? WHERE id=?').run(target, id);
      try { rmdirSync(target); }
      catch (cause) {
        if (['ENOTEMPTY', 'EEXIST'].includes((cause as NodeJS.ErrnoException).code ?? '')) fail('WORKSPACE_TARGET_NOT_EMPTY');
        throw cause;
      }
      try { renameSync(staging, target); published = true; }
      catch (cause) { mkdirSync(target, { recursive: true }); throw cause; }
    }).immediate();
    db.close();
    return { selectedRoot: target };
  } catch (cause) {
    if (storage) {
      if (storage.db.open) storage.db.close();
      if (!published) await discardWorkspaceStorage(options.dataRoot, storage.id);
    }
    if (cause instanceof BusinessError) throw cause;
    const code = (cause as NodeJS.ErrnoException)?.code;
    if (code && ['ENOSPC', 'EACCES', 'EPERM', 'EROFS', 'EIO'].includes(code)) throw new BusinessError(code);
    throw new BusinessError('BACKUP_INVALID');
  } finally {
    lines.close(); unpacked.destroy(); compressed.destroy(); await pumping.catch(() => {});
    await file?.handle.close().catch(() => {});
    // Owned scratch files can be left after a disk error. Their cleanup must
    // not turn a published, usable workspace into a reported import failure.
    await rm(importRoot, { recursive: true, force: true }).catch(() => {});
    if (!published) await rm(staging, { recursive: true, force: true });
  }
}
