import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { changed, type FileBuffer } from './useOpenFiles';
import type { InkNoteBridge } from '../../shared/bridge';
import type { DraftSnapshot } from '../../shared/contracts';
import { resultValue } from './user-feedback';

export function useExternalNotes(options: {
  api: InkNoteBridge; epoch: string | null | undefined; ready: boolean;
  files(): FileBuffer[]; get(id: string): FileBuffer | undefined; put(file: FileBuffer): void;
  busy(id: string): boolean; blocked(): boolean; refresh(): Promise<void>;
  stage(file: FileBuffer): Promise<DraftSnapshot>; cancelTimer(id: string): void;
}) {
  const current = useRef(options); current.current = options;
  const [reloading, setReloading] = useState<string | null>(null);
  const check = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    if (!options.ready) return;
    let disposed = false, running = false, composing = false;
    const checkAll = async () => {
      if (running || disposed || !current.current.api.notes.getExternalState) return;
      running = true;
      try {
        for (const snapshot of current.current.files()) {
          const o = current.current, id = snapshot.record.id;
          if (!snapshot.record.targetNoteId || o.busy(id) || snapshot.operation) continue;
          const response = await o.api.notes.getExternalState({ draftId: id });
          if (disposed || !response.ok) continue;
          const state = response.value, latest = o.get(id); if (!latest || o.busy(id)) continue;
          if (state.kind === 'unchanged') {
            if (latest.external || Boolean(latest.externalRecovery) !== Boolean(state.recoveryAvailable)) o.put({ ...latest, external: undefined, externalRecovery: state.recoveryAvailable });
            continue;
          }
          o.cancelTimer(id);
          const matchesDisk = latest.text === state.diskBody && !latest.record.attachmentAssetIds.length && !latest.record.decisions.length && (!state.mergeBody || state.mergeBody === latest.text);
          if (state.kind !== 'changed' || changed(latest) && !matchesDisk || composing || o.blocked()) {
            if (changed(latest)) await o.stage(latest);
            if (disposed) continue;
            const protectedFile = o.get(id); if (!protectedFile) continue;
            if (protectedFile.external?.diskRevision !== state.diskRevision || protectedFile.external.kind !== state.kind) o.put({ ...protectedFile, external: state });
            continue;
          }
          // Commit read-only before awaiting the adoption so keyboard input
          // cannot race a clean-buffer replacement.
          flushSync(() => setReloading(id));
          const locked = o.get(id); if (!locked || changed(locked) && locked.text !== state.diskBody || o.blocked()) continue;
          const adopted = resultValue(await o.api.notes.resolveExternalChange({ draftId: id, expectedEditSeq: locked.record.editSeq,
            diskRevision: state.diskRevision, action: 'adopt', resolutionId: crypto.randomUUID() }));
          if (disposed) continue;
          const after = o.get(id); if (!after) continue;
          o.put({ ...after, record: adopted.draft, text: adopted.draft.bodyMarkdown, revision: after.revision + 1,
            savedRevision: after.revision + 1, external: undefined, externalRecovery: true, error: undefined });
          await o.refresh();
        }
      } catch { /* Next event/focus rechecks; saving still checks its baseline. */ }
      finally { running = false; if (!disposed) setReloading(null); }
    };
    check.current = checkAll;
    const focus = () => { void checkAll(); void current.current.refresh().catch(() => {}); };
    const startComposition = () => { composing = true; }, endComposition = () => { composing = false; void checkAll(); };
    window.addEventListener('focus', focus); window.addEventListener('compositionstart', startComposition); window.addEventListener('compositionend', endComposition);
    const unsubscribe = options.api.runtime.onNotesChanged?.(() => { void checkAll(); void current.current.refresh().catch(() => {}); });
    const timer = setInterval(() => void checkAll(), 1500); void checkAll();
    return () => { disposed = true; clearInterval(timer); unsubscribe?.(); window.removeEventListener('focus', focus);
      window.removeEventListener('compositionstart', startComposition); window.removeEventListener('compositionend', endComposition); };
  }, [options.ready, options.epoch]);
  return { reloading, check: () => check.current() };
}
