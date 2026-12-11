import { setTimeout as delay } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { generationFixture, respond, value } from './support/generation-fixture';
import { disk } from '../src/service/storage/files';
import type { ServerResponse } from 'node:http';
import { rm } from 'node:fs/promises';
import { join, sep } from 'node:path';

test('a valid AI answer remains available after the already-sent original image is deleted', async () => {
  let receive!: (response: ServerResponse) => void;
  const request = new Promise<ServerResponse>(resolve => { receive = resolve; });
  const fixture = await generationFixture({ handle: (_body, _request, response) => receive(response) });
  try {
    const preview = value(await fixture.prepare());
    const { jobId } = value(await fixture.api.generation.start({ previewId: preview.previewId }));
    const response = await request;
    await rm(join(fixture.folder, 'assets', 'screenshots', `${fixture.image.asset.assetId}.png`));
    respond(response);
    expect(await fixture.wait(jobId)).toMatchObject({ state: 'completed', resultAvailable: true });
    await fixture.reopen();
    const candidate = value(await fixture.api.generation.getCandidate({ jobId }));
    expect(candidate.bodyMarkdown).toContain('图片要点');
    expect(candidate.bodyMarkdown).not.toContain(fixture.image.asset.assetId);
    expect(candidate.warnings).toContain('GENERATION_ORIGINAL_IMAGE_MISSING');
    expect(fixture.requests).toHaveLength(1);
  } finally { await fixture.close(); }
});

test('saving a note preserves its in-flight job, and the eventual candidate cannot replace manual content', async () => {
  let response: ServerResponse | undefined;
  const fixture = await generationFixture({ handle(_body, _req, res) { response = res; } });
  try {
    const preview = value(await fixture.prepare()), job = value(await fixture.api.generation.start({ previewId: preview.previewId }));
    for (let i = 0; i < 200 && !response; i++) await delay(5); expect(response).toBeDefined();
    const saved = value(await fixture.api.notes.save({ draftId: fixture.file.id, expectedEditSeq: 1 }));
    expect(value(await fixture.api.generation.get({ jobId: job.jobId })).state).toBe('running'); respond(response!); await fixture.wait(job.jobId);
    expect(value(await fixture.api.generation.getCandidate({ jobId: job.jobId })).bodyMarkdown).toContain('图片要点');
    expect(value(await fixture.api.notes.read({ noteId: saved.noteId! })).bodyMarkdown).toContain('我的问题'); expect(fixture.requests).toHaveLength(1);
  } finally { await fixture.close(); }
});
test('cancelled generation rejects competing tests and late output without resending on repeated start', async () => {
  let response: ServerResponse | undefined;
  const fixture = await generationFixture({ handle(_body, _req, res) { response = res; } });
  try {
    const preview = value(await fixture.prepare()), job = value(await fixture.api.generation.start({ previewId: preview.previewId }));
    for (let i = 0; i < 200 && !response; i++) await delay(5);
    expect(await fixture.api.generation.test({ kind: 'vision', configRevision: fixture.revision })).toMatchObject({ ok: false, error: { code: 'MODEL_BUSY' } });
    expect(value(await fixture.api.generation.cancel({ jobId: job.jobId })).state).toBe('cancelled'); respond(response!); await delay(30);
    expect(value(await fixture.api.generation.start({ previewId: preview.previewId })).jobId).toBe(job.jobId);
    expect(value(await fixture.api.generation.get({ jobId: job.jobId }))).toMatchObject({ state: 'cancelled', resultAvailable: false }); expect(fixture.requests).toHaveLength(1);
  } finally { await fixture.close(); }
});
test('restarting with an unpersisted result interrupts the job and never automatically requests the model again', async () => {
  const fixture = await generationFixture({ fileSystem: { ...disk, async writeAtomic(path, bytes) { if (path.includes('generation-results')) throw Error('locked'); await disk.writeAtomic(path, bytes); } } });
  try {
    const preview = value(await fixture.prepare()), job = value(await fixture.api.generation.start({ previewId: preview.previewId })); expect((await fixture.wait(job.jobId)).state).toBe('persistencePending');
    await fixture.reopen(); expect(value(await fixture.api.generation.get({ jobId: job.jobId }))).toMatchObject({ state: 'interrupted', resultAvailable: false });
    expect(await fixture.api.generation.retryPersist({ jobId: job.jobId })).toMatchObject({ ok: false, error: { code: 'RESULT_NOT_AVAILABLE' } }); await delay(30); expect(fixture.requests).toHaveLength(1);
  } finally { await fixture.close(); }
});
test('changing the configured destination invalidates an unstarted preview without reading a token or sending', async () => {
  const fixture = await generationFixture(); try {
    const preview = value(await fixture.prepare()); fixture.changeConfiguration();
    expect(await fixture.api.generation.start({ previewId: preview.previewId })).toMatchObject({ ok: false, error: { code: 'MODEL_CONFIG_CHANGED' } }); expect(fixture.requests).toHaveLength(0); expect(fixture.tokenReads).toBe(0);
  } finally { await fixture.close(); }
});
test('deleting a note while generation is running aborts late callbacks and does not recreate the note', async () => {
  let response: ServerResponse | undefined;
  const fixture = await generationFixture({handle(_body,_req,res){response=res;}});
  try {
    const saved=value(await fixture.api.notes.save({draftId:fixture.file.id,expectedEditSeq:1}));
    const preview=value(await fixture.prepare()); value(await fixture.api.generation.start({previewId:preview.previewId}));
    for(let i=0;i<200&&!response;i++)await delay(5);
    const note=value(await fixture.api.notes.read({noteId:saved.noteId!})); value(await fixture.api.notes.remove({noteId:note.id,expectedUpdatedAt:note.updatedAt}));
    respond(response!);await delay(50);expect(value(await fixture.api.notes.search({query:''})).items).toEqual([]);expect(fixture.requests).toHaveLength(1);
  }finally{await fixture.close();}
});
test('a result arriving during a note save is persisted locally after the save releases its lock', async()=>{
  let response:ServerResponse|undefined,release=()=>{},started=()=>{};const writeStarted=new Promise<void>(resolve=>{started=resolve;});const hold=new Promise<void>(resolve=>{release=resolve;});
  const fixture=await generationFixture({handle(_body,_req,res){response=res;},fileSystem:{...disk,async writeAtomic(path,bytes){if(path.includes(`${sep}notes${sep}`)){started();await hold;}await disk.writeAtomic(path,bytes);}}});let saving:Promise<unknown>|undefined;
  try{
    const preview=value(await fixture.prepare()),job=value(await fixture.api.generation.start({previewId:preview.previewId}));for(let i=0;i<200&&!response;i++)await delay(5);
    saving=fixture.api.notes.save({draftId:fixture.file.id,expectedEditSeq:1});await writeStarted;respond(response!);
    expect(await fixture.wait(job.jobId)).toMatchObject({state:'persistencePending',resultAvailable:true,errorCode:'DRAFT_LOCKED'});
    release();await saving;
    for(let i=0;i<100&&value(await fixture.api.generation.get({jobId:job.jobId})).state!=='completed';i++)await delay(5);
    expect(value(await fixture.api.generation.get({jobId:job.jobId})).state).toBe('completed');expect(fixture.requests).toHaveLength(1);
  }finally{release();await saving;await fixture.close();}
});
