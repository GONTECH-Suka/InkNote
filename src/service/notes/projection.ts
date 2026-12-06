import type Database from 'better-sqlite3';
import { basename } from 'node:path';
import { markdownImages, markdownMetadata, type AssetLinkResolver } from '../../shared/markdown';

export function noteTitle(body: string, ref: string) {
  return markdownMetadata(body).title || (/--[a-f0-9-]{36}\.md$/i.test(ref) ? '未命名笔记' : basename(ref).replace(/\.md$/i, ''));
}

// The caller commits the projection together with the corresponding file revision.
export function projectNote(db: Database.Database, note: { id: string; ref: string; body: string; updatedAt: number }, resolve?: AssetLinkResolver) {
  db.prepare(`INSERT INTO notes VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
    title_cache=excluded.title_cache,body_search_cache=excluded.body_search_cache,updated_at=excluded.updated_at`)
    .run(note.id, note.ref, noteTitle(note.body, note.ref), note.body, note.updatedAt);
  projectNoteImages(db, note, resolve);
}

export function projectNoteImages(db: Database.Database, note: { id: string; body: string }, resolve?: AssetLinkResolver) {
  db.prepare('DELETE FROM note_assets WHERE note_id=?').run(note.id);
  const link = db.prepare('INSERT OR IGNORE INTO note_assets SELECT ?,id FROM assets WHERE id=?');
  for (const { assetId } of markdownImages(note.body, resolve)) link.run(note.id, assetId);
}
