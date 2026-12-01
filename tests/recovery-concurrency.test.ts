import { expect, test } from 'vitest';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openLibrary } from '../src/service/library';
import { disk } from '../src/service/storage/files';
import type { Result } from '../src/shared/contracts';

const value = <T,>(result: Result<T>): T => { if (!result.ok) throw Error(result.error.code); return result.value; };
test('overlapping cancel and retry share one recovery outcome before a later explicit retry saves once', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-recovery-race-'));
  let blocked = true, holdRead = false, holdWrite = false;
  let reading!: () => void, releaseRead!: () => void, writing!: () => void, releaseWrite!: () => void;
  const readStarted = new Promise<void>(resolve => { reading = resolve; }), readGate = new Promise<void>(resolve => { releaseRead = resolve; });
  const writeStarted = new Promise<void>(resolve => { writing = resolve; }), writeGate = new Promise<void>(resolve => { releaseWrite = resolve; });
  const library = await openLibrary({ selectedRoot: folder, fileSystem: { ...disk,
    async writeAtomic(path, bytes) {
      if (!path.includes(`${sep}notes${sep}`)) return disk.writeAtomic(path, bytes);
      if (blocked) throw Error('disk blocked');
      await disk.writeAtomic(path, bytes);
      if (holdWrite) { writing(); await writeGate; }
    },
    async read(path) {
      if (!holdRead || !path.includes(`${sep}notes${sep}`)) return disk.read(path);
      holdRead = false; let bytes: Buffer | undefined, failure: unknown;
      try { bytes = await disk.read(path); } catch (cause) { failure = cause; }
      reading(); await readGate; if (failure) throw failure; return bytes!;
    },
  } });
  try {
    const api = library.connect('window'), file = value(await api.drafts.open({ intent: 'create' }));
    const editor = value(await api.drafts.acquireEditor({ draftId: file.id }));
    value(await api.drafts.save({ draftId: file.id, leaseId: editor.leaseId, editSeq: 1, content: { bodyMarkdown: '# 可恢复的正文', attachmentAssetIds: [] } }));
    const operation = value(await api.notes.save({ draftId: file.id, expectedEditSeq: 1 }));
    expect(operation.state).toBe('pendingRecovery'); blocked = false; holdRead = true; holdWrite = true;
    const cancel = api.notes.recover({ operationId: operation.operationId, expectedAttempt: 0, action: 'abortUnwritten' });
    await readStarted;
    const retry = api.notes.recover({ operationId: operation.operationId, expectedAttempt: 0, action: 'retry' });
    // A faulty concurrent retry reaches the write gate; a serialized retry waits for cancel.
    await Promise.race([writeStarted, delay(50)]); releaseRead();
    expect(value(await cancel).state).toBe('aborted'); releaseWrite();
    expect(value(await retry).state).toBe('aborted');
    expect(await readdir(join(folder, 'notes'))).toEqual([]);
    expect(value(await api.notes.search({ query: '' })).items).toEqual([]);
    const saved = value(await api.notes.recover({ operationId: operation.operationId, expectedAttempt: 0, action: 'retry' }));
    expect(saved.state).toBe('applied');
    expect(value(await api.notes.read({ noteId: saved.noteId! })).bodyMarkdown).toBe('# 可恢复的正文');
    expect(value(await api.notes.search({ query: '' })).items).toHaveLength(1);
  } finally { releaseRead(); releaseWrite(); library.close(); await rm(folder, { recursive: true, force: true }); }
});
