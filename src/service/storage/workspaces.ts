import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { copyFile, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { LibraryFiles, type FileSystem } from './files';
import { initializeLibraryDatabase, LIBRARY_SCHEMA_VERSION } from './database';
import { z } from 'zod';
import { copyWorkspaceTree, readWorkspaceData, replaceWorkspaceData, workspaceTables, type WorkspaceData } from './workspace-data';
import { clearedWorkspaceStamp, workspaceIdentityFile, workspaceStamp } from './workspace-location';

const identitySchema = z.object({ format: z.literal('InkNoteWorkspace'), version: z.literal(1), id: z.uuid() }).strict();
const registryVersion = 3;
const registrySchema = `CREATE TABLE inknote_workspaces (
  id TEXT PRIMARY KEY, root TEXT NOT NULL, schema_version INTEGER NOT NULL DEFAULT 0,
  migration_backup TEXT, identity_published INTEGER NOT NULL DEFAULT 0, root_claimed INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX inknote_workspace_current_root ON inknote_workspaces(root COLLATE NOCASE) WHERE root_claimed=1;`;
type WorkspaceRecord = { id: string; root: string; migration_backup: string | null; identity_published: number };
async function exists(path: string) {
  try { await stat(path); return true; } catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return false; throw cause; }
}

// Only identifiers belonging to our fixed schema are rewritten; SQL literals,
// parameters, column names and user data never participate in namespace selection.
const localTables = ['folder_imports', 'folder_import_files'];
const identifiers = new Set<string>([...workspaceTables, ...localTables, ...`one_target_draft one_target_operation one_image_output collection_members notes_modified_order
  material_collection_members materials_created_order`.split(/\s+/)]);
const prefixFor = (id: string) => `w_${id.replaceAll('-', '')}_`;

export async function discardWorkspaceStorage(dataRoot: string, id: string) {
  z.uuid().parse(id);
  const raw = new Database(join(dataRoot, 'library.sqlite'));
  try {
    raw.pragma('foreign_keys=OFF'); raw.transaction(() => {
      dropWorkspaceRows(raw, id);
      raw.prepare('DELETE FROM inknote_workspace_resets WHERE id=?').run(id);
    })();
  } finally { raw.close(); }
  await removeWorkspaceFiles(dataRoot, id);
}

function dropWorkspaceRows(raw: Database.Database, id: string) {
  z.uuid().parse(id);
  for (const table of [...workspaceTables, ...localTables]) raw.exec(`DROP TABLE IF EXISTS ${prefixFor(id)}${table}`);
  raw.prepare('DELETE FROM inknote_workspaces WHERE id=?').run(id);
}

async function removeWorkspaceFiles(dataRoot: string, id: string) {
  z.uuid().parse(id);
  await rm(join(resolve(dataRoot), 'workspaces', id), { recursive: true, force: true });
  const backups = join(resolve(dataRoot), 'migration-backups');
  if (await exists(backups)) for (const name of await readdir(backups)) {
    if (name.startsWith(`${id}-`) && z.uuid().safeParse(name.slice(id.length + 1)).success) {
      await rm(join(backups, name), { recursive: true, force: true });
    }
  }
}

export function workspaceDatabase(raw: Database.Database, id: string): Database.Database {
  const prefix = prefixFor(id);
  const rewrite = (sql: string) => sql.replace(/'(?:''|[^'])*'|--[^\n]*|\/\*[\s\S]*?\*\/|\b[A-Za-z_][A-Za-z_0-9]*\b/g,
    token => identifiers.has(token) ? `${prefix}${token}` : token);
  const execute = (sql: string) => {
    const rewritten = rewrite(sql).replace(/PRAGMA\s+user_version\s*=\s*(\d+)\s*;/gi,
      (_, version) => `UPDATE inknote_workspaces SET schema_version=${Number(version)} WHERE id='${id}';`)
      .replace(/PRAGMA\s+application_id\s*=\s*\d+\s*;/gi, '');
    raw.exec(rewritten); return proxy;
  };
  const proxy = new Proxy(raw, { get(target, key) {
    if (key === 'prepare') return (sql: string) => raw.prepare(rewrite(sql));
    if (key === 'exec') return execute;
    if (key === 'pragma') return (sql: string, options?: unknown) => {
      if (sql === 'user_version') return (raw.prepare('SELECT schema_version FROM inknote_workspaces WHERE id=?').get(id) as {schema_version: number}).schema_version;
      if (sql === 'application_id') return 0x494e4b4e;
      return raw.pragma(rewrite(sql), options as Database.PragmaOptions);
    };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  return proxy;
}

export async function openWorkspaceStorage(options: { root: string; dataRoot: string; fileSystem?: FileSystem; expectedExisting?: boolean; restoreData?: WorkspaceData; reuseClearedPath?: boolean }) {
  const dataRelative = relative(options.root, resolve(options.dataRoot));
  if (!dataRelative || dataRelative !== '..' && !dataRelative.startsWith(`..${sep}`) && !isAbsolute(dataRelative)) throw Error('WORKSPACE_LOCATION_INVALID');
  await mkdir(options.dataRoot, { recursive: true });
  const databasePath = join(options.dataRoot, 'library.sqlite'), existingDatabase = await exists(databasePath);
  const raw = new Database(databasePath);
  let discardOnFailure: string | undefined;
  try {
    const storedVersion = raw.pragma('user_version', { simple: true }) as number;
    if (storedVersion > registryVersion) throw Error('SCHEMA_TOO_NEW');
    if ((existingDatabase || storedVersion > 0) && (raw.pragma('application_id', { simple: true }) !== 0x494e4b4e || storedVersion < 1)) {
      throw Error('LIBRARY_NOT_COMPATIBLE');
    }
    raw.pragma('foreign_keys=ON'); raw.pragma('journal_mode=WAL'); raw.pragma('synchronous=FULL');
    if (storedVersion < registryVersion) raw.transaction(() => {
      const version = raw.pragma('user_version', { simple: true }) as number;
      if (version > registryVersion) throw Error('SCHEMA_TOO_NEW');
      if (version === registryVersion) return;
      if (version > 0) {
        raw.exec('ALTER TABLE inknote_workspaces RENAME TO inknote_workspaces_legacy');
        raw.exec(registrySchema);
        raw.exec(`INSERT INTO inknote_workspaces(id,root,schema_version,migration_backup,identity_published)
          SELECT id,root,schema_version,migration_backup,${version === 1 ? '1' : 'identity_published'} FROM inknote_workspaces_legacy;
          DROP TABLE inknote_workspaces_legacy;`);
      } else {
        raw.exec(registrySchema);
        raw.pragma('application_id=1229867854');
      }
      raw.pragma(`user_version=${registryVersion}`);
    }).immediate();
    raw.exec('CREATE TABLE IF NOT EXISTS inknote_workspace_resets(id TEXT PRIMARY KEY, previous_id TEXT NOT NULL, root_stamp TEXT)');
    const hasResetStamp = () => raw.prepare("SELECT 1 FROM pragma_table_info('inknote_workspace_resets') WHERE name='root_stamp'").get();
    if (!hasResetStamp()) raw.transaction(() => {
      if (!hasResetStamp()) raw.exec('ALTER TABLE inknote_workspace_resets ADD COLUMN root_stamp TEXT');
    }).immediate();
    const workspaceFiles = new LibraryFiles(options.root, options.fileSystem);
    const identityBytes = await workspaceFiles.read(workspaceIdentityFile);
    let identity: z.infer<typeof identitySchema> | undefined;
    if (identityBytes) {
      try { identity = identitySchema.parse(JSON.parse(identityBytes.toString('utf8'))); }
      catch { throw Error('WORKSPACE_IDENTITY_INVALID'); }
    }
    let record = (identity ? raw.prepare('SELECT * FROM inknote_workspaces WHERE id=?').get(identity.id) :
      raw.prepare('SELECT * FROM inknote_workspaces WHERE root_claimed=1 AND root=? COLLATE NOCASE').get(options.root)) as WorkspaceRecord | undefined;
    const reuse = options.reuseClearedPath === true && !options.expectedExisting && !options.restoreData;
    let replaces: string | undefined, clearedStamp: string | undefined;
    if (reuse) {
      clearedStamp = await clearedWorkspaceStamp(options.root);
      if (identity || !record?.identity_published || !clearedStamp) throw Error('WORKSPACE_REUSE_CHANGED');
      replaces = record.id;
      record = raw.prepare(`SELECT w.* FROM inknote_workspaces w JOIN inknote_workspace_resets r ON r.id=w.id
        WHERE r.previous_id=? AND w.root=? COLLATE NOCASE AND w.root_claimed=0 AND w.identity_published=0 ORDER BY w.rowid LIMIT 1`)
        .get(replaces, options.root) as WorkspaceRecord | undefined;
    }
    if (identity && !record) throw Error('WORKSPACE_METADATA_MISSING');
    if (!identity && record?.identity_published) throw Error('WORKSPACE_IDENTITY_MISSING');
    if (record && record.root !== options.root) {
      if (await exists(record.root)) {
        const previousIdentity = await new LibraryFiles(record.root).read(workspaceIdentityFile);
        if (previousIdentity) {
          try { if (identitySchema.parse(JSON.parse(previousIdentity.toString('utf8'))).id === record.id) throw Error('WORKSPACE_COPY_CONFLICT'); }
          catch (cause) { if (cause instanceof Error && cause.message === 'WORKSPACE_COPY_CONFLICT') throw cause; }
        }
      }
    }
    const id = record?.id ?? randomUUID();
    if (!record && (options.restoreData || reuse)) discardOnFailure = id;
    let migrated: WorkspaceData | undefined, backupRoot: string | undefined;
    if (!record && !reuse && await exists(await workspaceFiles.path('library.sqlite'))) {
      const legacy = new Database(await workspaceFiles.path('library.sqlite'), { readonly: true, fileMustExist: true });
      try {
        const version = legacy.pragma('user_version', { simple: true }) as number;
        if (version > LIBRARY_SCHEMA_VERSION) throw Error('SCHEMA_TOO_NEW');
        if (legacy.pragma('application_id', { simple: true }) !== 0x494e4b4e || version < 1) throw Error('LIBRARY_NOT_COMPATIBLE');
        backupRoot = join(options.dataRoot, 'migration-backups', `${id}-${randomUUID()}`);
        await mkdir(backupRoot, { recursive: true });
        await legacy.backup(join(backupRoot, 'library.sqlite'));
        const backupFiles = new LibraryFiles(backupRoot, options.fileSystem);
        for (const ref of ['notes', 'assets', '.staging']) await copyWorkspaceTree(workspaceFiles, backupFiles, ref);
        const workingPath = join(backupRoot, 'upgrade-working.sqlite');
        await copyFile(join(backupRoot, 'library.sqlite'), workingPath);
        const upgraded = initializeLibraryDatabase(new Database(workingPath), true);
        try { migrated = readWorkspaceData(upgraded); }
        finally { upgraded.close(); await rm(workingPath, { force: true }); }
      } finally { legacy.close(); }
    }
    if (!record && options.expectedExisting && !migrated) throw Error('LIBRARY_DATABASE_MISSING');
    const runtimeRoot = join(options.dataRoot, 'workspaces', id);
    await mkdir(runtimeRoot, { recursive: true });
    const files = new LibraryFiles(options.root, options.fileSystem, runtimeRoot);
    for (const ref of ['notes', 'assets', 'cache', '.staging/save']) await files.ensureDirectory(ref);
    if (migrated) await copyWorkspaceTree(workspaceFiles, files, '.staging');
    const db = raw.transaction(() => {
      if (!record) raw.prepare('INSERT INTO inknote_workspaces(id,root,migration_backup,root_claimed) VALUES (?,?,?,?)').run(id, options.root, backupRoot ?? null, reuse ? 0 : 1);
      if (replaces) raw.prepare(`INSERT INTO inknote_workspace_resets(id,previous_id,root_stamp) VALUES (?,?,?)
        ON CONFLICT(id) DO UPDATE SET root_stamp=excluded.root_stamp`).run(id, replaces, clearedStamp);
      const scoped = initializeLibraryDatabase(workspaceDatabase(raw, id), Boolean(record), false);
      if (migrated) replaceWorkspaceData(scoped, migrated);
      if (options.restoreData) replaceWorkspaceData(scoped, options.restoreData);
      if ((raw.pragma('foreign_key_check') as unknown[]).length) throw Error('LIBRARY_NOT_COMPATIBLE');
      return scoped;
    })();
    if (!identity) {
      const bytes = Buffer.from(JSON.stringify({ format: 'InkNoteWorkspace', version: 1, id }));
      if (!reuse) await workspaceFiles.write(workspaceIdentityFile, bytes);
      else {
        const stage = `.staging/${workspaceIdentityFile}`;
        await files.write(stage, bytes);
        if (await clearedWorkspaceStamp(options.root) !== clearedStamp) throw Error('WORKSPACE_REUSE_CHANGED');
        try { await files.publishNew(stage, workspaceIdentityFile); }
        catch (cause) {
          const current = await workspaceFiles.read(workspaceIdentityFile).catch(() => undefined);
          if (current === undefined) discardOnFailure = undefined; // Retry with the same journal when the disk state is uncertain.
          if (!current?.equals(bytes)) {
            if ((cause as NodeJS.ErrnoException).code === 'EEXIST') throw Error('WORKSPACE_REUSE_CHANGED', { cause });
            throw cause;
          }
        }
        discardOnFailure = undefined;
        if (workspaceStamp(options.root) !== clearedStamp) throw Error('WORKSPACE_REUSE_CHANGED');
      }
    }
    const reset = raw.prepare('SELECT previous_id,root_stamp FROM inknote_workspace_resets WHERE id=?').get(id) as
      { previous_id: string; root_stamp: string | null } | undefined;
    if (reset) raw.pragma('foreign_keys=OFF');
    let cleanPrevious = false;
    try {
      raw.transaction(() => {
        if (reset) {
          let marker: z.infer<typeof identitySchema>;
          try { marker = identitySchema.parse(JSON.parse(readFileSync(join(options.root, workspaceIdentityFile), 'utf8'))); }
          catch (cause) { throw Error('WORKSPACE_REUSE_CHANGED', { cause }); }
          if (marker.id !== id) throw Error('WORKSPACE_REUSE_CHANGED');
          const previous = raw.prepare('SELECT root,root_claimed FROM inknote_workspaces WHERE id=?').get(reset.previous_id) as
            { root: string; root_claimed: number } | undefined;
          const sameDirectory = !reset.root_stamp || reset.root_stamp === workspaceStamp(options.root);
          cleanPrevious = !previous || Boolean(sameDirectory && previous.root_claimed && !relative(previous.root, options.root));
          if (previous && cleanPrevious) dropWorkspaceRows(raw, reset.previous_id);
        }
        raw.prepare('UPDATE inknote_workspaces SET root_claimed=0 WHERE root_claimed=1 AND root=? COLLATE NOCASE AND id<>?').run(options.root, id);
        raw.prepare('UPDATE inknote_workspaces SET root=?,identity_published=1,root_claimed=1 WHERE id=?').run(options.root, id);
      }).immediate();
    } finally { if (reset) raw.pragma('foreign_keys=ON'); }
    if (reset) {
      await files.cleanStage(`.staging/${workspaceIdentityFile}`).catch(() => {});
      try {
        if (cleanPrevious) await removeWorkspaceFiles(options.dataRoot, reset.previous_id);
        raw.prepare('DELETE FROM inknote_workspace_resets WHERE id=?').run(id);
      } catch { /* Retry private cache cleanup the next time this workspace opens. */ }
    }
    if (backupRoot || record?.migration_backup) {
      // Retried cleanup never reimports stale legacy data over newer central data.
      for (const ref of ['library.sqlite', 'library.sqlite-wal', 'library.sqlite-shm', 'cache', '.staging']) {
        const path = await workspaceFiles.path(ref); await rm(path, { recursive: ref === 'cache' || ref === '.staging', force: true });
      }
    }
    return { db, files, id, runtimeRoot };
  } catch (cause) {
    if (raw.open) raw.close();
    if (discardOnFailure) await discardWorkspaceStorage(options.dataRoot, discardOnFailure);
    throw cause;
  }
}
