import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, rmdir, stat, statfs, unlink } from 'node:fs/promises';
import { basename, dirname, join, posix } from 'node:path';
import { folderImportId, type FolderImportConfirm, type FolderImportIssue, type FolderImportOutcome,
  type FolderImportPreview, type FolderImportProgress, type ImportedFolder } from '../../shared/folder-import';
import { markdownMetadata } from '../../shared/markdown';
import { assetDirectories } from '../../shared/images';
import { BusinessError } from '../errors';
import type { createImages } from '../images';
import type { createNoteCatalog } from '../note-catalog';
import { hash, type LibraryFiles } from '../storage/files';
import { cancelled, containsPath, importedImageScope, maxImageBytes, maxNoteBytes, missingPath, pathKey, portableName, readFolderSource,
  rewriteImportedNote, samePath, scanFolder, type FolderScan, type ScannedImage } from './folder-scan';
import { noteFileTitle, projectNoteImageUrls } from './projection';

type Publish = <T>(run: () => Promise<T>) => Promise<T>;
type Progress = (progress: FolderImportProgress) => void;
interface Job {
  id: string; owner: string; source: string; sourceKey: string; baseName: string; controller: AbortController;
  phase: 'scan' | 'ready' | 'copy' | 'publish'; expires: number;
  preview?: FolderImportPreview; fingerprint?: string;
}
interface StagedFile { ref: string; publication: string; stage: string; rev: string; modified: number; image?: ScannedImage; note?: { id: string; imageUrls: string[] } }
interface ImportedPath { ref: string; id: string }
interface OwnedFile { ref: string; stage: string | null; device: string; inode: string; stamp: string | null }
const fail = (code: string): never => { throw new BusinessError(code); };
const rows = (message: string) => JSON.parse(message) as FolderImportIssue[];
const stageRoot = (id: string) => `.staging/folder-import/${folderImportId.parse(id)}`;
const publishRoot = (id: string) => `.inknote-import-${folderImportId.parse(id)}`;
const scopes = [assetDirectories.images, assetDirectories.svg, 'notes'] as const;
const assetCategoryRoots = new Set<string>(Object.values(assetDirectories));

export function createFolderImport({ db, files, images, catalog, record, publish, changed, assertWorkspaceCurrent, dataRoot }: {
  db: Database.Database; files: LibraryFiles; images: ReturnType<typeof createImages>; catalog: ReturnType<typeof createNoteCatalog>;
  record(noteId: string, revision: string, mtime: number): void; publish: Publish; changed(ids: string[]): void;
  assertWorkspaceCurrent(): void; dataRoot?: string;
}) {
  db.exec(`CREATE TABLE IF NOT EXISTS folder_imports (
    id TEXT PRIMARY KEY, source_key TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT, refs TEXT, recovery TEXT);
    CREATE TABLE IF NOT EXISTS folder_import_files (
      job_id TEXT NOT NULL, ref TEXT NOT NULL, stage TEXT, device TEXT NOT NULL, inode TEXT NOT NULL, stamp TEXT, PRIMARY KEY(job_id,ref));
    CREATE TEMP TABLE folder_import_note_projection (job_id TEXT NOT NULL, note_id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL);`);
  if (!(db.pragma('table_info(folder_import_files)') as { name: string }[]).some(column => column.name === 'stamp')) {
    db.exec('ALTER TABLE folder_import_files ADD COLUMN stamp TEXT');
  }
  let active: Job | undefined;
  let operation: Promise<FolderImportOutcome> | undefined;

  async function existing(path: string) {
    try { return await lstat(path, { bigint: true }); } catch (cause) { if (!missingPath(cause)) throw cause; return null; }
  }
  const owned = db.prepare('INSERT INTO folder_import_files VALUES (?,?,?,?,?,?)');
  function remember(job: Job, ref: string, stage: string | null, stat: { dev: bigint; ino: bigint; ctimeNs: bigint }) {
    owned.run(job.id, ref, stage, String(stat.dev), String(stat.ino), stage === null ? null : String(stat.ctimeNs));
  }
  const sameFile = (row: OwnedFile, info: { dev: bigint; ino: bigint }) => Boolean(info.ino) && String(info.ino) === row.inode && String(info.dev) === row.device;
  async function cleanStage(id: string) {
    const path = await files.path(stageRoot(id)).catch(cause => { if (!missingPath(cause)) throw cause; return undefined; });
    if (path && await existing(path) && samePath(await realpath(path), path)) await rm(path, { recursive: true, force: true });
  }
  async function recover(id: string, committed: boolean) {
    // An absent root is not evidence that the imported files are gone. Keep
    // the journal and staged bytes so reopening the moved workspace can recover.
    assertWorkspaceCurrent();
    const retained: FolderImportIssue[] = [];
    const holding = publishRoot(id);
    const claimed = db.prepare('SELECT ref,stage,device,inode,stamp FROM folder_import_files WHERE job_id=? ORDER BY length(ref) DESC').all(id) as OwnedFile[];
    const privateRoot = claimed.find(file => file.ref === holding);
    const holdingPath = join(files.root, holding);
    const holdingInfo = await existing(holdingPath);
    const ownsHolding = privateRoot && holdingInfo?.isDirectory() && sameFile(privateRoot, holdingInfo) && samePath(await realpath(holdingPath), holdingPath);
    const notPublished: string[] = [];
    if (ownsHolding) {
      // The shallowest claimed directories are the batches moved by rename.
      // This also recognizes journals from the older flat asset layout.
      const directories = new Set(claimed.filter(file => file.stage === null && file !== privateRoot).map(file => file.ref));
      for (const ref of directories) {
        if (!directories.has(posix.dirname(ref)) && await existing(join(holdingPath, ref))) notPublished.push(ref);
      }
    }
    if (!committed) {
      for (const file of claimed) {
        const scope = file.ref.startsWith('notes/') ? 'notes' : 'assets';
        if (file === privateRoot || notPublished.some(ref => file.ref === ref || file.ref.startsWith(`${ref}/`))) continue;
        try {
          const path = await files.path(file.ref, scope);
          const current = await existing(path);
          if (!current) continue;
          if (!sameFile(file, current) || !samePath(await realpath(path), path)) throw Error('FILE_CHANGED');
          if (file.stage === null) { assertWorkspaceCurrent(); await rmdir(path); continue; }
          const staged = await files.read(file.stage);
          if (!current.isFile() || !staged || current.size !== BigInt(staged.length) || file.stamp !== null && String(current.ctimeNs) !== file.stamp) throw Error('FILE_CHANGED');
          const bytes = await readFile(path);
          if (!staged.equals(bytes)) throw Error('FILE_CHANGED');
          const latest = await existing(path);
          if (latest?.ino !== current.ino || latest?.dev !== current.dev || latest?.ctimeNs !== current.ctimeNs) throw Error('FILE_CHANGED');
          assertWorkspaceCurrent();
          await unlink(path);
        } catch (cause) {
          assertWorkspaceCurrent();
          if (!missingPath(cause)) retained.push({ note: file.ref, reason: 'recovery' });
        }
      }
    }
    assertWorkspaceCurrent();
    if (ownsHolding) await rm(holdingPath, { recursive: true, force: true });
    else if (holdingInfo?.isDirectory() && !privateRoot) await rmdir(holdingPath).catch(() => {});
    assertWorkspaceCurrent();
    await cleanStage(id);
    assertWorkspaceCurrent();
    db.transaction(() => {
      db.prepare('DELETE FROM folder_import_files WHERE job_id=?').run(id);
      if (retained.length) db.prepare('UPDATE folder_imports SET recovery=? WHERE id=?').run(JSON.stringify(retained), id);
      else if (!committed) db.prepare('DELETE FROM folder_imports WHERE id=?').run(id);
    })();
    return retained;
  }

  const resultFor = db.prepare('SELECT result FROM folder_imports WHERE id=?');
  const stageProjection = db.prepare('INSERT INTO folder_import_note_projection VALUES (?,?,?,?)');
  const commitProjection = db.prepare(`INSERT INTO notes (id,relative_path,title_cache,body_search_cache,updated_at)
    SELECT @id,@ref,title,body,@modified FROM folder_import_note_projection WHERE note_id=@id`);
  function completed(id: string, owner: string) {
    const row = resultFor.get(id) as { result: string | null } | undefined;
    if (!row?.result) return undefined;
    // Retries use an unguessable task id. The workbench owner is checked on live jobs.
    if (active?.id === id && active.owner !== owner) return undefined;
    return JSON.parse(row.result) as ImportedFolder;
  }
  async function prior(job: Job, fingerprint: string) {
    const matches = db.prepare('SELECT result,refs FROM folder_imports WHERE source_key=? AND fingerprint=? AND result IS NOT NULL ORDER BY rowid DESC')
      .all(job.sourceKey, fingerprint) as { result: string; refs: string }[];
    for (const row of matches) {
      const receipt = JSON.parse(row.result) as ImportedFolder;
      if (receipt.notes.some(note => !db.prepare('SELECT 1 FROM notes WHERE id=? AND relative_path=?').get(note.id, note.path))) continue;
      const refs = JSON.parse(row.refs) as (string | ImportedPath)[];
      let intact = true;
      for (const entry of refs) {
        const ref = typeof entry === 'string' ? entry : entry.ref;
        if (typeof entry !== 'string' && ref.startsWith('assets/') && !db.prepare('SELECT 1 FROM assets WHERE id=? AND relative_path=?').get(entry.id, ref)) {
          intact = false; break;
        }
        const path = await files.path(ref, ref.startsWith('notes/') ? 'notes' : 'assets').catch(() => null);
        if (!path || !(await existing(path))?.isFile()) { intact = false; break; }
      }
      if (intact) return receipt;
    }
    return undefined;
  }

  async function targetName(base: string) {
    const directories = await Promise.all(['assets', ...scopes].map(async scope => {
      try {
        const path = await files.path(scope);
        if (!samePath(await realpath(path), path)) fail('FOLDER_IMPORT_DESTINATION_CHANGED');
        const names = await readdir(path);
        return scope === 'assets' ? names.filter(name => !assetCategoryRoots.has(`assets/${pathKey(name)}`)) : names;
      } catch (cause) {
        if (scope.startsWith('assets/') && missingPath(cause)) return [];
        throw cause;
      }
    }));
    const paths = db.prepare(`SELECT relative_path FROM notes UNION ALL SELECT relative_path FROM assets
      UNION ALL SELECT target_ref AS relative_path FROM save_operations WHERE phase IN ('preparing','prepared')`).all() as { relative_path: string }[];
    const used = new Set(directories.flat().map(pathKey));
    for (const { relative_path } of paths) {
      const parts = relative_path.split('/');
      const index = assetCategoryRoots.has(`${parts[0]}/${parts[1]}`) ? 2 : 1;
      if (parts.length > index + 1) used.add(pathKey(parts[index]));
    }
    let name = base;
    for (let copy = 2; used.has(pathKey(name)); copy++) name = `${base} (${copy})`;
    return name;
  }
  function collectionName(base: string) {
    const used = new Set(catalog.list({}).map(collection => pathKey(collection.name)));
    let name = base.slice(0, 80);
    for (let copy = 2; used.has(pathKey(name)); copy++) {
      const suffix = ` (${copy})`;
      name = `${base.slice(0, 80 - suffix.length)}${suffix}`;
    }
    return name;
  }
  function check(job: Job) { if (job.controller.signal.aborted) throw cancelled(); }
  async function view(job: Job, scan: FolderScan, name: string): Promise<FolderImportPreview> {
    const previous = await prior(job, scan.fingerprint);
    check(job);
    const recovery = db.prepare('SELECT recovery FROM folder_imports WHERE source_key=? AND recovery IS NOT NULL ORDER BY rowid DESC LIMIT 1')
      .get(job.sourceKey) as { recovery: string } | undefined;
    const recoveryIssues = recovery ? rows(recovery.recovery) : [];
    return { id: job.id, name, collectionName: collectionName(job.baseName), previous, noteCount: scan.notes.length, imageCount: scan.images.length,
      issues: [...recoveryIssues, ...scan.issues].slice(0, 250), issueCount: recoveryIssues.length + scan.issueCount };
  }
  async function scanJob(job: Job, progress: Progress, cachedImages?: ScannedImage[]) {
    const name = await targetName(job.baseName);
    const scan = await scanFolder(job.source, name, images.validateImage, job.controller.signal, progress, cachedImages).catch(cause => {
      if (cause instanceof BusinessError) throw cause;
      return fail('FOLDER_IMPORT_SOURCE_UNREADABLE');
    });
    return { scan, preview: await view(job, scan, name) };
  }
  function ready(job: Job, preview: FolderImportPreview, fingerprint: string) {
    job.phase = 'ready'; job.expires = Date.now() + 30 * 60_000; job.preview = preview; job.fingerprint = fingerprint;
    return preview;
  }
  async function createTargetDirectory(job: Job, holding: string, ref: string, publication: string, created: Set<string>) {
    if (created.has(ref)) return;
    const path = await files.path(`${holding}/${ref}`);
    if (!samePath(await realpath(dirname(path)), dirname(path))) fail('FOLDER_IMPORT_DESTINATION_CHANGED');
    try { await mkdir(path); } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'EEXIST') fail('FOLDER_IMPORT_DESTINATION_CHANGED');
      throw cause;
    }
    const stat = await lstat(path, { bigint: true });
    if (!stat.isDirectory() || !samePath(await realpath(path), path)) fail('FOLDER_IMPORT_DESTINATION_CHANGED');
    if (ref === publication || ref.startsWith(`${publication}/`)) remember(job, ref, null, stat);
    created.add(ref);
  }
  async function stageTarget(job: Job, holding: string, file: StagedFile, dirs: Set<string>) {
    const parts = file.ref.split('/');
    for (let length = 1; length < parts.length; length++) {
      await createTargetDirectory(job, holding, parts.slice(0, length).join('/'), file.publication, dirs);
    }
    const bytes = await files.read(file.stage);
    if (!bytes || hash(bytes) !== file.rev) return fail('FOLDER_IMPORT_FAILED');
    const path = await files.path(`${holding}/${file.ref}`);
    if (!samePath(await realpath(dirname(path)), dirname(path))) return fail('FOLDER_IMPORT_DESTINATION_CHANGED');
    const handle = await open(path, 'wx+').catch(cause => {
      if ((cause as NodeJS.ErrnoException).code === 'EEXIST') return fail('FOLDER_IMPORT_DESTINATION_CHANGED');
      throw cause;
    });
    try {
      await handle.writeFile(bytes);
      await handle.utimes(file.modified / 1000, file.modified / 1000);
      await handle.sync();
      if (hash(await readFile(path)) !== file.rev) fail('FOLDER_IMPORT_DESTINATION_CHANGED');
      const stamp = await handle.stat({ bigint: true });
      remember(job, file.ref, file.stage, stamp);
      return { path: join(files.root, ...file.ref.split('/')), stamp };
    } finally { await handle.close(); }
  }
  async function confirm(job: Job, input: FolderImportConfirm, progress: Progress): Promise<FolderImportOutcome> {
    const { scan, preview } = await scanJob(job, progress);
    if (!preview.noteCount || scan.fingerprint !== job.fingerprint || preview.name !== job.preview?.name ||
        input.createCollection && preview.collectionName !== job.preview?.collectionName || Boolean(preview.previous) !== Boolean(job.preview?.previous)) {
      return { kind: 'review', preview: ready(job, preview, scan.fingerprint) };
    }
    if (preview.previous && !input.copyAgain) return preview.previous;

    const directory = stageRoot(job.id);
    const holding = publishRoot(job.id);
    db.prepare('INSERT INTO folder_imports(id,source_key,fingerprint) VALUES (?,?,?)').run(job.id, job.sourceKey, scan.fingerprint);
    const staged: StagedFile[] = [];
    let committed = false;
    let revised: Awaited<ReturnType<typeof scanJob>> | undefined;
    try {
      await files.ensureDirectory(directory);
      const stagingPath = await files.path(directory);
      const [destination, staging, rootDevice, stageDevice] = await Promise.all([
        statfs(files.root, { bigint: true }), statfs(stagingPath, { bigint: true }), stat(files.root, { bigint: true }), stat(stagingPath, { bigint: true }),
      ]);
      const estimatedBytes = BigInt(scan.notes.reduce((sum, note) => sum + note.size, 0) + scan.images.reduce((sum, image) => sum + image.size, 0));
      const destinationBytes = rootDevice.dev === stageDevice.dev ? estimatedBytes * 2n : estimatedBytes;
      if (destinationBytes > destination.bavail * destination.bsize || estimatedBytes > staging.bavail * staging.bsize) fail('FOLDER_IMPORT_NO_SPACE');
      const total = scan.images.length + scan.notes.length;
      for (const item of [...scan.images, ...scan.notes]) {
        check(job);
        progress({ phase: 'copy', done: staged.length, total });
        const image = 'mime' in item ? item : undefined;
        const stage = `${directory}/${staged.length}.part`;
        const { bytes, modified } = await readFolderSource(job.source, item.ref, image ? maxImageBytes : maxNoteBytes).catch(cause => {
          if (cause instanceof BusinessError || missingPath(cause) || ['EACCES', 'EPERM'].includes((cause as NodeJS.ErrnoException).code ?? '')) {
            return fail('FOLDER_IMPORT_SOURCE_CHANGED');
          }
          throw cause;
        });
        if (hash(bytes) !== item.rev || modified !== item.modified) fail('FOLDER_IMPORT_SOURCE_CHANGED');
        const publication = `${image ? importedImageScope(image.ref) : 'notes'}/${preview.name}`;
        const ref = `${publication}/${item.ref}`;
        const body = 'images' in item ? rewriteImportedNote(bytes.toString('utf8'), item.images, ref, preview.name) : undefined;
        let note: StagedFile['note'];
        if (body !== undefined) {
          const { title, imageUrls } = markdownMetadata(body), id = randomUUID();
          stageProjection.run(job.id, id, noteFileTitle(title, ref), body);
          note = { id, imageUrls };
        }
        const rewritten = body === undefined ? bytes : Buffer.from(body);
        await files.write(stage, rewritten);
        staged.push({ ref, publication, stage, image, note, modified, rev: hash(rewritten) });
      }
      check(job);
      const holdingPath = join(files.root, holding);
      await mkdir(holdingPath);
      remember(job, holding, null, await lstat(holdingPath, { bigint: true }));
      const dirs = new Set<string>();
      const prepared: (StagedFile & Awaited<ReturnType<typeof stageTarget>>)[] = [];
      for (const file of staged) {
        check(job);
        prepared.push({ ...file, ...await stageTarget(job, holding, file, dirs) });
      }
      revised = await scanJob(job, () => {}, scan.images);
      if (revised.scan.fingerprint !== scan.fingerprint || revised.preview.name !== preview.name ||
          input.createCollection && revised.preview.collectionName !== preview.collectionName ||
          revised.preview.previous?.notes[0]?.id !== preview.previous?.notes[0]?.id) fail('FOLDER_IMPORT_SOURCE_CHANGED');
      revised = undefined;
      const commit = async () => {
        check(job);
        if (await targetName(job.baseName) !== preview.name || input.createCollection && collectionName(job.baseName) !== preview.collectionName) {
          return fail('FOLDER_IMPORT_DESTINATION_CHANGED');
        }
        check(job);
        job.phase = 'publish';
        let published = 0;
        progress({ phase: 'publish', done: published, total });
        for (const scope of scopes) {
          const count = scope === 'notes' ? scan.notes.length : scan.images.filter(image => importedImageScope(image.ref) === scope).length;
          if (!count) continue;
          assertWorkspaceCurrent();
          const folder = `${scope}/${preview.name}`;
          const source = await files.path(`${holding}/${folder}`);
          if (scope !== 'notes') await files.ensureDirectory(scope, 'assets');
          const target = await files.path(folder);
          if (!samePath(await realpath(dirname(target)), dirname(target)) || await existing(target)) fail('FOLDER_IMPORT_DESTINATION_CHANGED');
          // Both directories are on the workspace volume. Publishing the completed
          // directory makes its Markdown visible only after its claims are durable.
          assertWorkspaceCurrent();
          await rename(source, target).catch(async cause => {
            if (await existing(target)) return fail('FOLDER_IMPORT_DESTINATION_CHANGED');
            throw cause;
          });
          published += count;
          progress({ phase: 'publish', done: published, total });
        }
        for (const { path, stamp } of prepared) {
          const current = await existing(path);
          if (!current?.isFile() || current.dev !== stamp.dev || current.ino !== stamp.ino || current.size !== stamp.size || current.ctimeNs !== stamp.ctimeNs) {
            fail('FOLDER_IMPORT_DESTINATION_CHANGED');
          }
        }
        assertWorkspaceCurrent();
        const notes: ImportedFolder['notes'] = [];
        const refs: ImportedPath[] = [];
        const result = db.transaction(() => {
          const collection = input.createCollection ? catalog.create({ name: preview.collectionName }) : undefined;
          for (const file of prepared) {
            if (file.image) { refs.push({ id: images.registerExternal(file.ref, file.image, file.modified), ref: file.ref }); continue; }
            const { id, imageUrls } = file.note!;
            const modified = Number(file.stamp.mtimeMs);
            commitProjection.run({ id, ref: file.ref, modified });
            projectNoteImageUrls(db, id, imageUrls, url => images.resolveLink(file.ref, url));
            record(id, file.rev, modified);
            if (collection) db.prepare('INSERT INTO note_collection_memberships VALUES (?,?)').run(id, collection.id);
            notes.push({ id, path: file.ref });
            refs.push({ id, ref: file.ref });
          }
          const result: ImportedFolder = { kind: 'imported', name: preview.name, collectionId: collection?.id, notes,
            noteCount: preview.noteCount, imageCount: preview.imageCount, issues: preview.issues, issueCount: preview.issueCount };
          db.prepare('UPDATE folder_imports SET result=?,refs=? WHERE id=?').run(JSON.stringify(result), JSON.stringify(refs), job.id);
          return result;
        })();
        committed = true;
        changed(notes.map(note => note.id));
        return result;
      };
      const receipt = await publish(() => commit().catch(async cause => {
        const retained = await recover(job.id, committed);
        if (retained.length) return fail('FOLDER_IMPORT_RECOVERY');
        throw cause;
      }));
      await recover(job.id, true).catch(() => {});
      return receipt;
    } catch (cause) {
      const row = db.prepare('SELECT recovery FROM folder_imports WHERE id=?').get(job.id) as { recovery: string | null } | undefined;
      if (row && !row.recovery && !committed) await recover(job.id, false);
      if (cause instanceof BusinessError && ['FOLDER_IMPORT_SOURCE_CHANGED', 'FOLDER_IMPORT_DESTINATION_CHANGED'].includes(cause.message)) {
        const updated = revised ?? await scanJob(job, progress, scan.images);
        return { kind: 'review', preview: ready(job, updated.preview, updated.scan.fingerprint) };
      }
      if (cause instanceof BusinessError) throw cause;
      if ((cause as NodeJS.ErrnoException).code === 'ENOSPC') return fail('FOLDER_IMPORT_NO_SPACE');
      return fail('FOLDER_IMPORT_FAILED');
    } finally { db.prepare('DELETE FROM folder_import_note_projection WHERE job_id=?').run(job.id); }
  }

  function cancel(owner?: string, id?: string) {
    const job = active;
    if (!job || owner && job.owner !== owner || id && job.id !== id) return;
    if (job.phase === 'publish') fail('FOLDER_IMPORT_COMMITTING');
    job.controller.abort();
    if (job.phase === 'ready') active = undefined;
  }
  return {
    async recover() {
      const pending = db.prepare(`SELECT id,result FROM folder_imports WHERE recovery IS NULL AND
        (result IS NULL OR id IN (SELECT job_id FROM folder_import_files))`).all() as { id: string; result: string | null }[];
      for (const row of pending) await recover(row.id, Boolean(row.result));
    },
    async prepare(owner: string, selected: string, progress: Progress) {
      if (active && (active.phase !== 'ready' || active.owner !== owner)) return fail('FOLDER_IMPORT_BUSY');
      const job: Job = { id: randomUUID(), owner, source: selected, sourceKey: '', baseName: '', phase: 'scan', controller: new AbortController(), expires: 0 };
      active = job;
      try {
        const source = await realpath(selected);
        if (!(await lstat(selected)).isDirectory() || !samePath(source, selected) || containsPath(source, files.root) ||
            ['notes', 'assets'].some(folder => containsPath(join(files.root, folder), source)) ||
            dataRoot && (containsPath(dataRoot, source) || containsPath(source, dataRoot))) fail('FOLDER_IMPORT_SOURCE_INVALID');
        if (await existing(join(source, '.inknote-workspace.json')) || await existing(join(source, 'library.sqlite')) &&
            (await existing(join(source, 'notes')))?.isDirectory() && (await existing(join(source, 'assets')))?.isDirectory()) fail('FOLDER_IMPORT_WORKSPACE_SOURCE');
        job.source = source;
        job.sourceKey = hash(Buffer.from(process.platform === 'win32' ? pathKey(source) : source));
        const name = basename(source).trim().slice(0, 80).trimEnd();
        job.baseName = portableName(name) ? name : 'Imported Folder';
        progress({ phase: 'scan', done: 0 });
        const { scan, preview } = await scanJob(job, progress);
        return ready(job, preview, scan.fingerprint);
      } catch (cause) {
        if (active === job) active = undefined;
        if (cause instanceof BusinessError) throw cause;
        return fail('FOLDER_IMPORT_SOURCE_UNREADABLE');
      }
    },
    async confirm(owner: string, input: FolderImportConfirm, progress: Progress) {
      const receipt = completed(input.id, owner);
      if (receipt) return receipt;
      const job = active;
      if (!job || job.id !== input.id || job.owner !== owner) return fail('FOLDER_IMPORT_EXPIRED');
      if (operation) return operation;
      if (job.phase !== 'ready' || Date.now() >= job.expires) return fail('FOLDER_IMPORT_EXPIRED');
      job.phase = 'copy';
      operation = confirm(job, input, progress);
      try { return await operation; }
      finally { operation = undefined; if (active === job && active.phase !== 'ready') active = undefined; }
    },
    cancel,
    disconnect(owner: string) { if (active?.phase !== 'publish') cancel(owner); },
  };
}
