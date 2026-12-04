import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { BusinessError } from './errors';
import type { NoteSummary, PageCursor } from '../shared/contracts';
import type { MembershipChange, NoteCollection, NoteSearchFilter } from '../shared/note-catalog';

export function createNoteCatalog(db: Database.Database) {
  function requireCollection(id: string) {
    if (!db.prepare('SELECT id FROM note_collections WHERE id=?').get(id)) throw new BusinessError('COLLECTION_NOT_FOUND');
  }
  function nameFor(name: string, except?: string) {
    const normalized=name.trim();
    if (!normalized || normalized.length>80 || /[\r\n]/.test(normalized)||normalized.includes(String.fromCharCode(0))) throw new BusinessError('INVALID_COLLECTION_NAME');
    if (db.prepare('SELECT id FROM note_collections WHERE name=? AND id<>?').get(normalized,except??'')) throw new BusinessError('COLLECTION_NAME_EXISTS');
    return normalized;
  }
  return {
    bindDraft(draftId:string,collectionId:string) {
      requireCollection(collectionId);db.prepare('INSERT OR IGNORE INTO draft_collection_intents VALUES (?,?)').run(draftId,collectionId);
    },
    applyDraft(draftId:string,noteId:string) {
      db.prepare('INSERT OR IGNORE INTO note_collection_memberships SELECT ?,collection_id FROM draft_collection_intents WHERE draft_id=?').run(noteId,draftId);
      db.prepare('DELETE FROM draft_collection_intents WHERE draft_id=?').run(draftId);
    },
    list(_input: Record<string, never>): NoteCollection[] {
      return db.prepare(`SELECT id,name,(SELECT count(*) FROM note_collection_memberships WHERE collection_id=c.id) AS noteCount
        FROM note_collections c ORDER BY name COLLATE NOCASE,id`).all() as NoteCollection[];
    },
    create({name}:{name:string}): NoteCollection {
      const normalized=nameFor(name),id=randomUUID();db.prepare('INSERT INTO note_collections(id,name) VALUES (?,?)').run(id,normalized);
      return {id,name:normalized,noteCount:0};
    },
    rename({collectionId,name}:{collectionId:string;name:string}) {
      requireCollection(collectionId);const normalized=nameFor(name,collectionId);
      db.prepare('UPDATE note_collections SET name=? WHERE id=?').run(normalized,collectionId);
      return {id:collectionId,name:normalized};
    },
    remove({collectionId}:{collectionId:string}) {
      db.prepare('DELETE FROM note_collections WHERE id=?').run(collectionId);return {collectionId};
    },
    updateMemberships: db.transaction(({noteIds,changes}:{noteIds:string[];changes:MembershipChange[]})=>{
      if(!noteIds.length||noteIds.length>200||new Set(noteIds).size!==noteIds.length||changes.length>200||new Set(changes.map(c=>c.collectionId)).size!==changes.length)throw new BusinessError('INVALID_SELECTION');
      for(const noteId of noteIds){
        if(!db.prepare('SELECT id FROM notes WHERE id=?').get(noteId))throw new BusinessError('NOTE_NOT_FOUND');
        if(db.prepare('SELECT note_id FROM note_deletions WHERE note_id=?').get(noteId))throw new BusinessError('NOTE_DELETE_PENDING');
      }
      for(const change of changes)requireCollection(change.collectionId);
      for(const noteId of noteIds)for(const change of changes){
        if(change.included)db.prepare('INSERT OR IGNORE INTO note_collection_memberships VALUES (?,?)').run(noteId,change.collectionId);
        else db.prepare('DELETE FROM note_collection_memberships WHERE note_id=? AND collection_id=?').run(noteId,change.collectionId);
      }
      return {updated:noteIds.length};
    }),
    search({query,limit=50,cursor,collectionId,uncollected,modifiedFrom,modifiedBefore}:NoteSearchFilter&{query:string;limit?:number;cursor?:PageCursor}) {
      if(query.length>200)throw new BusinessError('QUERY_TOO_LONG');
      if(collectionId&&uncollected)throw new BusinessError('INVALID_SEARCH_FILTER');
      if([modifiedFrom,modifiedBefore].some(time=>time!==undefined&&(!Number.isSafeInteger(time)||time<0))||modifiedFrom!==undefined&&modifiedBefore!==undefined&&modifiedFrom>=modifiedBefore)throw new BusinessError('INVALID_SEARCH_FILTER');
      if(collectionId)requireCollection(collectionId);
      const size=Math.max(1,Math.min(200,limit)),pattern=`%${query.replace(/[\\%_]/g,'\\$&')}%`;
      const rows=db.prepare(`SELECT id,title_cache,updated_at,(SELECT status FROM note_files WHERE note_id=n.id) AS file_status FROM notes n
        WHERE (title_cache LIKE @pattern ESCAPE '\\' OR body_search_cache LIKE @pattern ESCAPE '\\')
        AND (@collection IS NULL OR EXISTS(SELECT 1 FROM note_collection_memberships m WHERE m.note_id=n.id AND m.collection_id=@collection))
        AND (@uncollected=0 OR NOT EXISTS(SELECT 1 FROM note_collection_memberships m WHERE m.note_id=n.id))
        AND (@from IS NULL OR updated_at>=@from) AND (@before IS NULL OR updated_at<@before)
        AND (@at IS NULL OR updated_at<@at OR (updated_at=@at AND id<@id))
        ORDER BY updated_at DESC,id DESC LIMIT @limit`).all({pattern,collection:collectionId??null,uncollected:uncollected?1:0,from:modifiedFrom??null,before:modifiedBefore??null,at:cursor?.updatedAt??null,id:cursor?.id??'',limit:size+1}) as {id:string;title_cache:string;updated_at:number;file_status:string|null}[];
      const items:NoteSummary[]=rows.slice(0,size).map(row=>({id:row.id,title:row.title_cache,updatedAt:row.updated_at,...(row.file_status==='missing'?{availability:'missing' as const}:{}),
        collectionIds:(db.prepare('SELECT collection_id FROM note_collection_memberships WHERE note_id=? ORDER BY collection_id').all(row.id) as {collection_id:string}[]).map(m=>m.collection_id)}));
      const last=items.at(-1);return {items,...(rows.length>size&&last?{nextCursor:{updatedAt:last.updatedAt,id:last.id}}:{})};
    },
  };
}
