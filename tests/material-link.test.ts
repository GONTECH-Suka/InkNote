import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { expect, test } from 'vitest';
import { openLibrary } from '../src/service/library';
import type { Result } from '../src/shared/contracts';
function value<T>(result: Result<T>): T { if (!result.ok) throw Error(result.error.code); return result.value; }

test.each(['jpeg','png'] as const)('inserting an original %s into an existing note saves a real local image link', async format => {
  const root = await mkdtemp(join(tmpdir(),'inknote-local-link-')), library = await openLibrary({selectedRoot:root});
  try {
    const api=library.connect('test'),bytes=await sharp({create:{width:8,height:6,channels:3,background:'#fff'}}).toFormat(format).toBuffer();
    const material=value(await library.importCaptured({importId:randomUUID(),bytes}));
    const output=value(await api.images.prepareOutput({spec:{materialId:material.materialId,editSeq:0,range:'full',includeAnnotations:true}}));
    if(output.kind!=='ready')throw Error('Expected an unchanged original');
    const seed=value(await api.materials.prepareDraft({orderedMaterialIds:[material.materialId],expectedEditSeqs:[0],selectedAssetIds:[output.asset.assetId],trackUsageOnly:true}));
    const blank=value(await api.drafts.open({intent:'create'})),lease=value(await api.drafts.acquireEditor({draftId:blank.id}));
    const saved=value(await api.notes.save({draftId:blank.id,expectedEditSeq:0}));
    value(await api.drafts.close({draftId:blank.id,leaseId:lease.leaseId,action:'retain'}));
    const draft=value(await api.drafts.open({intent:'edit',noteId:saved.noteId!})),editor=value(await api.drafts.acquireEditor({draftId:draft.id}));
    value(await api.drafts.save({draftId:draft.id,leaseId:editor.leaseId,editSeq:draft.editSeq+1,content:{bodyMarkdown:`# Existing\n\n${seed.insertionMarkdown}`,attachmentAssetIds:[]}}));
    value(await api.notes.save({draftId:draft.id,expectedEditSeq:draft.editSeq+1}));
    const note=value(await api.notes.read({noteId:saved.noteId!})),link=note.bodyMarkdown.match(/\.\.\/assets\/[^)]+/)![0];
    expect(await readFile(join(root,'notes',link))).toEqual(bytes);
    expect(link.endsWith(format==='jpeg'?'.jpg':'.png')).toBe(true);
  } finally {library.close();await rm(root,{recursive:true,force:true});}
});
