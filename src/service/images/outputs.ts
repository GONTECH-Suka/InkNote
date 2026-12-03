import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { annotationSchema } from '../../shared/annotations';
import { outputSpecSchema, type OutputPreparation, type OutputSpec, type OutputTicket } from '../../shared/images';
import type { AssetView } from '../../shared/contracts';
import { pixelCrop } from '../../shared/image-geometry';
import { BusinessError } from '../errors';
import type { createImages } from './index';

const fail = (code: string): never => { throw new BusinessError(code); };
// Q/C labels are part of rendered pixels; never reuse images from an older label scheme.
const outputKey = (spec: OutputSpec) => JSON.stringify(spec.includeAnnotations ? { ...spec, annotationRenderVersion: 2 } : spec);
export function createImageOutputs(db: Database.Database, images: ReturnType<typeof createImages>) {
  const tickets = new Map<string, { owner: string; expires: number; view: OutputTicket; assetId: string; pending?: Promise<AssetView> }>();
  const publications = new Map<string, Promise<AssetView>>();
  const current = (spec: OutputSpec) => {
    const row = db.prepare('SELECT original_asset_id,edit_seq,annotations_json FROM materials WHERE id=? AND deleted_at IS NULL').get(spec.materialId) as {
      original_asset_id: string; edit_seq: number; annotations_json: string;
    } | undefined;
    if (!row) return fail('MATERIAL_NOT_FOUND');
    if (row.edit_seq !== spec.editSeq) return fail('STALE_MATERIAL');
    return row;
  };
  async function publish(spec: OutputSpec, bytes: Buffer, id: string = randomUUID(), stillAuthorized = () => true) {
    current(spec);
    if (!stillAuthorized()) return fail('OUTPUT_TICKET_INVALID');
    const key = outputKey(spec), pending = publications.get(key);
    if (pending) {
      const asset = await pending;
      current(spec);
      if (!stillAuthorized()) return fail('OUTPUT_TICKET_INVALID');
      return asset;
    }
    const task = publishOnce(spec, bytes, id, stillAuthorized);
    publications.set(key, task);
    try { return await task; } finally { if (publications.get(key) === task) publications.delete(key); }
  }
  async function publishOnce(spec: OutputSpec, bytes: Buffer, id: string, stillAuthorized: () => boolean) {
    const key = outputKey(spec);
    const existing = db.prepare('SELECT id FROM assets WHERE material_id=? AND generated_edit_seq=? AND output_spec=?')
      .get(spec.materialId, spec.editSeq, key) as { id: string } | undefined;
    if (existing) return images.inspect(existing.id);
    const asset = await images.publishOriginal(id, bytes);
    const assetId = db.transaction(() => {
      current(spec);
      if (!stillAuthorized()) return fail('OUTPUT_TICKET_INVALID');
      const old = db.prepare('SELECT id FROM assets WHERE material_id=? AND generated_edit_seq=? AND output_spec=?')
        .get(spec.materialId, spec.editSeq, key) as { id: string } | undefined;
      if (old) return old.id;
      db.prepare(`INSERT INTO assets(id,relative_path,width,height,mime,kind,material_id,generated_edit_seq,output_spec)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(id, asset.ref, asset.width, asset.height, asset.mime,
          spec.range === 'full' ? 'rendered' : 'crop', spec.materialId, spec.editSeq, key);
      return id;
    })();
    return images.inspect(assetId);
  }
  return {
    releaseOwner(owner: string) { for (const [id, ticket] of tickets) if (ticket.owner === owner) tickets.delete(id); },
    async complete(owner: string, input: { ticketId: string; bytes: Uint8Array }): Promise<AssetView> {
      const ticket = tickets.get(input.ticketId);
      if (!ticket || ticket.owner !== owner || ticket.expires < Date.now()) return fail('OUTPUT_TICKET_INVALID');
      current(ticket.view.spec);
      if (ticket.pending) return ticket.pending;
      const pending = (async () => {
        if (input.bytes.byteLength > 20 * 1024 * 1024) return fail('IMAGE_TOO_LARGE');
        const bytes = Buffer.from(input.bytes);
        const metadata = await sharp(bytes, { limitInputPixels: 32_000_000 }).metadata();
        if (metadata.format !== 'png' || (metadata.pages ?? 1) > 1) return fail('OUTPUT_FORMAT_INVALID');
        if (metadata.width !== ticket.view.targetWidth || metadata.height !== ticket.view.targetHeight) return fail('OUTPUT_DIMENSIONS_INVALID');
        const asset = await publish(ticket.view.spec, bytes, ticket.assetId, () => tickets.get(input.ticketId) === ticket);
        tickets.delete(input.ticketId);
        return asset;
      })();
      ticket.pending = pending;
      try { return await pending; } finally { ticket.pending = undefined; }
    },
    async prepare(owner: string, input: { spec: OutputSpec }): Promise<OutputPreparation> {
      for (const [id, ticket] of tickets) if (!ticket.pending && ticket.expires < Date.now()) tickets.delete(id);
      const spec = outputSpecSchema.parse(input.spec); const row = current(spec);
      const source = await images.inspect(row.original_asset_id);
      if (source.availability !== 'ready') return fail('IMAGE_NOT_READY');
      const annotations = annotationSchema.parse(JSON.parse(row.annotations_json));
      const crop = spec.range === 'full' ? { x: 0, y: 0, width: source.width, height: source.height } :
        annotations.crops.find(crop => typeof spec.range !== 'string' && crop.cropId === spec.range.cropId)?.rect;
      if (!crop) return fail('CROP_NOT_FOUND');
      const rect = pixelCrop(crop, source); const target = spec.confirmedSize ?? rect;
      if (spec.range !== 'full' && spec.includeAnnotations && annotations.items.some(item =>
        (item.kind === 'question' || item.kind === 'comment') && item.rect && (item.rect.x < rect.x || item.rect.y < rect.y ||
          item.rect.x + item.rect.width > rect.x + rect.width || item.rect.y + item.rect.height > rect.y + rect.height))) return fail('CROP_REGIONS_OUTSIDE');
      if (target.width * target.height > 32_000_000) return fail('IMAGE_TOO_LARGE');
      const old = db.prepare('SELECT id FROM assets WHERE material_id=? AND generated_edit_seq=? AND output_spec=?')
        .get(spec.materialId, spec.editSeq, outputKey(spec)) as { id: string } | undefined;
      if (old) {
        const asset = await images.inspect(old.id);
        if (asset.availability !== 'ready') return fail('IMAGE_NOT_READY');
        return { kind: 'ready', asset };
      }
      const hasOverlay = spec.includeAnnotations && annotations.items.some(item => item.kind === 'pen' || item.kind === 'rect' ||
        item.kind === 'highlight' || ('rect' in item && item.rect));
      if (hasOverlay) {
        const view: OutputTicket = { ticketId: randomUUID(), sourceAsset: source, annotations, rect,
          targetWidth: target.width, targetHeight: target.height, spec };
        tickets.set(view.ticketId, { owner, view, expires: Date.now() + 300_000, assetId: randomUUID() });
        return { kind: 'render', ticket: structuredClone(view) };
      }
      if (spec.range === 'full' && !spec.confirmedSize) return { kind: 'ready', asset: source };
      const inputImage = await images.read(source.assetId);
      const bytes = await sharp(inputImage.bytes).extract({ left: rect.x, top: rect.y, width: rect.width, height: rect.height })
        .resize(target.width, target.height).png().toBuffer();
      return { kind: 'ready', asset: await publish(spec, bytes) };
    },
  };
}
