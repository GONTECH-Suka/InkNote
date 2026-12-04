import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { LibraryFiles, type FileSystem } from './files';
import { initializeLibraryDatabase, LIBRARY_SCHEMA_VERSION } from './database';
import { z } from 'zod';
import { copyWorkspaceTree, readWorkspaceData, replaceWorkspaceData, workspaceTables, type WorkspaceData } from './workspace-data';

const identityRef = '.inknote-workspace.json';
const identitySchema = z.object({ format: z.literal('InkNoteWorkspace'), version: z.literal(1), id: z.uuid() }).strict();
async function exists(path: string) {
  try { await stat(path); return true; } catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return false; throw cause; }
}

// Only identifiers belonging to our fixed schema are rewritten; SQL literals,
// parameters, column names and user data never participate in namespace selection.
const identifiers = new Set<string>([...workspaceTables, ...`one_target_draft one_target_operation one_image_output collection_members notes_modified_order
  material_collection_members materials_created_order`.split(/\s+/)]);
const prefixFor = (id: string) => `w_${id.replaceAll('-', '')}_`;

export async function discardWorkspaceStorage(dataRoot: string, id: string) {
  z.uuid().parse(id);
  const raw = new Database(join(dataRoot, 'library.sqlite'));
  try {
    raw.pragma('foreign_keys=OFF'); raw.transaction(() => {
      for (const table of workspaceTables) raw.exec(`DROP TABLE IF EXISTS ${prefixFor(id)}${table}`);
      raw.prepare('DELETE FROM inknote_workspaces WHERE id=?').run(id);
    })();
  } finally { raw.close(); }
  // id is a validated UUID; this owned directory is always within dataRoot/workspaces.
  await rm(join(resolve(dataRoot), 'workspaces', id), { recursive: true, force: true });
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

export async function openWorkspaceStorage(options: { root: string; dataRoot: string; fileSystem?: FileSystem; expectedExisting?: boolean; restoreData?: WorkspaceData }) {
  const dataRelative = relative(options.root, resolve(options.dataRoot));
  if (!dataRelative || dataRelative !== '..' && !dataRelative.startsWith(`..${sep}`) && !isAbsolute(dataRelative)) throw Error('WORKSPACE_LOCATION_INVALID');
  await mkdir(options.dataRoot, { recursive: true });
  const databasePath = join(options.dataRoot, 'library.sqlite'), existingDatabase = await exists(databasePath);
  const raw = new Database(databasePath);
  let pendingRestoreId: string | undefined;
  try {
    const version = raw.pragma('user_version', { simple: true }) as number;
    if (existingDatabase) {
      if (version > 2) throw Error('SCHEMA_TOO_NEW');
      if (raw.pragma('application_id', { simple: true }) !== 0x494e4b4e || version < 1) throw Error('LIBRARY_NOT_COMPATIBLE');
    } else { raw.pragma('application_id=1229867854'); raw.pragma('user_version=2'); }
    raw.pragma('foreign_keys=ON'); raw.pragma('journal_mode=WAL'); raw.pragma('synchronous=FULL');
    raw.exec('CREATE TABLE IF NOT EXISTS inknote_workspaces(id TEXT PRIMARY KEY,root TEXT NOT NULL UNIQUE,schema_version INTEGER NOT NULL DEFAULT 0,migration_backup TEXT,identity_published INTEGER NOT NULL DEFAULT 0)');
    if (existingDatabase && version === 1) raw.transaction(() => {
      raw.exec('ALTER TABLE inknote_workspaces ADD COLUMN identity_published INTEGER NOT NULL DEFAULT 1'); raw.pragma('user_version=2');
    })();
    const workspaceFiles = new LibraryFiles(options.root, options.fileSystem);
    const identityBytes = await workspaceFiles.read(identityRef);
    let identity: z.infer<typeof identitySchema> | undefined;
    if (identityBytes) {
      try { identity = identitySchema.parse(JSON.parse(identityBytes.toString('utf8'))); }
      catch { throw Error('WORKSPACE_IDENTITY_INVALID'); }
    }
    const record = (identity ? raw.prepare('SELECT * FROM inknote_workspaces WHERE id=?').get(identity.id) :
      raw.prepare('SELECT * FROM inknote_workspaces WHERE root=? COLLATE NOCASE').get(options.root)) as {id: string; root: string; migration_backup: string | null; identity_published: number} | undefined;
    if (identity && !record) throw Error('WORKSPACE_METADATA_MISSING');
    if (!identity && record?.identity_published) throw Error('WORKSPACE_IDENTITY_MISSING');
    if (record && record.root !== options.root) {
      if (await exists(record.root)) {
        const previousIdentity = await new LibraryFiles(record.root).read(identityRef);
        if (previousIdentity) {
          try { if (identitySchema.parse(JSON.parse(previousIdentity.toString('utf8'))).id === record.id) throw Error('WORKSPACE_COPY_CONFLICT'); }
          catch (cause) { if (cause instanceof Error && cause.message === 'WORKSPACE_COPY_CONFLICT') throw cause; }
        }
      }
    }
    const id = record?.id ?? randomUUID();
    if (options.restoreData && !record) pendingRestoreId = id;
    let migrated: WorkspaceData | undefined, backupRoot: string | undefined;
    if (!record && await exists(await workspaceFiles.path('library.sqlite'))) {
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
    if (!record && !migrated && !options.restoreData) {
      for (const ref of ['notes', 'assets']) if (await exists(await workspaceFiles.path(ref)) && (await readdir(await workspaceFiles.path(ref))).length) throw Error('WORKSPACE_METADATA_MISSING');
    }
    const runtimeRoot = join(options.dataRoot, 'workspaces', id);
    await mkdir(runtimeRoot, { recursive: true });
    const files = new LibraryFiles(options.root, options.fileSystem, runtimeRoot);
    for (const ref of ['notes', 'assets', 'cache', '.staging/save']) await files.ensureDirectory(ref);
    if (migrated) await copyWorkspaceTree(workspaceFiles, files, '.staging');
    const db = raw.transaction(() => {
      if (!record) raw.prepare('INSERT INTO inknote_workspaces(id,root,migration_backup) VALUES (?,?,?)').run(id, options.root, backupRoot ?? null);
      const scoped = initializeLibraryDatabase(workspaceDatabase(raw, id), Boolean(record), false);
      if (migrated) replaceWorkspaceData(scoped, migrated);
      if (options.restoreData) replaceWorkspaceData(scoped, options.restoreData);
      if ((raw.pragma('foreign_key_check') as unknown[]).length) throw Error('LIBRARY_NOT_COMPATIBLE');
      return scoped;
    })();
    if (!identity) await workspaceFiles.write(identityRef, Buffer.from(JSON.stringify({ format: 'InkNoteWorkspace', version: 1, id })));
    raw.prepare('UPDATE inknote_workspaces SET root=?,identity_published=1 WHERE id=?').run(options.root, id);
    if (backupRoot || record?.migration_backup) {
      // Retried cleanup never reimports stale legacy data over newer central data.
      for (const ref of ['library.sqlite', 'library.sqlite-wal', 'library.sqlite-shm', 'cache', '.staging']) {
        const path = await workspaceFiles.path(ref); await rm(path, { recursive: ref === 'cache' || ref === '.staging', force: true });
      }
    }
    return { db, files, id, runtimeRoot };
  } catch (cause) {
    if (raw.open) raw.close();
    if (pendingRestoreId) await discardWorkspaceStorage(options.dataRoot, pendingRestoreId);
    throw cause;
  }
}
