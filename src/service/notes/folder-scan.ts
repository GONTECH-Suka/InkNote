import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import type { FolderImportIssue, FolderImportProgress } from '../../shared/folder-import';
import { markdownFolderLinks, relativeAssetUrl, rewriteMarkdownImages } from '../../shared/markdown';
import { BusinessError } from '../errors';
import { hash } from '../storage/files';
import { assetDirectory, imageMimeForPath, maxImageBytes } from '../../shared/images';

export const maxNoteLength = 2_000_000;
export const maxNoteBytes = maxNoteLength * 3 + 3;
export { maxImageBytes } from '../../shared/images';
export const missingPath = (cause: unknown) => ['ENOENT', 'ENOTDIR'].includes((cause as NodeJS.ErrnoException).code ?? '');
export const cancelled = () => new BusinessError('CANCELLED');
export const pathKey = (path: string) => path.toLocaleLowerCase('en-US');
export const samePath = (left: string, right: string) => process.platform === 'win32' ? pathKey(left) === pathKey(right) : left === right;
export function containsPath(root: string, path: string) {
  const ref = relative(root, path);
  return ref !== '..' && !ref.startsWith(`..${sep}`) && !isAbsolute(ref);
}
export function portableName(name: string) {
  return name.length > 0 && name.length <= 255 && !Array.from(name).some(char => char.charCodeAt(0) < 32) && !/[<>:"/\\|?*]|[ .]$/u.test(name) &&
    !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?:\.|$)/i.test(name);
}

type Fingerprint = { ref: string; rev: string; modified: number; size: number };
export type ScannedImage = Fingerprint & { width: number; height: number; mime: string };
export interface ScannedNote extends Fingerprint { images: Map<string, { relative?: string }> }
export interface FolderScan { notes: ScannedNote[]; images: ScannedImage[]; issues: FolderImportIssue[]; issueCount: number; fingerprint: string }
const run = promisify(execFile);

export const importedImageScope = (ref: string) => assetDirectory(imageMimeForPath(ref));

async function hiddenDirectories(root: string, signal: AbortSignal) {
  if (process.platform !== 'win32') return new Set<string>();
  // Node's fs stat does not expose the Windows Hidden attribute. Send the chosen
  // path as data and collect only directory names, without following junctions.
  const script = `
$root = $env:INKNOTE_IMPORT_SCAN_ROOT
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$queue = [Collections.Generic.Stack[string]]::new()
$queue.Push($root)
while ($queue.Count -gt 0) {
  $directory = $queue.Pop()
  foreach ($entry in Get-ChildItem -LiteralPath $directory -Directory -Force -ErrorAction SilentlyContinue) {
    if ($entry.Name.StartsWith('.') -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
    if ($entry.Attributes -band [IO.FileAttributes]::Hidden) {
      [Console]::WriteLine($entry.FullName.Substring($root.Length).TrimStart([char]92).Replace([char]92,[char]47))
    } else { $queue.Push($entry.FullName) }
  }
}`;
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const { stdout } = await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, signal, timeout: 120_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, INKNOTE_IMPORT_SCAN_ROOT: root },
    });
    return new Set(stdout.split(/\r?\n/).filter(Boolean).map(pathKey));
  } catch (cause) { if (signal.aborted) throw cancelled(); throw cause; }
}

export function rewriteImportedNote(original: string, images: ScannedNote['images'], ref: string, folder: string) {
  if (!images.size) return original;
  // remark reports its positions after the optional byte-order mark.
  const bom = original.startsWith('\uFEFF') ? '\uFEFF' : '';
  return bom + rewriteMarkdownImages(original.slice(bom.length), url => {
    const target = images.get(url);
    if (!target) return url;
    return target.relative
      ? relativeAssetUrl(ref, `${importedImageScope(target.relative)}/${folder}/${target.relative}`)
      : `inknote-unavailable:${encodeURIComponent(url)}`;
  });
}

export async function readFolderSource(root: string, ref: string, limit: number) {
  const path = join(root, ...ref.split('/'));
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || !samePath(await realpath(path), path)) throw new BusinessError('FOLDER_IMPORT_SOURCE_CHANGED');
  if (before.size > limit) throw new BusinessError('FOLDER_IMPORT_FILE_TOO_LARGE');
  const handle = await open(path, 'r');
  try {
    const current = await handle.stat({ bigint: true });
    if (current.ino !== before.ino || current.dev !== before.dev || current.mtimeNs !== before.mtimeNs || current.size !== before.size ||
        !samePath(await realpath(path), path)) throw new BusinessError('FOLDER_IMPORT_SOURCE_CHANGED');
    const bytes = Buffer.alloc(Number(current.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new BusinessError('FOLDER_IMPORT_SOURCE_CHANGED');
      offset += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (after.mtimeNs !== current.mtimeNs || after.size !== current.size) throw new BusinessError('FOLDER_IMPORT_SOURCE_CHANGED');
    return { bytes, modified: Math.max(0, Math.trunc(Number(current.mtimeMs))) };
  } finally { await handle.close(); }
}

function relativeReference(note: string, url: string) {
  if (!url || /^[/\\]|[?#:\\\0]/.test(url)) return undefined;
  const parts = note.split('/').slice(0, -1);
  for (const segment of url.split('/')) {
    let part: string;
    try { part = decodeURIComponent(segment); } catch { return undefined; }
    if (part === '.') continue;
    if (part === '..') {
      if (!parts.length) return undefined;
      parts.pop();
    } else if (portableName(part) && !part.startsWith('.')) parts.push(part);
    else return undefined;
  }
  return parts.length ? parts.join('/') : undefined;
}

export async function scanFolder(root: string, destination: string, validateImage: (bytes: Buffer) => Promise<{ width: number; height: number; mime: string }>,
  signal: AbortSignal, progress: (progress: FolderImportProgress) => void, cachedImages: ScannedImage[] = []): Promise<FolderScan> {
  if (!samePath(await realpath(root), root)) throw new BusinessError('FOLDER_IMPORT_SOURCE_CHANGED');
  const rootEntries = await readdir(root, { withFileTypes: true });
  const hidden = rootEntries.some(entry => entry.isDirectory() && !entry.name.startsWith('.')) ? await hiddenDirectories(root, signal) : new Set<string>();
  const files = new Map<string, string | null>(), issues: FolderImportIssue[] = [];
  const notes: ScannedNote[] = [], images = new Map<string, ScannedImage | FolderImportIssue['reason']>();
  const usedImages = new Set<string>(), imageCache = new Map(cachedImages.map(image => [image.ref, image]));
  const unresolvedLinks: { note: string; url: string }[] = [];
  const fingerprint = createHash('sha256');
  let issueCount = 0;
  function add(issue: FolderImportIssue) {
    issueCount++;
    if (issues.length < 250) issues.push(issue);
    fingerprint.update(JSON.stringify(issue));
  }
  function check() { if (signal.aborted) throw cancelled(); }
  async function visit(folder: string) {
    check();
    const directory = join(root, folder);
    if (!samePath(await realpath(directory), directory)) return;
    const entries = folder ? await readdir(directory, { withFileTypes: true }) : rootEntries;
    const byName = new Map<string, typeof entries>();
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const key = pathKey(entry.name);
      const group = byName.get(key) ?? [];
      group.push(entry); byName.set(key, group);
    }
    for (const key of [...byName.keys()].sort()) {
      check();
      const group = byName.get(key)!;
      for (const entry of group) {
        const ref = folder ? `${folder}/${entry.name}` : entry.name;
        if (hidden.has(pathKey(ref))) { files.set(pathKey(ref), null); continue; }
        if (group.length > 1 || !portableName(entry.name) || join(root, ref).length > 32760) {
          files.set(pathKey(ref), null); add({ note: ref, reason: 'invalidPath' }); continue;
        }
        if (entry.isDirectory()) {
          try { await visit(ref); } catch (cause) {
            check();
            if (!missingPath(cause) && !['EACCES', 'EPERM'].includes((cause as NodeJS.ErrnoException).code ?? '')) throw cause;
            add({ note: ref, reason: 'noteUnreadable' });
          }
        } else if (entry.isFile() && (/\.md$/i.test(ref) || imageMimeForPath(ref))) files.set(pathKey(ref), ref);
        else if (entry.isSymbolicLink()) files.set(pathKey(ref), null);
      }
    }
  }
  await visit('');
  const notePaths = [...files.values()].filter((ref): ref is string => Boolean(ref && /\.md$/i.test(ref)));
  let done = 0;
  for (const ref of notePaths) {
    check();
    progress({ phase: 'scan', done: done++, total: notePaths.length });
    let note;
    let body: string;
    try {
      note = await readFolderSource(root, ref, maxNoteBytes);
      body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(note.bytes);
      if (body.length > maxNoteLength) throw new BusinessError('FOLDER_IMPORT_FILE_TOO_LARGE');
    } catch (cause) {
      add({ note: ref, reason: cause instanceof BusinessError && cause.message === 'FOLDER_IMPORT_FILE_TOO_LARGE' ? 'noteTooLarge' : 'noteUnreadable' });
      continue;
    }
    const links = markdownFolderLinks(body);
    const imageRefs = new Map<string, { relative?: string }>();
    const referencedImages = new Set<string>();
    for (const url of links.images) {
      check();
      const candidate = relativeReference(ref, url);
      if (!candidate || !imageMimeForPath(candidate)) {
        add({ note: ref, reference: url, reason: candidate ? 'unsupportedImage' : 'outsideImage' });
        if (!/^(?:https?:|\/\/)/i.test(url)) imageRefs.set(url, {});
        continue;
      }
      const resolved = files.get(pathKey(candidate));
      const components = candidate.split('/');
      const blocked = components.some((_, index) => files.get(pathKey(components.slice(0, index + 1).join('/'))) === null);
      if (blocked) { add({ note: ref, reference: url, reason: 'outsideImage' }); imageRefs.set(url, {}); continue; }
      if (!resolved) { add({ note: ref, reference: url, reason: 'missingImage' }); imageRefs.set(url, { relative: candidate }); continue; }
      if (!images.has(resolved)) {
        try {
          const image = await readFolderSource(root, resolved, maxImageBytes);
          const rev = hash(image.bytes), cached = imageCache.get(resolved);
          const metadata = cached?.rev === rev ? cached : await validateImage(image.bytes);
          if (imageMimeForPath(resolved) !== metadata.mime) throw Error('IMAGE_FORMAT_UNSUPPORTED');
          images.set(resolved, { ...metadata, ref: resolved, rev, size: image.bytes.length, modified: image.modified });
        } catch (cause) {
          images.set(resolved, missingPath(cause) ? 'missingImage' : 'unsupportedImage');
        }
      }
      const image = images.get(resolved)!;
      if (typeof image === 'string') add({ note: ref, reference: url, reason: image });
      else referencedImages.add(resolved);
      imageRefs.set(url, typeof image !== 'string' || image === 'missingImage' ? { relative: resolved } : {});
    }
    if (rewriteImportedNote(body, imageRefs, `notes/${destination}/${ref}`, destination).length > maxNoteLength) {
      add({ note: ref, reason: 'noteTooLarge' }); continue;
    }
    for (const image of referencedImages) usedImages.add(image);
    for (const embed of links.embeds) add({ note: ref, reference: embed, reason: 'unsupportedEmbed' });
    for (const url of links.links) {
      if (url.startsWith('#') || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) continue;
      unresolvedLinks.push({ note: ref, url });
    }
    const rev = hash(note.bytes);
    notes.push({ ref, rev, size: note.bytes.length, modified: note.modified, images: imageRefs });
    fingerprint.update(JSON.stringify([ref, rev]));
  }
  const lookup = process.platform === 'win32' ? pathKey : (path: string) => path;
  const importedRefs = new Set(notes.map(note => lookup(note.ref)));
  for (const { note, url } of unresolvedLinks) {
    const resolved = relativeReference(note, url.split(/[?#]/)[0]);
    if (!resolved || !importedRefs.has(lookup(resolved))) add({ note, reference: url, reason: 'missingLink' });
  }
  const readyImages = [...images.values()].filter((image): image is ScannedImage => typeof image !== 'string' && usedImages.has(image.ref));
  for (const image of readyImages) fingerprint.update(JSON.stringify([image.ref, image.rev]));
  return { notes, images: readyImages, issues, issueCount, fingerprint: fingerprint.digest('hex') };
}
