import type Database from 'better-sqlite3';
import sharp from 'sharp';
import type { AssetView } from '../../shared/contracts';
import { hash, type LibraryFiles } from '../storage/files';
import { pixelCrop, type RectPx } from '../../shared/image-geometry';

interface AssetRecord { id: string; relative_path: string; width: number; height: number; mime: string; kind: AssetView['kind']; original_asset_id?: string }
sharp.concurrency(1);
export function createImages(db: Database.Database, files: LibraryFiles) {
  const find = (id: string) => db.prepare('SELECT assets.*, materials.original_asset_id FROM assets LEFT JOIN materials ON assets.material_id=materials.id WHERE assets.id=?').get(id) as AssetRecord | undefined;
  async function inspect(assetId: string): Promise<AssetView> {
    const row = find(assetId);
    if (!row) throw new Error('ASSET_NOT_FOUND');
    let availability: AssetView['availability'] = 'ready';
    try {
      const bytes = await files.read(row.relative_path, 'assets');
      if (!bytes) availability = 'missing';
      else await sharp(bytes, { limitInputPixels: 32_000_000 }).stats();
    } catch { availability = 'unreadable'; }
    return { assetId, width: row.width, height: row.height, mime: row.mime, kind: row.kind, availability,
      ...(row.original_asset_id && row.original_asset_id !== assetId ? { originalAssetId: row.original_asset_id } : {}) };
  }
  return {
    inspect,
    async cropCaptured(bytes: Buffer, selection: RectPx): Promise<Buffer> {
      if (bytes.length > 20 * 1024 * 1024) throw new Error('IMAGE_TOO_LARGE');
      const metadata = await sharp(bytes, { limitInputPixels: 32_000_000 }).metadata();
      if (!['png', 'jpeg'].includes(metadata.format ?? '')) throw new Error('IMAGE_FORMAT_UNSUPPORTED');
      const crop = pixelCrop(selection, { width: metadata.width!, height: metadata.height! });
      return sharp(bytes, { limitInputPixels: 32_000_000 }).extract({ left: crop.x, top: crop.y, width: crop.width, height: crop.height }).png().toBuffer();
    },
    async read(assetId: string) {
      const asset = await inspect(assetId);
      if (asset.availability !== 'ready') throw new Error(`IMAGE_${asset.availability.toUpperCase()}`);
      const bytes = await files.read(find(assetId)!.relative_path, 'assets');
      if (!bytes) throw new Error('IMAGE_MISSING');
      return { bytes: new Uint8Array(bytes), mime: asset.mime };
    },
    async publishOriginal(assetId: string, bytes: Buffer) {
      if (bytes.length > 20 * 1024 * 1024) throw new Error('IMAGE_TOO_LARGE');
      const metadata = await sharp(bytes, { limitInputPixels: 32_000_000 }).metadata();
      if (!['png', 'jpeg'].includes(metadata.format ?? '') || (metadata.pages ?? 1) > 1) throw new Error('IMAGE_FORMAT_UNSUPPORTED');
      await sharp(bytes, { limitInputPixels: 32_000_000 }).stats();
      const ref = `assets/${assetId}.${metadata.format === 'png' ? 'png' : 'jpg'}`;
      const old = await files.read(ref, 'assets');
      if (old && hash(old) !== hash(bytes)) throw new Error('ASSET_ID_CONFLICT');
      if (!old) await files.write(ref, bytes, 'assets');
      return { id: assetId, ref, width: metadata.width!, height: metadata.height!, mime: `image/${metadata.format}` };
    },
  };
}
