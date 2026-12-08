import { createHash } from 'node:crypto';
import { constants, lstatSync } from 'node:fs';
import { copyFile, link, mkdir, readFile, realpath, rm, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import writeFileAtomic from 'write-file-atomic';

// This is the system boundary used for file faults in integration tests.
export interface FileSystem {
  read(path: string): Promise<Buffer>;
  writeAtomic(path: string, bytes: Buffer): Promise<void>;
  publishExclusive?(source: string, target: string): Promise<void>;
  remove?(path: string): Promise<void>;
}

async function publishExclusive(source: string, target: string) {
  try { await link(source, target); }
  catch (cause) {
    if (!['EXDEV', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM'].includes((cause as NodeJS.ErrnoException).code ?? '')) throw cause;
    await copyFile(source, target, constants.COPYFILE_EXCL);
  }
}
export const disk: FileSystem = {
  read: readFile,
  async writeAtomic(path, bytes) { await writeFileAtomic(path, bytes, { fsync: true }); },
  publishExclusive,
  remove: unlink,
};
export const hash = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
export function isAbsentOnDisk(path: string) {
  try { lstatSync(path); return false; }
  catch (cause) { return (cause as NodeJS.ErrnoException).code === 'ENOENT'; }
}
export const isWorkspaceNoteRef = (ref: string): boolean => /^(?:notes\/)?[^\\:\0]+\.md$/i.test(ref) &&
  (/^notes\//i.test(ref) || !ref.includes('/')) && ref.split('/').every(part => part && part !== '.' && part !== '..');

export class LibraryFiles {
  constructor(readonly root: string, private readonly fs: FileSystem = disk, private readonly runtimeRoot = root) {}

  async path(ref: string, scope?: 'assets' | 'notes'): Promise<string> {
    const baseRoot = !scope && /^(cache|\.staging)(\/|$)/.test(ref) ? this.runtimeRoot : this.root;
    const target = resolve(baseRoot, ref);
    const inside = (path: string, base = baseRoot) => {
      const rel = relative(base, path);
      return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
    };
    const rootNote = scope === 'notes' && isWorkspaceNoteRef(ref) && !ref.includes('/');
    const permitted = scope && !rootNote ? resolve(baseRoot, scope) : baseRoot;
    if (!inside(target) || !inside(target, permitted)) throw new Error('PATH_NOT_ALLOWED');
    let real: string;
    try { real = await realpath(target); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      real = await realpath(dirname(target));
      if (scope && target === permitted && real === baseRoot && isAbsentOnDisk(target)) return target;
    }
    if (!inside(real) || !inside(real, permitted) || rootNote && real !== target && real !== baseRoot) throw new Error('PATH_NOT_ALLOWED');
    return target;
  }

  async read(ref: string, scope?: 'assets' | 'notes'): Promise<Buffer | null> {
    try { return await this.fs.read(await this.path(ref, scope)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async write(ref: string, bytes: Buffer, scope?: 'assets' | 'notes', beforeWrite?: () => void): Promise<void> {
    let target: string;
    try { target = await this.path(ref, scope); }
    catch (cause) {
      if (!scope || (cause as NodeJS.ErrnoException).code !== 'ENOENT' || !isAbsentOnDisk(resolve(this.root, scope))) throw cause;
      // Recreate a removed content directory only for a write into the still-present root.
      const directory = await this.path(scope, scope);
      beforeWrite?.();
      try { await mkdir(directory); }
      catch (mkdirError) { if ((mkdirError as NodeJS.ErrnoException).code !== 'EEXIST') throw mkdirError; }
      target = await this.path(ref, scope);
    }
    beforeWrite?.();
    await this.fs.writeAtomic(target, bytes);
  }

  async publishNew(stagedRef: string, ref: string): Promise<void> {
    await (this.fs.publishExclusive ?? publishExclusive)(await this.path(stagedRef), await this.path(ref));
  }

  async removeNote(ref: string): Promise<void> {
    const path = await this.path(ref, 'notes');
    try { await (this.fs.remove ?? unlink)(path); }
    catch (cause) { if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause; }
  }
  async removeAsset(ref: string): Promise<void> {
    const path = await this.path(ref, 'assets');
    try { await (this.fs.remove ?? unlink)(path); }
    catch (cause) { if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause; }
  }

  async ensureDirectory(ref: string): Promise<void> {
    let current = '';
    for (const part of ref.split('/')) {
      if (!part || part === '.' || part === '..') throw new Error('PATH_NOT_ALLOWED');
      current = current ? `${current}/${part}` : part;
      await mkdir(await this.path(current), { recursive: true });
      await this.path(current);
    }
  }

  async stage(operationId: string, attemptNo: number, bytes: Buffer): Promise<string> {
    const ref = `.staging/save/${operationId}/${attemptNo}/note.md`;
    // IDs are allocated by this service, never supplied as paths by a renderer.
    await this.ensureDirectory(dirname(ref).split(sep).join('/'));
    await this.write(ref, bytes);
    return ref;
  }

  async cleanStage(ref: string): Promise<void> { await rm(await this.path(ref), { force: true }); }
}
