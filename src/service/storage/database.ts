import Database from 'better-sqlite3';
import { stat } from 'node:fs/promises';
import type { LibraryFiles } from './files';

export const LIBRARY_SCHEMA_VERSION = 14;

export async function openLibraryDatabase(files: LibraryFiles, expectedExisting = false) {
  const databasePath = await files.path('library.sqlite');
  let exists = true;
  try { await stat(databasePath); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    exists = false;
  }
  if (!exists && expectedExisting) throw new Error('LIBRARY_DATABASE_MISSING');
  // A directory failure must not leave a newly created, uninitialized database behind.
  if (!exists) for (const name of ['notes', 'assets', 'cache', '.staging/save']) await files.ensureDirectory(name);
  const db = new Database(databasePath);
  return initializeLibraryDatabase(db, exists);
}

// Also used for workspace namespaces in the application's single database.
export function initializeLibraryDatabase(db: Database.Database, exists: boolean, configureConnection = true) {
  const version = db.pragma('user_version', { simple: true }) as number;
  const applicationId = db.pragma('application_id', { simple: true }) as number;
  if (version > LIBRARY_SCHEMA_VERSION) { if (configureConnection) db.close(); throw new Error('SCHEMA_TOO_NEW'); }
  if (exists && (applicationId !== 0x494e4b4e || version < 1)) { if (configureConnection) db.close(); throw new Error('LIBRARY_NOT_COMPATIBLE'); }
  if (configureConnection) {
    db.pragma('foreign_keys = ON');
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = FULL');
  }
  try {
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
  if (version < 8) db.transaction(() => {
    db.exec(`CREATE TABLE note_collections(id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE);
      CREATE TABLE note_collection_memberships(note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        collection_id TEXT NOT NULL REFERENCES note_collections(id) ON DELETE CASCADE,PRIMARY KEY(note_id,collection_id));
      CREATE INDEX collection_members ON note_collection_memberships(collection_id,note_id);
      CREATE TABLE draft_collection_intents(draft_id TEXT PRIMARY KEY REFERENCES drafts(id) ON DELETE CASCADE,
        collection_id TEXT NOT NULL REFERENCES note_collections(id) ON DELETE CASCADE);
      CREATE INDEX notes_modified_order ON notes(updated_at DESC,id DESC);
      PRAGMA user_version=8;`);
  })();
  if (version < 9) db.transaction(() => {
    db.exec(`ALTER TABLE materials ADD COLUMN name TEXT NOT NULL DEFAULT '';
      UPDATE materials SET name='图片素材 ' || basket_order;
      PRAGMA user_version=9;`);
  })();
  if (version < 10) db.transaction(() => {
    db.exec(`CREATE TABLE material_collections(id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE);
      CREATE TABLE material_collection_memberships(material_id TEXT NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
        collection_id TEXT NOT NULL REFERENCES material_collections(id) ON DELETE CASCADE,PRIMARY KEY(material_id,collection_id));
      CREATE INDEX material_collection_members ON material_collection_memberships(collection_id,material_id);
      CREATE INDEX materials_created_order ON materials(created_at DESC,id DESC);
      PRAGMA user_version=10;`);
  })();
  if (version < 11) db.transaction(() => {
    db.exec(`CREATE TABLE note_files(note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
      content_hash TEXT,mtime INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'present');
      CREATE TABLE external_edits(draft_id TEXT PRIMARY KEY REFERENCES drafts(id) ON DELETE CASCADE,
        base_body TEXT,base_hash TEXT,resolution_json TEXT);
      PRAGMA user_version=11;`);
  })();
  if (version < 12) db.transaction(() => {
    db.exec(`ALTER TABLE note_deletions ADD COLUMN expected_hash TEXT;
      CREATE TABLE pending_captures(material_id TEXT PRIMARY KEY);
      PRAGMA user_version=12;`);
  })();
  if (version < 13) db.transaction(() => {
    db.exec(`CREATE TABLE material_organizations(draft_id TEXT PRIMARY KEY REFERENCES drafts(id) ON DELETE CASCADE,
      adopted_target_id TEXT REFERENCES drafts(id) ON DELETE SET NULL, adoption_hash TEXT);
      PRAGMA user_version=13;`);
  })();
  if (version < 14) db.transaction(() => {
    db.exec(`ALTER TABLE material_organizations ADD COLUMN groups_json TEXT;
      ALTER TABLE material_organizations ADD COLUMN selection_json TEXT;
      PRAGMA user_version=14;`);
  })();
  } catch (error) { if (configureConnection) db.close(); throw error; }
  return db;
}
