import type Database from 'better-sqlite3';
import { basename } from 'node:path';
import { localAssetPath, markdownImageUrls, markdownMetadata, type AssetLinkResolver } from '../../shared/markdown';

export function noteTitle(body: string, ref: string) {
  return noteFileTitle(markdownMetadata(body).title, ref);
}

export function noteFileTitle(heading: string, ref: string) {
  return heading || (/--[a-f0-9-]{36}\.md$/i.test(ref) ? '未命名笔记' : basename(ref).replace(/\.md$/i, ''));
}

// The caller commits the projection together with the corresponding file revision.
export function projectNote(db: Database.Database, note: { id: string; ref: string; body: string; updatedAt: number }, resolve?: AssetLinkResolver) {
  const { title, imageUrls } = markdownMetadata(note.body);
  db.prepare(`INSERT INTO notes VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
    title_cache=excluded.title_cache,body_search_cache=excluded.body_search_cache,updated_at=excluded.updated_at`)
    .run(note.id, note.ref, noteFileTitle(title, note.ref), note.body, note.updatedAt);
  projectNoteImageUrls(db, note.id, imageUrls, resolve);
}

export function projectNoteImages(db: Database.Database, note: { id: string; body: string }, resolve?: AssetLinkResolver) {
  projectNoteImageUrls(db, note.id, markdownImageUrls(note.body), resolve);
}

export function projectNoteImageUrls(db: Database.Database, noteId: string, urls: string[], resolve: AssetLinkResolver = localAssetPath) {
  db.prepare('DELETE FROM note_assets WHERE note_id=?').run(noteId);
  const link = db.prepare('INSERT OR IGNORE INTO note_assets SELECT ?,id FROM assets WHERE id=?');
  for (const url of urls) {
    const asset = resolve(url);
    if (asset) link.run(noteId, asset.assetId);
  }
}
