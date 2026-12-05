import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import Database from 'better-sqlite3';
import { openLibrary } from '../src/service/library';
import type { Result } from '../src/shared/contracts';
function value<T>(result: Result<T>): T { if (!result.ok) throw Error(result.error.code); return result.value; }
async function saveNote(api: ReturnType<Awaited<ReturnType<typeof openLibrary>>['connect']>,bodyMarkdown:string,collectionId?:string) {
  const draft=value(await api.drafts.open({intent:'create',collectionId}));
  const {leaseId}=value(await api.drafts.acquireEditor({draftId:draft.id}));
  value(await api.drafts.save({draftId:draft.id,leaseId,editSeq:1,content:{bodyMarkdown,attachmentAssetIds:[]}}));
  const saved=value(await api.notes.save({draftId:draft.id,expectedEditSeq:1}));
  return value(await api.notes.read({noteId:saved.noteId!}));
}

test('collections have normalized unique names and persist per library', async () => {
  const root=await mkdtemp(join(tmpdir(),'inknote-collections-'));let library=await openLibrary({selectedRoot:root});
  try {
    const api=library.connect('test');
    const first=value(await api.collections.create({name:'  学习  '}));
    expect(first.name).toBe('学习');
    expect(await api.collections.create({name:'学习'})).toMatchObject({ok:false,error:{code:'COLLECTION_NAME_EXISTS'}});
    expect(await api.collections.create({name:'  '})).toMatchObject({ok:false,error:{code:'INVALID_COLLECTION_NAME'}});
    value(await api.collections.rename({collectionId:first.id,name:'项目资料'}));
    library.close();library=await openLibrary({selectedRoot:root});
    expect(value(await library.connect('next').collections.list({}))).toEqual([{id:first.id,name:'项目资料',noteCount:0}]);
    const emptyRoot=await mkdtemp(join(tmpdir(),'inknote-collections-other-'));const other=await openLibrary({selectedRoot:emptyRoot});
    try {expect(value(await other.connect('other').collections.list({}))).toEqual([]);}
    finally {other.close();await rm(emptyRoot,{recursive:true,force:true});}
  } finally {library.close();await rm(root,{recursive:true,force:true});}
});

test('upgrading a previous-version workspace preserves notes and starts with empty collections',async()=>{
  const root=await mkdtemp(join(tmpdir(),'inknote-catalog-migrate-'));let library=await openLibrary({selectedRoot:root});
  try{
    const note=await saveNote(library.connect('old'),'# 升级前的笔记\n\n正文保留');library.close();
    const old=new Database(join(root,'library.sqlite'));old.exec('DROP TABLE material_organizations; DROP TABLE pending_captures; ALTER TABLE note_deletions DROP COLUMN expected_hash; DROP TABLE external_edits; DROP TABLE note_files; DROP TABLE material_collection_memberships; DROP TABLE material_collections; DROP INDEX materials_created_order; ALTER TABLE materials DROP COLUMN name; DROP TABLE draft_collection_intents; DROP TABLE note_collection_memberships; DROP TABLE note_collections; DROP INDEX notes_modified_order; PRAGMA user_version=7;');old.close();
    library=await openLibrary({selectedRoot:root,expectedExisting:true});const api=library.connect('new');
    expect(value(await api.notes.read({noteId:note.id}))).toEqual(note);
    expect(value(await api.notes.search({query:'正文',uncollected:true})).items.map(n=>n.id)).toEqual([note.id]);
    expect(value(await api.collections.list({}))).toEqual([]);
  }finally{library.close();await rm(root,{recursive:true,force:true});}
});

test('date bounds, keyword and collection intersect before pagination and ignore unsaved editing',async()=>{
  const root=await mkdtemp(join(tmpdir(),'inknote-date-search-'));const library=await openLibrary({selectedRoot:root});
  const time=vi.spyOn(Date,'now');
  try {
    const api=library.connect('test'),group=value(await api.collections.create({name:'范围'}));
    time.mockReturnValue(1000);await saveNote(api,'# 早期\n\n关键词');
    time.mockReturnValue(2000);const middle=await saveNote(api,'# 中间\n\n关键词');
    time.mockReturnValue(2500);const later=await saveNote(api,'# 后续\n\n关键词');
    time.mockReturnValue(3000);await saveNote(api,'# 边界\n\n关键词');
    value(await api.collections.updateMemberships({noteIds:[middle.id,later.id],changes:[{collectionId:group.id,included:true}]}));
    const filter={query:'关键词',collectionId:group.id,modifiedFrom:2000,modifiedBefore:3000,limit:1};
    const page=value(await api.notes.search(filter));expect(page.items.map(n=>n.id)).toEqual([later.id]);
    const last=value(await api.notes.search({...filter,cursor:page.nextCursor}));expect(last.items.map(n=>n.id)).toEqual([middle.id]);expect(last.nextCursor).toBeUndefined();
    expect(value(await api.notes.search({...filter,query:'不存在'})).items).toEqual([]);
    expect(value(await api.notes.search({query:'',modifiedBefore:2000})).items).toHaveLength(1);
    expect(await api.notes.search({...filter,modifiedBefore:1000})).toMatchObject({ok:false,error:{code:'INVALID_SEARCH_FILTER'}});
    const draft=value(await api.drafts.open({intent:'edit',noteId:middle.id}));const editor=value(await api.drafts.acquireEditor({draftId:draft.id}));
    value(await api.drafts.save({draftId:draft.id,leaseId:editor.leaseId,editSeq:draft.editSeq+1,content:{bodyMarkdown:'未保存的新内容',attachmentAssetIds:[]}}));
    expect(value(await api.notes.search({...filter,limit:10})).items).toHaveLength(2);
  }finally{time.mockRestore();library.close();await rm(root,{recursive:true,force:true});}
});

test('batch membership is many-to-many, atomic and does not change files or modification times',async()=>{
  const root=await mkdtemp(join(tmpdir(),'inknote-membership-'));const library=await openLibrary({selectedRoot:root});
  try {
    const api=library.connect('test'),a=value(await api.collections.create({name:'学习'})),b=value(await api.collections.create({name:'项目'}));
    const first=await saveNote(api,'# 第一篇\n\n共同内容'),second=await saveNote(api,'# 第二篇');
    const changes=[{collectionId:a.id,included:true},{collectionId:b.id,included:true}];
    value(await api.collections.updateMemberships({noteIds:[first.id,second.id],changes}));
    value(await api.collections.updateMemberships({noteIds:[first.id],changes}));
    expect(value(await api.notes.search({query:'',collectionId:a.id})).items.map(n=>n.id)).toHaveLength(2);
    expect(value(await api.notes.search({query:''})).items).toHaveLength(2);
    expect(value(await api.notes.search({query:'',uncollected:true})).items).toEqual([]);
    expect(await api.collections.updateMemberships({noteIds:[first.id,'00000000-0000-4000-8000-000000000000'],changes:[{collectionId:a.id,included:false}]})).toMatchObject({ok:false,error:{code:'NOTE_NOT_FOUND'}});
    expect(value(await api.notes.search({query:'',collectionId:a.id})).items).toHaveLength(2);
    value(await api.collections.updateMemberships({noteIds:[first.id],changes:[{collectionId:a.id,included:false}]}));
    expect(value(await api.notes.search({query:'',collectionId:a.id})).items.map(n=>n.id)).toEqual([second.id]);
    value(await api.collections.remove({collectionId:b.id}));
    expect(value(await api.notes.search({query:'',uncollected:true})).items.map(n=>n.id)).toEqual([first.id]);
    expect(value(await api.notes.read({noteId:first.id}))).toEqual(first);
    value(await api.notes.remove({noteId:second.id,expectedUpdatedAt:second.updatedAt}));
    expect(value(await api.collections.list({}))).toEqual([{...a,noteCount:0}]);
  }finally{library.close();await rm(root,{recursive:true,force:true});}
});

test('new-note collection intent survives restart and deleted collections do not block saving',async()=>{
  const root=await mkdtemp(join(tmpdir(),'inknote-collection-new-'));let library=await openLibrary({selectedRoot:root});
  try{
    let api=library.connect('test');const group=value(await api.collections.create({name:'新笔记'}));
    const draft=value(await api.drafts.open({intent:'create',collectionId:group.id}));
    const pending=value(await api.drafts.open({intent:'create',collectionId:group.id}));
    library.close();library=await openLibrary({selectedRoot:root});api=library.connect('next');
    value(await api.drafts.acquireEditor({draftId:draft.id}));
    const saved=value(await api.notes.save({draftId:draft.id,expectedEditSeq:0}));
    expect(value(await api.notes.search({query:'',collectionId:group.id})).items.map(n=>n.id)).toEqual([saved.noteId]);
    value(await api.collections.remove({collectionId:group.id}));
    value(await api.drafts.acquireEditor({draftId:pending.id}));
    const next=value(await api.notes.save({draftId:pending.id,expectedEditSeq:0}));expect(next.state).toBe('saved');
    expect(value(await api.notes.search({query:'',uncollected:true})).items).toHaveLength(2);
  }finally{library.close();await rm(root,{recursive:true,force:true});}
});
