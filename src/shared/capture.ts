import type { MaterialSource } from './annotations';
import type { AssetView, Result } from './contracts';
import type { RectPx } from './image-geometry';
import { z } from 'zod';

export const captureIdSchema = z.object({ captureSessionId: z.uuid() }).strict();
export const captureContextSchema = z.object({ materialCollectionId: z.uuid().optional() }).strict();
export const captureConfirmSchema = captureIdSchema.extend({ selection: z.object({ x: z.number().finite(), y: z.number().finite(),
  width: z.number().finite().positive(), height: z.number().finite().positive() }).strict() }).strict();
export const captureFinishSchema = captureIdSchema.extend({ expectedEditSeq: z.number().int().nonnegative(),
  action: z.enum(['basket', 'draft']), outputAssetId: z.uuid().optional() }).strict();

export interface CapturedMaterial { materialId: string; asset: AssetView }
export interface DisplaySnapshot { id: string; bounds: RectPx; scaleFactor: number; rotation: number }
export interface FrozenCapture { bytes: Uint8Array; width: number; height: number; display: DisplaySnapshot; source: MaterialSource }
export interface CaptureView {
  captureSessionId: string; state: 'acquiring' | 'selecting' | 'publishing' | 'editing';
  width: number; height: number; display: DisplaySnapshot | null; material: CapturedMaterial | null;
}
export interface CaptureCompleted { materialId: string; action: 'basket' | 'draft' | 'retain'; draftId?: string }
export interface CaptureBridge {
  begin(input?: { materialCollectionId?: string }): Promise<Result<CaptureView>>;
  getSession(): Promise<Result<{ view: CaptureView; frameUrl: string | null }>>;
  confirm(input: { captureSessionId: string; selection: RectPx }): Promise<Result<CapturedMaterial>>;
  cancel(input: { captureSessionId: string }): Promise<Result<void>>;
  finish(input: { captureSessionId: string; expectedEditSeq: number; action: 'basket' | 'draft'; outputAssetId?: string }): Promise<Result<CaptureCompleted>>;
  onCompleted(callback: (event: CaptureCompleted) => void): () => void;
}
