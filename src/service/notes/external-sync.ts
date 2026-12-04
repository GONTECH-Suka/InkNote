import type Database from 'better-sqlite3';
import { hash, type LibraryFiles } from '../storage/files';
import { BusinessError } from '../errors';
import { readdir, stat } from 'node:fs/promises';
import { basename, relative, sep } from 'node:path';
import { markdownImages, markdownTitle } from '../../shared/markdown';
import type { DraftSnapshot } from '../../shared/contracts';
import type { ExternalNoteState } from '../../shared/external-notes';
import { watch, type FSWatcher } from 'chokidar';

// Baselines belong to an editing session, not to the latest watcher event.
export function createExternalSync(db: Database.Database, files: LibraryFiles) {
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
  let scanning: Promise<string[]> | undefined;
  let closed = false;
  let watcher: FSWatcher | undefined, debounce: ReturnType<typeof setTimeout> | undefined;
  let fallback: ReturnType<typeof setInterval> | undefined;
  let starting: Promise<void> | undefined;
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
  function record(noteId: string, body: string, mtime = Date.now()) {
    db.prepare(`INSERT INTO note_files VALUES (?,?,?,'present') ON CONFLICT(note_id) DO UPDATE SET
      content_hash=excluded.content_hash,mtime=excluded.mtime,status='present'`).run(noteId, hash(Buffer.from(body)), Math.trunc(mtime));
  }
  async function inspect(draft: DraftSnapshot): Promise<ExternalNoteState> {
    const baseline = db.prepare('SELECT base_body,base_hash,resolution_json FROM external_edits WHERE draft_id=?').get(draft.id) as { base_body: string; base_hash: string; resolution_json: string | null } | undefined;
    if (!draft.targetNoteId) return { kind: 'unchanged', diskRevision: 'new', diskBody: null, baseBody: null };
    const row = db.prepare('SELECT relative_path FROM notes WHERE id=?').get(draft.targetNoteId) as { relative_path: string } | undefined;
    if (!row) throw new BusinessError('NOTE_NOT_FOUND');
    let bytes: Buffer | null;
    try {
      bytes = await files.read(row.relative_path);
      const check = await files.read(row.relative_path);
      if (bytes && (!check || !check.equals(bytes))) throw new Error('CHANGING');
    } catch { return { kind: 'unreadable', diskRevision: 'unreadable', diskBody: null, baseBody: baseline?.base_body ?? null }; }
    const revision = bytes ? hash(bytes) : 'missing';
    if (closed) throw new BusinessError('LIBRARY_EPOCH_CHANGED');
    if (!bytes) {
      db.prepare(`INSERT INTO note_files VALUES (?,NULL,0,'missing') ON CONFLICT(note_id) DO UPDATE SET status='missing'`).run(draft.targetNoteId);
      return { kind: 'missing', diskRevision: revision, diskBody: null, baseBody: baseline?.base_body ?? null };
    }
    const body = bytes.toString('utf8');
    // Index disk contents without touching the active editing buffer.
    if (!db.prepare("SELECT 1 FROM save_operations WHERE note_id=? AND phase IN ('preparing','prepared')").get(draft.targetNoteId)) {
      const info = await stat(await files.path(row.relative_path));
      const confirmed = await files.read(row.relative_path);
      if (closed) throw new BusinessError('LIBRARY_EPOCH_CHANGED');
      if (!confirmed || !confirmed.equals(bytes)) return { kind: 'unreadable', diskRevision: 'unreadable', diskBody: null, baseBody: baseline?.base_body ?? null };
      if (db.prepare("SELECT 1 FROM save_operations WHERE note_id=? AND phase IN ('preparing','prepared')").get(draft.targetNoteId)) return { kind: 'unreadable', diskRevision: 'unreadable', diskBody: null, baseBody: baseline?.base_body ?? null };
      db.transaction(() => {
        db.prepare('UPDATE notes SET title_cache=?,body_search_cache=?,updated_at=? WHERE id=?').run(markdownTitle(body), body, Math.trunc(info.mtimeMs), draft.targetNoteId);
        db.prepare('DELETE FROM note_assets WHERE note_id=?').run(draft.targetNoteId);
        for (const { assetId } of markdownImages(body)) if (db.prepare('SELECT 1 FROM assets WHERE id=?').get(assetId)) db.prepare('INSERT OR IGNORE INTO note_assets VALUES (?,?)').run(draft.targetNoteId, assetId);
        record(draft.targetNoteId!, body, info.mtimeMs);
      })();
    }
    const journal = baseline?.resolution_json ? JSON.parse(baseline.resolution_json) : null;
    return { kind: baseline?.base_hash === revision && !journal?.pending ? 'unchanged' : 'changed', diskRevision: revision, diskBody: body, baseBody: baseline?.base_body ?? null,
      ...(typeof journal?.mergeBody === 'string' ? { mergeBody: journal.mergeBody } : {}), recoveryAvailable: Boolean(recovery(draft.id)) };
  }
  async function assertBaseline(draftId: string, ref: string, local: string) {
    const row = db.prepare('SELECT base_hash FROM external_edits WHERE draft_id=?').get(draftId) as { base_hash: string | null } | undefined;
    const bytes = await files.read(ref);
    if (!bytes) throw new BusinessError('NOTE_FILE_MISSING');
    if (!row?.base_hash || hash(bytes) !== row.base_hash && hash(bytes) !== hash(Buffer.from(local))) throw new BusinessError('EXTERNAL_CHANGE');
  }
  async function findPaths(ref = 'notes'): Promise<string[]> {
    const entries = await readdir(await files.path(ref), { withFileTypes: true });
    const paths: string[] = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const child = `${ref}/${entry.name}`;
      if (entry.isDirectory()) paths.push(...await findPaths(child));
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) paths.push(child);
    }
    return paths;
  }
  function reconcile(noteIds?: string[]): Promise<string[]> {
    if (scanning) return scanning.then(() => reconcile(noteIds));
    scanning = (async () => {
      const changed: string[] = [];
      let candidates: string[] | undefined;
      const all = db.prepare('SELECT id,relative_path FROM notes').all() as { id: string; relative_path: string }[];
      const notes = noteIds ? all.filter(note => noteIds.includes(note.id)) : all;
      for (const note of notes) {
        if (closed) break;
        const before = db.prepare('SELECT * FROM note_files WHERE note_id=?').get(note.id);
        let renamed = false;
        try {
          let absent = false;
          try { absent = !await files.read(note.relative_path); } catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ENOENT') absent = true; else throw cause; }
          if (absent) {
            candidates ??= await findPaths();
            const matches = candidates.filter(ref => basename(ref).toLowerCase().endsWith(`--${note.id.toLowerCase()}.md`));
            if (matches.length === 1 && !db.prepare('SELECT 1 FROM notes WHERE relative_path=? AND id<>?').get(matches[0], note.id)) {
              db.prepare('UPDATE notes SET relative_path=? WHERE id=? AND relative_path=?').run(matches[0], note.id, note.relative_path); renamed = true;
            }
          }
          await inspect({ id: '', targetNoteId: note.id } as DraftSnapshot);
        } catch { continue; }
        if (!closed && (renamed || JSON.stringify(before) !== JSON.stringify(db.prepare('SELECT * FROM note_files WHERE note_id=?').get(note.id)))) changed.push(note.id);
      }
      if (!closed && changed.length) for (const listener of listeners) listener(changed);
      return changed;
    })().finally(() => { scanning = undefined; });
    return scanning;
  }
  return { loaded, assertBaseline, inspect, record, reconcile, recovery, writeJournal,
    complete(draft: DraftSnapshot) {
      const row = db.prepare('SELECT resolution_json FROM external_edits WHERE draft_id=?').get(draft.id) as { resolution_json: string | null } | undefined;
      const journal = row?.resolution_json ? JSON.parse(row.resolution_json) : null;
      if (journal?.pending && journal.mergeBody === draft.bodyMarkdown) {
        delete journal.mergeBody;
        writeJournal(draft.id, { ...journal, pending: false, result: { draft }, createdAt: Date.now() });
      }
    },
    release(draftId: string) {
      db.prepare('UPDATE external_edits SET base_body=NULL,base_hash=NULL WHERE draft_id=?').run(draftId);
      const row = db.prepare('SELECT resolution_json FROM external_edits WHERE draft_id=?').get(draftId) as { resolution_json: string | null } | undefined;
      const journal = row?.resolution_json ? JSON.parse(row.resolution_json) : null;
      if (journal?.pending) writeJournal(draftId, { ...journal, pending: false, resolved: true, createdAt: Date.now() });
    },
    revision(draftId: string): string {
      const row = db.prepare('SELECT resolution_json FROM external_edits WHERE draft_id=?').get(draftId) as { resolution_json: string | null } | undefined;
      return row?.resolution_json ? JSON.parse(row.resolution_json).id ?? 'initial' : 'initial';
    },
    startWatching(check: (noteIds?: string[]) => Promise<unknown> = reconcile) {
      if (starting) return starting;
      starting = (async () => {
        const path = await files.path('notes'); if (closed) return;
        watcher = watch(path, { ignoreInitial: true, followSymlinks: false, atomic: 1000,
          awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 100 } });
        const pendingIds = new Set<string>(); let full = false;
        const schedule = () => { clearTimeout(debounce); debounce = setTimeout(() => {
          const ids = full ? undefined : [...pendingIds]; pendingIds.clear(); full = false;
          if (!closed && (!ids || ids.length)) void check(ids).catch(() => {});
        }, 300); };
        watcher.on('all', (event, path) => {
          if (closed) return;
          if (event.endsWith('Dir')) full = true;
          else {
            const ref = relative(files.root, path).split(sep).join('/');
            const known = db.prepare('SELECT id FROM notes WHERE relative_path=?').get(ref) as { id: string } | undefined;
            const identity = basename(ref).match(/--([a-f0-9-]{36})\.md$/i)?.[1].toLowerCase();
            if (known) pendingIds.add(known.id); else if (identity) pendingIds.add(identity);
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
    close() { closed = true; listeners.clear(); clearTimeout(debounce); clearInterval(fallback); void watcher?.close(); },
    retainedAssetIds() {
      const ids = new Set<string>();
      for (const row of db.prepare('SELECT e.draft_id,e.base_body,e.resolution_json,d.lifecycle FROM external_edits e JOIN drafts d ON d.id=e.draft_id').all() as { draft_id: string; base_body: string | null; resolution_json: string | null; lifecycle: string }[]) {
        let journal = row.resolution_json ? JSON.parse(row.resolution_json) : null;
        if ((journal?.result || journal?.resolved) && !journal.pending && journal.createdAt < Date.now() - 7 * 86_400_000) { db.prepare('UPDATE external_edits SET resolution_json=NULL WHERE draft_id=?').run(row.draft_id); journal = null; }
        for (const id of journal?.before?.attachmentAssetIds ?? []) ids.add(id);
        for (const body of [['active','retained'].includes(row.lifecycle) ? row.base_body : null, journal?.before?.bodyMarkdown, journal?.disk, journal?.mergeBody]) if (typeof body === 'string') for (const image of markdownImages(body)) ids.add(image.assetId);
      }
      return [...ids];
    },
    subscribe(listener: (ids: string[]) => void) { listeners.add(listener); return () => listeners.delete(listener); } };
}
