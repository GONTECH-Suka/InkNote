import type Database from 'better-sqlite3';
import { hash, isAbsentOnDisk, isWorkspaceNoteRef, type LibraryFiles } from '../storage/files';
import { randomUUID } from 'node:crypto';
import { BusinessError } from '../errors';
import { readdir, stat } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import { markdownImages } from '../../shared/markdown';
import { imageMimeForPath } from '../../shared/images';
import { projectNote, projectNoteImages } from './projection';
import type { createImages } from '../images';
import type { DraftSnapshot } from '../../shared/contracts';
import type { ExternalNoteState } from '../../shared/external-notes';
import { watch, type FSWatcher } from 'chokidar';

// Baselines belong to an editing session, not to the latest watcher event.
export function createExternalSync(db: Database.Database, files: LibraryFiles, images: ReturnType<typeof createImages>, deletion: {
  workspaceIsPresent(): Promise<boolean>;
  removeNote(noteId: string): boolean;
}) {
  const recoveryBudget = 100 * 1024 * 1024;
  function writeJournal(draftId: string, value: unknown) {
    const serialized = JSON.stringify(value);
    const prior = db.prepare('SELECT resolution_json FROM external_edits WHERE draft_id=?').get(draftId) as { resolution_json: string | null } | undefined;
    const old = prior?.resolution_json ? JSON.parse(prior.resolution_json) : null;
    const incoming = value as { id?: string; result?: unknown; resolved?: boolean };
    // Finishing an already protected operation must not strand a file that
    // was committed successfully. The budget gates new recovery operations.
    const completing = Boolean(old && (incoming.result && incoming.id && incoming.id === old.id && (old.pending || old.copyDraftId) || incoming.resolved && old.pending));
    const used = (db.prepare('SELECT COALESCE(SUM(LENGTH(CAST(resolution_json AS BLOB))),0) AS bytes FROM external_edits WHERE draft_id<>?').get(draftId) as { bytes: number }).bytes;
    if (!completing && used + Buffer.byteLength(serialized) > recoveryBudget) throw new BusinessError('RECOVERY_STORAGE_FULL');
    db.prepare(`INSERT INTO external_edits(draft_id,resolution_json) VALUES (?,?)
      ON CONFLICT(draft_id) DO UPDATE SET resolution_json=excluded.resolution_json`).run(draftId, serialized);
  }
  const listeners = new Set<(ids: string[]) => void>();
  const reloads = new Map<string, number>();
  let scanning: Promise<string[]> | undefined;
  let closed = false;
  let watcher: FSWatcher | undefined, debounce: ReturnType<typeof setTimeout> | undefined;
  let fallback: ReturnType<typeof setInterval> | undefined;
  let starting: Promise<void> | undefined;
  const missingSince = new Map<string, number>();
  const deletionDelay = 1_000;
  let deletionRetry: ReturnType<typeof setTimeout> | undefined;
  let checkForChanges: ((noteIds?: string[]) => Promise<unknown>) | undefined;
  function retryMissingCheck(delay = deletionDelay) {
    if (deletionRetry || !checkForChanges || closed) return;
    deletionRetry = setTimeout(() => { deletionRetry = undefined; if (!closed) void checkForChanges?.().catch(() => {}); }, delay);
    deletionRetry.unref();
  }
  function confirmMissing(key: string, missing: boolean) {
    if (!missing) { missingSince.delete(key); return false; }
    const now = performance.now(), first = missingSince.get(key) ?? now;
    if (now - first >= deletionDelay) return true;
    missingSince.set(key, first);
    retryMissingCheck(deletionDelay - (now - first));
    return false;
  }
  function recovery(draftId: string): { bodyMarkdown: string; createdAt: number; attachmentAssetIds: string[] } | null {
    const rows = db.prepare(`SELECT e.resolution_json FROM external_edits e JOIN drafts d ON d.id=e.draft_id
      WHERE d.target_note_id=(SELECT target_note_id FROM drafts WHERE id=?) AND e.resolution_json IS NOT NULL`).all(draftId) as { resolution_json: string }[];
    const copies = rows.map(row => JSON.parse(row.resolution_json)).filter(j => !(j.result || j.resolved) || j.pending || j.createdAt >= Date.now() - 7 * 86_400_000)
      .sort((a, b) => b.createdAt - a.createdAt);
    const latest = copies.find(j => typeof (j.mergeBody ?? j.before?.bodyMarkdown) === 'string');
    return latest ? { bodyMarkdown: latest.mergeBody ?? latest.before.bodyMarkdown, createdAt: latest.createdAt, attachmentAssetIds: latest.before?.attachmentAssetIds ?? [] } : null;
  }
  function loaded(draftId: string, body: string) {
    db.prepare(`INSERT INTO external_edits(draft_id,base_body,base_hash) VALUES (?,?,?)
      ON CONFLICT(draft_id) DO UPDATE SET base_body=excluded.base_body,base_hash=excluded.base_hash`)
      .run(draftId, body, hash(Buffer.from(body)));
  }
  function record(noteId: string, revision: string, mtime = Date.now()) {
    db.prepare(`INSERT INTO note_files VALUES (?,?,?,'present') ON CONFLICT(note_id) DO UPDATE SET
      content_hash=excluded.content_hash,mtime=excluded.mtime,status='present'`).run(noteId, revision, Math.trunc(mtime));
  }
  const activeSave = db.prepare("SELECT 1 FROM save_operations WHERE note_id=? AND phase IN ('preparing','prepared')");
  const activeDeletion = db.prepare('SELECT 1 FROM note_deletions WHERE note_id=?');
  const isChanging = (noteId: string) => Boolean(activeSave.get(noteId) || activeDeletion.get(noteId));
  async function inspect(draft: DraftSnapshot, requireIndexed = false): Promise<ExternalNoteState> {
    const baseline = db.prepare('SELECT base_body,base_hash,resolution_json FROM external_edits WHERE draft_id=?').get(draft.id) as { base_body: string; base_hash: string; resolution_json: string | null } | undefined;
    if (!draft.targetNoteId) return { kind: 'unchanged', diskRevision: 'new', diskBody: null, baseBody: null };
    const row = db.prepare('SELECT relative_path FROM notes WHERE id=?').get(draft.targetNoteId) as { relative_path: string } | undefined;
    if (!row) throw new BusinessError('NOTE_NOT_FOUND');
    const unreadable = { kind: 'unreadable', diskRevision: 'unreadable', diskBody: null, baseBody: baseline?.base_body ?? null } as const;
    const currentRef = () => (db.prepare('SELECT relative_path FROM notes WHERE id=?').get(draft.targetNoteId) as typeof row | undefined)?.relative_path;
    const hasOperation = () => isChanging(draft.targetNoteId!);
    let bytes: Buffer | null;
    try {
      bytes = await files.read(row.relative_path, 'notes');
    } catch { return unreadable; }
    const revision = bytes ? hash(bytes) : 'missing';
    if (closed) throw new BusinessError('LIBRARY_EPOCH_CHANGED');
    if (currentRef() !== row.relative_path || requireIndexed && hasOperation()) return unreadable;
    const indexed = db.prepare('SELECT content_hash,status,mtime FROM note_files WHERE note_id=?').get(draft.targetNoteId) as { content_hash: string | null; status: string; mtime: number } | undefined;
    if (!bytes) {
      if (indexed?.status !== 'missing' && !hasOperation()) db.prepare(`INSERT INTO note_files VALUES (?,NULL,0,'missing') ON CONFLICT(note_id) DO UPDATE SET status='missing'`).run(draft.targetNoteId);
      return { kind: 'missing', diskRevision: revision, diskBody: null, baseBody: baseline?.base_body ?? null };
    }
    const body = bytes.toString('utf8');
    // Index disk contents without touching the active editing buffer.
    if (!hasOperation()) {
      const contentChanged = indexed?.status !== 'present' || indexed.content_hash !== revision;
      let mtime: number;
      try {
        mtime = Math.trunc((await stat(await files.path(row.relative_path, 'notes'))).mtimeMs);
        if (contentChanged || indexed.mtime !== mtime) {
          const confirmed = await files.read(row.relative_path, 'notes');
          if (!confirmed?.equals(bytes)) return unreadable;
        }
      } catch { return unreadable; }
      if (closed) throw new BusinessError('LIBRARY_EPOCH_CHANGED');
      if (currentRef() !== row.relative_path || hasOperation()) return unreadable;
      if (contentChanged || indexed.mtime !== mtime) db.transaction(() => {
        if (contentChanged) projectNote(db, { id: draft.targetNoteId!, ref: row.relative_path, body, updatedAt: mtime }, url => images.resolveLink(row.relative_path, url));
        else db.prepare('UPDATE notes SET updated_at=? WHERE id=?').run(mtime, draft.targetNoteId);
        record(draft.targetNoteId!, revision, mtime);
      })();
    }
    const journal = baseline?.resolution_json ? JSON.parse(baseline.resolution_json) : null;
    return { kind: baseline?.base_hash === revision && !journal?.pending ? 'unchanged' : 'changed', diskRevision: revision, diskBody: body, baseBody: baseline?.base_body ?? null,
      ...(typeof journal?.mergeBody === 'string' ? { mergeBody: journal.mergeBody } : {}), recoveryAvailable: Boolean(draft.id && recovery(draft.id)) };
  }
  async function assertBaseline(draftId: string, ref: string, local?: string) {
    const row = db.prepare('SELECT base_hash FROM external_edits WHERE draft_id=?').get(draftId) as { base_hash: string | null } | undefined;
    const bytes = await files.read(ref, 'notes');
    if (!bytes) throw new BusinessError('NOTE_FILE_MISSING');
    const revision = hash(bytes);
    if (!row?.base_hash || revision !== row.base_hash && (local === undefined || revision !== hash(Buffer.from(local)))) throw new BusinessError('EXTERNAL_CHANGE');
  }
  async function findPaths(ref = 'notes'): Promise<string[]> {
    let entries;
    try { entries = await readdir(await files.path(ref, 'notes'), { withFileTypes: true }); }
    catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return []; throw cause; }
    const paths: string[] = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const child = `${ref}/${entry.name}`;
      if (entry.isDirectory()) paths.push(...await findPaths(child));
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) paths.push(child);
    }
    return paths;
  }
  async function discoverPaths() {
    const root = await readdir(files.root, { withFileTypes: true });
    return [...root.filter(entry => entry.isFile() && isWorkspaceNoteRef(entry.name)).map(entry => entry.name), ...await findPaths()];
  }
  function notify(ids: string[]) { if (!closed) for (const listener of listeners) listener(ids); }
  function reconcile(noteIds?: string[], requireIndexed = false): Promise<string[]> {
    if (scanning) return scanning.catch(() => []).then(() => reconcile(noteIds, requireIndexed));
    scanning = (async () => {
      const changed: string[] = [];
      if (!await deletion.workspaceIsPresent()) {
        missingSince.clear();
        if (requireIndexed) throw new BusinessError('NOTE_REFERENCES_UNAVAILABLE');
        return changed;
      }
      if (closed) return changed;
      const assetsChanged = !noteIds && await images.discover(() => closed, async (key, missing) => {
        if (!confirmMissing(key, missing) || !await deletion.workspaceIsPresent()) return false;
        missingSince.delete(key);
        return true;
      });
      if (closed) return changed;
      // A directory event can discover a new file before the watcher has begun emitting events for it.
      if (assetsChanged) retryMissingCheck();
      let candidates: string[] | undefined;
      const all = db.prepare('SELECT id,relative_path FROM notes').all() as { id: string; relative_path: string }[];
      const notes = noteIds ? all.filter(note => noteIds.includes(note.id)) : all;
      for (const note of notes) {
        if (closed) break;
        const before = db.prepare('SELECT * FROM note_files WHERE note_id=?').get(note.id);
        let renamed = false;
        try {
          const draft = { id: '', targetNoteId: note.id } as DraftSnapshot;
          let state = await inspect(draft, requireIndexed);
          let matchingPath = false;
          if (state.kind === 'missing') {
            candidates ??= await discoverPaths();
            const occupied = db.prepare('SELECT 1 FROM notes WHERE relative_path=? COLLATE NOCASE AND id<>?');
            const matches = candidates.filter(ref => basename(ref).toLowerCase().endsWith(`--${note.id.toLowerCase()}.md`) && !occupied.get(ref, note.id));
            matchingPath = matches.length > 0;
            if (matches.length === 1 && !isChanging(note.id)) {
              db.prepare('UPDATE notes SET relative_path=? WHERE id=? AND relative_path=?').run(matches[0], note.id, note.relative_path); renamed = true;
              state = await inspect(draft, requireIndexed);
            }
          }
          const key = `note:${note.id}`;
          if (confirmMissing(key, state.kind === 'missing' && !matchingPath && !isChanging(note.id)) &&
              await deletion.workspaceIsPresent() && !closed && !isChanging(note.id) &&
              (db.prepare('SELECT relative_path FROM notes WHERE id=?').get(note.id) as { relative_path: string } | undefined)?.relative_path === note.relative_path) {
            if (!isAbsentOnDisk(join(files.root, note.relative_path))) {
              missingSince.delete(key);
              state = await inspect(draft, requireIndexed);
            } else if (deletion.removeNote(note.id)) {
              missingSince.delete(key);
              changed.push(note.id);
              continue;
            }
          }
          if (requireIndexed && state.kind === 'unreadable') throw new BusinessError('NOTE_REFERENCES_UNAVAILABLE');
          if ((assetsChanged || requireIndexed) && state.diskBody !== null && !isChanging(note.id)) {
            const { relative_path: ref } = db.prepare('SELECT relative_path FROM notes WHERE id=?').get(note.id) as { relative_path: string };
            db.transaction(() => projectNoteImages(db, { id: note.id, body: state.diskBody! }, url => images.resolveLink(ref, url)))();
          }
        } catch { if (requireIndexed) throw new BusinessError('NOTE_REFERENCES_UNAVAILABLE'); continue; }
        if (!closed && (renamed || JSON.stringify(before) !== JSON.stringify(db.prepare('SELECT * FROM note_files WHERE note_id=?').get(note.id)))) changed.push(note.id);
      }
      if (!noteIds && !closed) {
        candidates ??= await discoverPaths();
        const known = db.prepare('SELECT 1 FROM notes WHERE relative_path=? COLLATE NOCASE');
        const pending = db.prepare("SELECT 1 FROM save_operations WHERE target_ref=? COLLATE NOCASE AND phase IN ('preparing','prepared')");
        for (const ref of candidates) {
          if (closed) break;
          if (!isWorkspaceNoteRef(ref) || known.get(ref) || pending.get(ref)) continue;
          try {
            const mtime = (await stat(await files.path(ref, 'notes'))).mtimeMs;
            const bytes = await files.read(ref, 'notes');
            if (!bytes || closed || known.get(ref) || pending.get(ref)) continue;
            const body = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            const id = randomUUID();
            db.transaction(() => {
              projectNote(db, { id, ref, body, updatedAt: Math.trunc(mtime) }, url => images.resolveLink(ref, url));
              record(id, hash(bytes), mtime);
            })();
            changed.push(id);
            retryMissingCheck();
          } catch { /* A removed, inaccessible, or non-UTF-8 file can be retried on a later scan. */ }
        }
      }
      if (changed.length || assetsChanged) notify(changed);
      return changed;
    })().finally(() => { scanning = undefined; });
    return scanning;
  }
  function* retainedEdits() {
    const rows = db.prepare(`SELECT e.draft_id,e.base_body,e.resolution_json,d.lifecycle,n.relative_path FROM external_edits e
      JOIN drafts d ON d.id=e.draft_id LEFT JOIN notes n ON n.id=d.target_note_id`).all() as
      { draft_id: string; base_body: string | null; resolution_json: string | null; lifecycle: string; relative_path: string | null }[];
    for (const row of rows) {
      let journal = row.resolution_json ? JSON.parse(row.resolution_json) : null;
      if ((journal?.result || journal?.resolved) && !journal.pending && journal.createdAt < Date.now() - 7 * 86_400_000) {
        db.prepare('UPDATE external_edits SET resolution_json=NULL WHERE draft_id=?').run(row.draft_id);
        journal = null;
      }
      const base = ['active', 'retained'].includes(row.lifecycle) ? row.base_body : null;
      const bodies = [base, journal?.before?.bodyMarkdown, journal?.disk, journal?.mergeBody].filter((body): body is string => typeof body === 'string');
      yield { ref: row.relative_path ?? 'notes/new.md', bodies, attachmentIds: (journal?.before?.attachmentAssetIds ?? []) as string[] };
    }
  }
  return { loaded, assertBaseline, inspect, record, reconcile, recovery, retainedEdits, writeJournal, notify, discoverPaths,
    complete(draft: DraftSnapshot) {
      const row = db.prepare('SELECT resolution_json FROM external_edits WHERE draft_id=?').get(draft.id) as { resolution_json: string | null } | undefined;
      const journal = row?.resolution_json ? JSON.parse(row.resolution_json) : null;
      if (journal?.pending && journal.mergeBody === draft.bodyMarkdown) {
        delete journal.mergeBody;
        writeJournal(draft.id, { ...journal, pending: false, result: { draft }, createdAt: Date.now() });
      }
    },
    reloaded(draftId: string) { reloads.set(draftId, (reloads.get(draftId) ?? 0) + 1); },
    release(draftId: string) {
      reloads.delete(draftId);
      db.prepare('UPDATE external_edits SET base_body=NULL,base_hash=NULL WHERE draft_id=?').run(draftId);
      const row = db.prepare('SELECT resolution_json FROM external_edits WHERE draft_id=?').get(draftId) as { resolution_json: string | null } | undefined;
      const journal = row?.resolution_json ? JSON.parse(row.resolution_json) : null;
      if (journal?.pending) writeJournal(draftId, { ...journal, pending: false, resolved: true, createdAt: Date.now() });
    },
    revision(draftId: string): string {
      const row = db.prepare('SELECT resolution_json FROM external_edits WHERE draft_id=?').get(draftId) as { resolution_json: string | null } | undefined;
      const journalId = row?.resolution_json ? JSON.parse(row.resolution_json).id : null;
      return `${reloads.get(draftId) ?? 0}:${journalId ?? ''}`;
    },
    startWatching(check: (noteIds?: string[]) => Promise<unknown> = reconcile) {
      if (starting) return starting;
      checkForChanges = check;
      starting = (async () => {
        if (closed) return;
        watcher = watch(files.root, { ignoreInitial: true, followSymlinks: false, atomic: 1000,
          ignored: path => {
            const ref = relative(files.root, path).split(sep).join('/').toLowerCase();
            return Boolean(ref && ref !== 'notes' && !ref.startsWith('notes/') && ref !== 'assets' && !ref.startsWith('assets/') && !isWorkspaceNoteRef(ref));
          },
          awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 100 } });
        const pendingIds = new Set<string>();
        let full = false, noteImagesChanged = false;
        const schedule = () => { clearTimeout(debounce); debounce = setTimeout(() => {
          if (closed) return;
          const ids = full ? undefined : [...pendingIds]; pendingIds.clear(); full = false;
          if (noteImagesChanged) { noteImagesChanged = false; notify([]); }
          if (!ids || ids.length) void check(ids).catch(() => {});
        }, 300); };
        watcher.on('all', (event, path) => {
          if (closed) return;
          const ref = relative(files.root, path).split(sep).join('/');
          if (event.endsWith('Dir') || /^assets\//i.test(ref)) full = true;
          else if (/^notes\//i.test(ref) && imageMimeForPath(ref)) {
            if (event !== 'add' && event !== 'unlink') return;
            noteImagesChanged = true;
          } else {
            const known = db.prepare('SELECT id FROM notes WHERE relative_path=? COLLATE NOCASE').get(ref) as { id: string } | undefined;
            const identity = basename(ref).match(/--([a-f0-9-]{36})\.md$/i)?.[1].toLowerCase();
            if (known) pendingIds.add(known.id);
            else if (event === 'add' && isWorkspaceNoteRef(ref)) full = true;
            else if (identity) pendingIds.add(identity);
          }
          schedule();
        });
        watcher.on('error', () => { full = true; schedule(); });
        await new Promise<void>(resolve => { watcher!.once('ready', resolve); watcher!.once('error', () => { resolve(); }); });
        await check(); if (closed) return;
        fallback = setInterval(() => { if (!closed) void check().catch(() => {}); }, 60_000); fallback.unref();
      })();
      return starting;
    },
    close() { closed = true; listeners.clear(); clearTimeout(debounce); clearTimeout(deletionRetry); clearInterval(fallback); void watcher?.close(); },
    retainedAssetIds() {
      const ids = new Set<string>();
      for (const { ref, bodies, attachmentIds } of retainedEdits()) {
        for (const id of attachmentIds) ids.add(id);
        const resolve = (url: string) => images.resolveLink(ref, url);
        for (const body of bodies) for (const image of markdownImages(body, resolve)) ids.add(image.assetId);
      }
      return [...ids];
    },
    subscribe(listener: (ids: string[]) => void) { listeners.add(listener); return () => listeners.delete(listener); } };
}
