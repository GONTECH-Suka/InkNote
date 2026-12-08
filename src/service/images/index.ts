import type Database from 'better-sqlite3';
import sharp from 'sharp';
import type { AssetView } from '../../shared/contracts';
import { hash, isAbsentOnDisk, type LibraryFiles } from '../storage/files';
import { pixelCrop, type RectPx } from '../../shared/image-geometry';
import { randomUUID } from 'node:crypto';
import { readdir, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { localAssetPath, workspaceAssetPath, type AssetLink } from '../../shared/markdown';

interface AssetRecord { id: string; relative_path: string; width: number; height: number; mime: string; kind: AssetView['kind']; original_asset_id?: string }
sharp.concurrency(1);
export function createImages(db: Database.Database, files: LibraryFiles) {
  const find = (id: string) => db.prepare('SELECT assets.*, materials.original_asset_id FROM assets LEFT JOIN materials ON assets.material_id=materials.id WHERE assets.id=?').get(id) as AssetRecord | undefined;
  const byPath = db.prepare('SELECT * FROM assets WHERE relative_path=? COLLATE NOCASE');
  let revisions = new Map<string, string>();
  const writing = new Set<string>();
  function resolveLink(noteRef: string, url: string): AssetLink | null {
    const ref = workspaceAssetPath(noteRef, url), managed = localAssetPath(url);
    const row = (ref ? byPath.get(ref) as AssetRecord | undefined : undefined) ?? (managed ? find(managed.assetId) : undefined);
    return row ? { assetId: row.id, extension: row.mime === 'image/png' ? 'png' : 'jpg', revision: revisions.get(row.relative_path) } : null;
  }
  async function validateImage(bytes: Buffer) {
    if (bytes.length > 20 * 1024 * 1024) throw new Error('IMAGE_TOO_LARGE');
    const metadata = await sharp(bytes, { limitInputPixels: 32_000_000 }).metadata();
    if (!['png', 'jpeg'].includes(metadata.format ?? '') || (metadata.pages ?? 1) > 1) throw new Error('IMAGE_FORMAT_UNSUPPORTED');
    await sharp(bytes, { limitInputPixels: 32_000_000 }).stats();
    return { width: metadata.width!, height: metadata.height!, mime: `image/${metadata.format}` };
  }
  function registerExternal(ref: string, image: { width: number; height: number; mime: string }, modified: number) {
    const id = randomUUID();
    db.prepare('INSERT INTO assets(id,relative_path,width,height,mime) VALUES (?,?,?,?,?)')
      .run(id, ref, image.width, image.height, image.mime);
    db.prepare(`INSERT INTO materials(id,original_asset_id,in_basket,basket_order,created_at,name)
      VALUES (?,?,0,(SELECT COALESCE(MAX(basket_order),0)+1 FROM materials),?,?)`)
      .run(id, id, Math.max(0, Math.trunc(modified)), basename(ref, extname(ref)));
    db.prepare('UPDATE assets SET material_id=? WHERE id=?').run(id, id);
    return id;
  }
  async function* imagePaths(ref = 'assets'): AsyncGenerator<string> {
    let entries;
    try { entries = await readdir(await files.path(ref, 'assets'), { withFileTypes: true }); }
    catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return; throw cause; }
    for (const entry of entries) {
      const child = `${ref}/${entry.name}`;
      if (entry.isDirectory()) yield* imagePaths(child);
      else if (entry.isFile() && /\.(png|jpe?g)$/i.test(entry.name)) yield child;
    }
  }
  async function isMissing(ref: string) {
    try { await stat(await files.path(ref, 'assets')); return false; }
    catch (cause) { return (cause as NodeJS.ErrnoException).code === 'ENOENT'; }
  }
  const removeMissingAsset = db.transaction((id: string, ref: string) => {
    if (!db.prepare('SELECT 1 FROM assets WHERE id=? AND relative_path=?').get(id, ref)) return false;
    db.prepare('UPDATE assets SET material_id=NULL WHERE material_id IN (SELECT id FROM materials WHERE original_asset_id=?)').run(id);
    db.prepare('DELETE FROM materials WHERE original_asset_id=?').run(id);
    db.prepare('DELETE FROM note_assets WHERE asset_id=?').run(id);
    db.prepare('DELETE FROM material_cleanup WHERE asset_id=?').run(id);
    db.prepare('DELETE FROM assets WHERE id=?').run(id);
    db.prepare("UPDATE library_meta SET value=value+1 WHERE key='basket_revision'").run();
    return true;
  });
  async function discover(isClosed: () => boolean, confirmMissing: (key: string, missing: boolean) => Promise<boolean>) {
    const next = new Map<string, string>();
    const seen = new Set<string>();
    for await (const ref of imagePaths()) {
      if (isClosed()) return false;
      seen.add(ref.toLowerCase());
      try {
        const info = await stat(await files.path(ref, 'assets'));
        if (isClosed()) return false;
        const revision = `${info.mtimeMs}:${info.ctimeMs}:${info.size}`;
        const existing = byPath.get(ref) as AssetRecord | undefined;
        if (existing && localAssetPath(`../${ref}`)?.assetId === existing.id) {
          // InkNote owns image metadata for its rendered assets.
          next.set(ref, revision);
          continue;
        }
        if (writing.has(ref)) continue;
        next.set(ref, revision);
        if (revisions.get(ref) === revision || info.size > 20 * 1024 * 1024) continue;
        const bytes = await files.read(ref, 'assets');
        if (!bytes) continue;
        const image = await validateImage(bytes);
        if (isClosed()) return false;
        if (writing.has(ref)) { next.delete(ref); continue; }
        const current = byPath.get(ref) as AssetRecord | undefined;
        if (current) db.prepare('UPDATE assets SET width=?,height=?,mime=? WHERE id=?').run(image.width, image.height, image.mime, current.id);
        else db.transaction(registerExternal)(ref, image, info.mtimeMs);
      } catch { /* Unsupported or incomplete files are reconsidered when they change. */ }
    }
    let removed = false;
    const registered = db.prepare(`SELECT a.id,a.relative_path FROM assets a WHERE NOT EXISTS (
      SELECT 1 FROM pending_captures p WHERE p.material_id=a.material_id)`).all() as { id: string; relative_path: string }[];
    for (const { id, relative_path: ref } of registered) {
      if (isClosed()) return false;
      const missing = !seen.has(ref.toLowerCase()) && !writing.has(ref) && await isMissing(ref);
      if (isClosed()) return false;
      if (await confirmMissing(`asset:${id}`, missing) && !isClosed() && !writing.has(ref) && isAbsentOnDisk(join(files.root, ref))) {
        removed = removeMissingAsset(id, ref) || removed;
      }
    }
    const changed = removed || next.size !== revisions.size || [...next].some(([ref, revision]) => revisions.get(ref) !== revision);
    revisions = next;
    return changed;
  }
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
    discover,
    resolveLink,
    validateImage,
    registerExternal,
    assetRef: (assetId: string) => find(assetId)?.relative_path,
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
      const image = await validateImage(bytes);
      const ref = `assets/${assetId}.${image.mime === 'image/png' ? 'png' : 'jpg'}`;
      writing.add(ref);
      try {
        const old = await files.read(ref, 'assets');
        if (old && hash(old) !== hash(bytes)) throw new Error('ASSET_ID_CONFLICT');
        if (!old) await files.write(ref, bytes, 'assets');
        return { id: assetId, ref, ...image };
      } finally { writing.delete(ref); }
    },
  };
}
