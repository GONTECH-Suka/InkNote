import type Database from 'better-sqlite3';
import { markdownImages, markdownTitle } from '../../shared/markdown';

// The caller commits the projection together with the corresponding file revision.
export function projectNote(db: Database.Database, note: { id: string; ref: string; body: string; updatedAt: number }) {
  db.prepare(`INSERT INTO notes VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
    title_cache=excluded.title_cache,body_search_cache=excluded.body_search_cache,updated_at=excluded.updated_at`)
    .run(note.id, note.ref, markdownTitle(note.body), note.body, note.updatedAt);
  db.prepare('DELETE FROM note_assets WHERE note_id=?').run(note.id);
  const link = db.prepare('INSERT OR IGNORE INTO note_assets SELECT ?,id FROM assets WHERE id=?');
  for (const { assetId } of markdownImages(note.body)) link.run(note.id, assetId);
}
