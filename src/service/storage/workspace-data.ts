import type Database from 'better-sqlite3';
import { readdir } from 'node:fs/promises';
import type { LibraryFiles } from './files';

export const workspaceTables = ['notes', 'drafts', 'save_operations', 'assets', 'materials', 'note_assets', 'library_meta',
  'note_deletions', 'material_cleanup', 'generation_jobs', 'generation_preview_files', 'generation_result_cleanup',
  'note_collections', 'note_collection_memberships', 'draft_collection_intents', 'material_collections', 'material_collection_memberships', 'note_files', 'external_edits', 'pending_captures', 'material_organizations'] as const;
export type WorkspaceData = Record<string, Record<string, string | number | null>[]>;
export function readWorkspaceData(db: Database.Database): WorkspaceData {
  return Object.fromEntries(workspaceTables.map(table => [table, db.prepare(`SELECT * FROM ${table}`).all()])) as WorkspaceData;
}
export function replaceWorkspaceData(db: Database.Database, data: WorkspaceData) {
  db.pragma('defer_foreign_keys=ON');
  for (const table of workspaceTables) db.prepare(`DELETE FROM ${table}`).run();
  for (const table of workspaceTables) {
    const columns = (db.pragma(`table_info(${table})`) as {name: string}[]).map(row => row.name);
    const insert = db.prepare(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`);
    for (const row of data[table]) {
      if (Object.keys(row).length !== columns.length || columns.some(column => !(column in row))) throw Error('BACKUP_INVALID');
      insert.run(...columns.map(column => row[column]));
    }
  }
}

// Never follow a junction/symlink or leave either owned root during a copy.
export async function copyWorkspaceTree(from: LibraryFiles, to: LibraryFiles, ref: string) {
  const folder = ref.split('/')[0];
  const scope = folder === 'notes' || folder === 'assets' ? folder : undefined;
  let entries;
  try { entries = await readdir(await from.path(ref, scope), { withFileTypes: true }); }
  catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return; throw cause; }
  await to.ensureDirectory(ref);
  for (const entry of entries) {
    const child = `${ref}/${entry.name}`;
    if (entry.isSymbolicLink()) throw Error('PATH_NOT_ALLOWED');
    if (entry.isDirectory()) await copyWorkspaceTree(from, to, child);
    else if (entry.isFile()) {
      const bytes = await from.read(child, scope); if (!bytes) throw Error('SOURCE_CHANGED');
      await to.write(child, bytes, scope);
      const copied = await to.read(child, scope); if (!copied || !copied.equals(bytes)) throw Error('COPY_VERIFICATION_FAILED');
    }
    else throw Error('PATH_NOT_ALLOWED');
  }
}
