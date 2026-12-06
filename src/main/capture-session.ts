import { randomUUID } from 'node:crypto';
import type { Result } from '../shared/contracts';
import type { CapturedMaterial, CaptureView, FrozenCapture, DisplaySnapshot } from '../shared/capture';
import type { MaterialSource } from '../shared/annotations';
import { pixelCrop, type RectPx } from '../shared/image-geometry';

interface CaptureAdapter {
  freeze(): Promise<FrozenCapture>;
  isDisplayCurrent(display: DisplaySnapshot): boolean;
  restore(): Promise<void>;
  publish(input: { importId: string; bytes: Uint8Array; selection: RectPx; source: MaterialSource; materialCollectionId?: string }): Promise<Result<CapturedMaterial>>;
  discard(material: Pick<CapturedMaterial, 'materialId'>): Promise<Result<void>>;
}
function failure(code: string): Result<never> { return { ok: false, error: { code, messageKey: code, actions: [] } }; }
export function createCapture(adapter: CaptureAdapter) {
  let session: { view: CaptureView; importId: string; frame: FrozenCapture | null; materialCollectionId?: string; selection?: RectPx; pending?: Promise<Result<CapturedMaterial>>; cancelling?: Promise<Result<void>>; cancelRequested?: boolean } | null = null;
  return {
    get({ captureSessionId }: { captureSessionId: string }): Result<CaptureView> {
      return session?.view.captureSessionId === captureSessionId ? { ok: true, value: structuredClone(session.view) } : failure('CAPTURE_SESSION_INVALID');
    },
    frame({ captureSessionId }: { captureSessionId: string }): Uint8Array | null {
      return session?.view.captureSessionId === captureSessionId ? session.frame?.bytes ?? null : null;
    },
    async begin(input: { trigger: 'shortcut' | 'tray' | 'workbench'; materialCollectionId?: string }): Promise<Result<CaptureView>> {
      if (session) return failure('CAPTURE_BUSY');
      const current = { view: { captureSessionId: randomUUID(), state: 'acquiring' as CaptureView['state'],
        width: 0, height: 0, display: null, material: null } as CaptureView, importId: randomUUID(), frame: null as FrozenCapture | null,
        materialCollectionId: input.trigger === 'workbench' ? input.materialCollectionId : undefined };
      session = current;
      try {
        const frame = await adapter.freeze();
        if (session !== current) return failure('CAPTURE_SESSION_INVALID');
        if (!adapter.isDisplayCurrent(frame.display)) throw new Error('DISPLAY_CHANGED');
        current.frame = frame;
        current.view = { ...current.view, state: 'selecting', width: frame.width, height: frame.height, display: frame.display };
        return { ok: true, value: structuredClone(current.view) };
      } catch (error) {
        if (session === current) session = null;
        await adapter.restore();
        const code = error instanceof Error && ['DISPLAY_CHANGED', 'CAPTURE_SOURCE_UNAVAILABLE', 'IMAGE_TOO_LARGE'].includes(error.message) ? error.message : 'CAPTURE_FAILED';
        return failure(code);
      }
    },
    async confirm(input: { captureSessionId: string; selection: RectPx }): Promise<Result<CapturedMaterial>> {
      const current = session;
      if (!current || current.view.captureSessionId !== input.captureSessionId) return failure('CAPTURE_SESSION_INVALID');
      if (current.cancelRequested) return failure('CANCELLED');
      let selection: RectPx;
      try { selection = pixelCrop(input.selection, current.view); } catch (error) { return failure((error as Error).message); }
      if (current.selection && JSON.stringify(current.selection) !== JSON.stringify(selection)) return failure('CAPTURE_SELECTION_CHANGED');
      if (current.view.material) return { ok: true, value: current.view.material };
      if (current.pending) return current.pending;
      if (!current.frame) return failure('CAPTURE_NOT_READY');
      if (!adapter.isDisplayCurrent(current.frame.display)) return failure('DISPLAY_CHANGED');
      current.selection = selection;
      current.view.state = 'publishing';
      const frame = current.frame;
      const pending = adapter.publish({ importId: current.importId, bytes: frame.bytes, selection, source: frame.source, ...(current.materialCollectionId ? { materialCollectionId: current.materialCollectionId } : {}) })
        .catch(() => failure('STORAGE_UNWRITABLE')).then(result => {
          if (result.ok) { current.view.material = result.value; current.view.state = 'editing'; current.frame = null; }
          else current.view.state = 'selecting';
          current.pending = undefined;
          return current.cancelRequested ? failure('CANCELLED') : result;
        });
      current.pending = pending;
      return pending;
    },
    async cancel({ captureSessionId }: { captureSessionId: string }): Promise<Result<void>> {
      const current = session;
      if (!current || current.view.captureSessionId !== captureSessionId) return failure('CAPTURE_SESSION_INVALID');
      if (current.cancelling) return current.cancelling;
      current.cancelRequested = true;
      const task = (async (): Promise<Result<void>> => {
        await current.pending;
        if (current.selection) {
          const removed = await adapter.discard({ materialId: current.importId });
          if (!removed.ok) return removed;
        }
        if (session === current) session = null;
        current.frame = null; await adapter.restore();
        return { ok: true, value: undefined };
      })().catch(() => failure('STORAGE_UNAVAILABLE'));
      current.cancelling = task;
      try { return await task; } finally { current.cancelling = undefined; }
    },
    async release({ captureSessionId }: { captureSessionId: string }): Promise<Result<void>> {
      if (!session || session.view.captureSessionId !== captureSessionId) return failure('CAPTURE_SESSION_INVALID');
      if (session.pending || session.cancelRequested) return failure('CAPTURE_BUSY');
      session = null; await adapter.restore(); return { ok: true, value: undefined };
    },
    async abandonCancelled({ captureSessionId }: { captureSessionId: string }) {
      if (session?.view.captureSessionId !== captureSessionId || !session.cancelRequested || session.pending || session.cancelling) return;
      // The service keeps unpublished captures pending and retries their cleanup on reopen.
      session = null;
      await adapter.restore();
    },
  };
}
