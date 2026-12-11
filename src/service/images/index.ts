import type Database from 'better-sqlite3';
import sharp from 'sharp';
import type { AssetView } from '../../shared/contracts';
import { hash, isAbsentOnDisk, type LibraryFiles } from '../storage/files';
import { pixelCrop, type RectPx } from '../../shared/image-geometry';
import { randomUUID } from 'node:crypto';
import { readFileSync, lstatSync } from 'node:fs';
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { basename, extname, join, relative } from 'node:path';
import { localAssetPath, relativeAssetUrl, workspaceAssetPath, type AssetLink } from '../../shared/markdown';
import { assetDirectory, assetExtension, imageMimeForPath, maxImageBytes, maxImagePixels, svgMime } from '../../shared/images';
import { readSvgSource, validateStaticSvg } from './svg';
import { BusinessError } from '../errors';

interface AssetRecord { id: string; relative_path: string; width: number; height: number; mime: string; kind: AssetView['kind']; original_asset_id?: string }
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function numberedImageName(fileName: string, number: number) {
  const extension = extname(fileName);
  const suffix = ` (${number})${extension}`;
  let name = '';
  let remaining = 255 - Buffer.byteLength(suffix);
  for (const character of basename(fileName, extension)) {
    remaining -= Buffer.byteLength(character);
    if (remaining < 0) break;
    name += character;
  }
  return name + suffix;
}

async function imageInput(bytes: Buffer, expectedMime?: string) {
  if (bytes.length > maxImageBytes) throw new BusinessError('IMAGE_TOO_LARGE');
  const format = bytes.subarray(0, pngSignature.length).equals(pngSignature) ? 'png'
    : bytes[0] === 0xff && bytes[1] === 0xd8 ? 'jpeg' : 'svg';
  const mime = format === 'svg' ? svgMime : `image/${format}`;
  if (expectedMime && mime !== expectedMime) throw new BusinessError('IMAGE_FORMAT_UNSUPPORTED');
  const imageBytes = format === 'svg' ? await validateStaticSvg(bytes) : bytes;
  return { input: sharp(imageBytes, { limitInputPixels: maxImagePixels }), format, mime };
}

async function validateImage(bytes: Buffer, expectedMime?: string) {
  const { input, format, mime } = await imageInput(bytes, expectedMime);
  try {
    const metadata = await input.metadata();
    if (metadata.format !== format || (metadata.pages ?? 1) > 1) throw new BusinessError('IMAGE_FORMAT_UNSUPPORTED');
    await input.stats();
    return { width: metadata.width, height: metadata.height, mime };
  } catch (cause) {
    if (cause instanceof BusinessError) throw cause;
    throw new BusinessError('IMAGE_UNREADABLE');
  }
}

sharp.concurrency(1);
export function createImages(db: Database.Database, files: LibraryFiles) {
  const find = (id: string) => db.prepare('SELECT assets.*, materials.original_asset_id FROM assets LEFT JOIN materials ON assets.material_id=materials.id WHERE assets.id=?').get(id) as AssetRecord | undefined;
  const byPath = db.prepare('SELECT * FROM assets WHERE relative_path=? COLLATE NOCASE');
  let revisions = new Map<string, string>();
  const writing = new Set<string>();
  function resolveLink(noteRef: string, url: string): AssetLink | null {
    const ref = workspaceAssetPath(noteRef, url);
    // Flat managed links are also used by older notes and by the attachment picker.
    const legacy = ref ? /^assets\/[^/]+$/i.test(ref) : /^\.\.\/assets\/[^/]+$/i.test(url);
    const managed = legacy ? localAssetPath(url) : null;
    const row = (ref ? byPath.get(ref) as AssetRecord | undefined : undefined) ?? (managed ? find(managed.assetId) : undefined);
    return row ? { assetId: row.id, extension: assetExtension(row.mime), revision: revisions.get(row.relative_path),
      canonicalUrl: relativeAssetUrl(noteRef, row.relative_path) } : null;
  }
  function registerExternal(ref: string, image: { width: number; height: number; mime: string }, modified: number,
    id: string = randomUUID(), name = basename(ref, extname(ref))) {
    db.prepare('INSERT INTO assets(id,relative_path,width,height,mime) VALUES (?,?,?,?,?)')
      .run(id, ref, image.width, image.height, image.mime);
    db.prepare(`INSERT INTO materials(id,original_asset_id,in_basket,basket_order,created_at,name)
      VALUES (?,?,0,(SELECT COALESCE(MAX(basket_order),0)+1 FROM materials),?,?)`)
      .run(id, id, Math.max(0, Math.trunc(modified)), name);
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
      else if (entry.isFile() && imageMimeForPath(entry.name)) yield child;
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
        if (existing && existing.mime !== svgMime && localAssetPath(`../${ref}`)?.assetId === existing.id) {
          // InkNote owns image metadata for its rendered assets.
          next.set(ref, revision);
          continue;
        }
        if (writing.has(ref)) continue;
        next.set(ref, revision);
        if (revisions.get(ref) === revision || info.size > maxImageBytes) continue;
        const bytes = await files.read(ref, 'assets');
        if (!bytes) continue;
        const image = await validateImage(bytes, imageMimeForPath(ref));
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
    let { width, height } = row;
    try {
      const bytes = await files.read(row.relative_path, 'assets');
      if (!bytes) availability = 'missing';
      else {
        const image = await validateImage(bytes, row.mime);
        if (row.mime === svgMime) ({ width, height } = image);
      }
    } catch { availability = 'unreadable'; }
    return { assetId, width, height, mime: row.mime, kind: row.kind, availability,
      ...(row.original_asset_id && row.original_asset_id !== assetId ? { originalAssetId: row.original_asset_id } : {}) };
  }
  async function svgFile(assetId: string) {
    const row = find(assetId);
    if (row?.mime !== svgMime) throw new BusinessError('IMAGE_FORMAT_UNSUPPORTED');
    const path = await files.path(row.relative_path, 'assets');
    const info = await lstat(path).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    });
    if (!info?.isFile()) throw new BusinessError('IMAGE_MISSING');
    if (info.size > maxImageBytes) throw new BusinessError('IMAGE_TOO_LARGE');
    const bytes = await files.read(row.relative_path, 'assets');
    if (!bytes) throw new BusinessError('IMAGE_MISSING');
    if (bytes.length > maxImageBytes) throw new BusinessError('IMAGE_TOO_LARGE');
    return { ref: row.relative_path, path, bytes };
  }
  return {
    inspect,
    discover,
    resolveLink,
    validateImage,
    registerExternal,
    assetRef: (assetId: string) => find(assetId)?.relative_path,
    async getSvgSource(assetId: string) {
      const { bytes } = await svgFile(assetId);
      const source = readSvgSource(bytes);
      return { source, revision: hash(bytes) };
    },
    async previewSvg(source: string) {
      const { input } = await imageInput(Buffer.from(source), svgMime);
      try {
        const bytes = await input.resize({ width: 1200, height: 900, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
        return new Uint8Array(bytes);
      } catch { throw new BusinessError('IMAGE_UNREADABLE'); }
    },
    async saveSvg(materialId: string, assetId: string, source: string, expectedRevision: string, assertCurrent: () => void) {
      const next = Buffer.from(source), revision = hash(next);
      const { ref, path, bytes } = await svgFile(assetId);
      const currentRevision = hash(bytes);
      const alreadyWritten = currentRevision === revision;
      if (!alreadyWritten && currentRevision !== expectedRevision) throw new BusinessError('SVG_SOURCE_CHANGED');
      const image = await validateImage(next, svgMime);
      const unchanged = () => {
        const info = lstatSync(path, { throwIfNoEntry: false });
        return info?.isFile() && info.size === bytes.length && readFileSync(path).equals(bytes);
      };
      writing.add(ref);
      try {
        try {
          if (!alreadyWritten) await files.write(ref, next, 'assets', assertCurrent, () => {
            assertCurrent();
            if (!unchanged()) throw new BusinessError('SVG_SOURCE_CHANGED');
          });
        } catch (error) {
          if (error instanceof BusinessError || !(await files.read(ref, 'assets'))?.equals(next)) throw error;
        }
        if (!(await files.read(ref, 'assets'))?.equals(next)) throw new BusinessError('SVG_SOURCE_CHANGED');
        assertCurrent();
        db.transaction(() => {
          const stored = find(assetId);
          if (!alreadyWritten || stored?.width !== image.width || stored.height !== image.height) {
            db.prepare('UPDATE assets SET width=?, height=? WHERE id=?').run(image.width, image.height, assetId);
            db.prepare('UPDATE materials SET edit_seq=edit_seq+1 WHERE id=?').run(materialId);
          }
        })();
        revisions.set(ref, revision);
        return { revision };
      } finally { writing.delete(ref); }
    },
    async publishMovedImage<T>(fileName: string, bytes: Buffer, modified: number, assertCurrent: () => void, prepareDestination: (ref: string) => T) {
      const image = await validateImage(bytes, imageMimeForPath(fileName));
      const directory = assetDirectory(image.mime);
      assertCurrent();
      await files.ensureDirectory(directory, 'assets');
      const path = await files.path(directory, 'assets');
      if (relative(path, await realpath(path))) throw new BusinessError('PATH_NOT_ALLOWED');
      const entries = new Map((await readdir(path, { withFileTypes: true })).map(entry => [entry.name.toLowerCase(), entry]));
      const rows = db.prepare(`SELECT a.relative_path,m.deleted_at FROM assets a
        LEFT JOIN materials m ON m.id=a.material_id WHERE a.relative_path LIKE ?`).all(`${directory}/%`) as
        { relative_path: string; deleted_at: number | null }[];
      const registered = new Map(rows.map(row => [row.relative_path.toLowerCase(), row]));
      const register = db.transaction((ref: string) => registerExternal(ref, image, modified, undefined, basename(fileName, extname(fileName))));
      let staged: string | undefined;
      try {
        for (let copy = 1; ; copy++) {
          const name = copy === 1 ? fileName : numberedImageName(fileName, copy);
          const entry = entries.get(name.toLowerCase());
          const ref = `${directory}/${entry?.name ?? name}`;
          const row = registered.get(ref.toLowerCase());
          if (entry || row) {
            if (!entry?.isFile() || row?.deleted_at != null) continue;
            if (row && relative(row.relative_path, ref)) continue;
            const existing = await lstat(await files.path(ref, 'assets')).catch(error => {
              if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            });
            if (!existing?.isFile() || existing.size !== bytes.length || !(await files.read(ref, 'assets'))?.equals(bytes)) continue;
            const prepared = prepareDestination(ref);
            assertCurrent();
            if (!row && !byPath.get(ref)) register(ref);
            return { ref, prepared };
          }
          const prepared = prepareDestination(ref);
          if (!staged) {
            staged = `${directory}/.${randomUUID()}.tmp`;
            await files.write(staged, bytes, 'assets', assertCurrent);
          }
          writing.add(ref);
          try {
            // An external file can claim this name after the directory scan.
            await files.publishNew(staged, ref, 'assets', assertCurrent);
            assertCurrent();
            register(ref);
            return { ref, prepared };
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          } finally { writing.delete(ref); }
        }
      } finally { if (staged) await files.removeAsset(staged).catch(() => {}); }
    },
    async cropCaptured(bytes: Buffer, selection: RectPx): Promise<Buffer> {
      const { input, format } = await imageInput(bytes);
      if (format === 'svg') throw new BusinessError('IMAGE_FORMAT_UNSUPPORTED');
      const metadata = await input.metadata();
      const crop = pixelCrop(selection, { width: metadata.width!, height: metadata.height! });
      return input.extract({ left: crop.x, top: crop.y, width: crop.width, height: crop.height }).png().toBuffer();
    },
    async read(assetId: string) {
      const row = find(assetId);
      if (!row) throw new BusinessError('ASSET_NOT_FOUND');
      try {
        const bytes = await files.read(row.relative_path, 'assets');
        if (!bytes) throw new BusinessError('IMAGE_MISSING');
        // Keep SVG files in the workspace. Render PNG for display, annotation and model input.
        if (row.mime === svgMime) {
          const { input } = await imageInput(bytes, svgMime);
          return { bytes: new Uint8Array(await input.png().toBuffer()), mime: 'image/png' };
        }
        await validateImage(bytes, row.mime);
        return { bytes: new Uint8Array(bytes), mime: row.mime };
      } catch (cause) {
        if (cause instanceof BusinessError && cause.message === 'IMAGE_MISSING') throw cause;
        throw new BusinessError('IMAGE_UNREADABLE');
      }
    },
    async publishOriginal(assetId: string, bytes: Buffer, { expectedMime, screenshot = false, beforeWrite }: {
      expectedMime?: string; screenshot?: boolean; beforeWrite?(): void;
    } = {}) {
      const image = await validateImage(bytes, expectedMime);
      const directory = assetDirectory(image.mime, screenshot);
      const ref = `${directory}/${assetId}.${assetExtension(image.mime)}`;
      writing.add(ref);
      try {
        beforeWrite?.();
        await files.ensureDirectory(directory, 'assets');
        const path = await files.path(directory, 'assets');
        if (relative(path, await realpath(path))) throw new BusinessError('PATH_NOT_ALLOWED');
        const old = await files.read(ref, 'assets');
        if (old && hash(old) !== hash(bytes)) throw new Error('ASSET_ID_CONFLICT');
        if (!old) await files.write(ref, bytes, 'assets', beforeWrite);
        return { id: assetId, ref, ...image };
      } finally { writing.delete(ref); }
    },
  };
}
