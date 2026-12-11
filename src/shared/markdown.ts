import { unified } from 'unified';
import remarkParse from 'remark-parse';
import { gfmFootnoteFromMarkdown } from 'mdast-util-gfm-footnote';
import { gfmFootnote } from 'micromark-extension-gfm-footnote';
import { visit } from 'unist-util-visit';
import type { Definition, Image, ImageReference, Root, RootContent } from 'mdast';
import { imageMimeForPath, type AssetExtension } from './images';

const parser = unified().use(remarkParse).use(function () {
  // The service indexes Markdown images, including those inside GFM footnotes.
  // Other preview extensions are unnecessary here, especially on large notes.
  const data = this.data();
  (data.micromarkExtensions ??= []).push(gfmFootnote());
  (data.fromMarkdownExtensions ??= []).push(gfmFootnoteFromMarkdown());
});
export interface AssetLink { assetId: string; extension: AssetExtension; revision?: string; canonicalUrl?: string }
export type AssetLinkResolver = (url: string) => AssetLink | null;
export function localAssetPath(url: string): AssetLink | null {
  const match = /^(?:\.\.\/)*assets\/(?:(?:screenshots|images|svg)\/)?([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.(png|jpg|svg)$/i.exec(url);
  return match ? { assetId: match[1].toLowerCase(), extension: match[2].toLowerCase() as AssetExtension } : null;
}
function workspaceImagePath(noteRef: string, url: string, directory: 'assets' | 'notes'): string | null {
  if (!url || /^[/\\]|[?#:\\\0]/.test(url)) return null;
  const segments = noteRef.split('/').slice(0, -1);
  for (const raw of url.split('/')) {
    let part: string;
    try { part = decodeURIComponent(raw); } catch { return null; }
    if (!part || /[/\\:\0]/.test(part)) return null;
    if (part === '.') continue;
    if (part === '..') { if (!segments.length) return null; segments.pop(); }
    else segments.push(part);
  }
  return segments.length > 1 && segments[0].toLowerCase() === directory && imageMimeForPath(segments.at(-1)!) ? segments.join('/') : null;
}
export function workspaceAssetPath(noteRef: string, url: string) {
  return workspaceImagePath(noteRef, url, 'assets');
}
export function workspaceNoteImagePath(noteRef: string, url: string) {
  return workspaceImagePath(noteRef, url, 'notes');
}
export function relativeAssetUrl(noteRef: string, assetRef: string): string {
  const path = assetRef.split('/').map(part => encodeURIComponent(part).replaceAll('(', '%28').replaceAll(')', '%29')).join('/');
  return '../'.repeat(noteRef.split('/').length - 1) + path;
}
function definitionsIn(tree: Root) {
  const definitions = new Map<string, Definition>();
  visit(tree, 'definition', node => { if (!definitions.has(node.identifier.toLowerCase())) definitions.set(node.identifier.toLowerCase(), node); });
  return definitions;
}
function imageLinksIn(tree: Root) {
  const definitions = definitionsIn(tree);
  const links: { node: Image | ImageReference; url: string; title: string | null | undefined }[] = [];
  visit(tree, node => {
    if (node.type === 'image') links.push({ node, url: node.url, title: node.title });
    else if (node.type === 'imageReference') {
      const def = definitions.get(node.identifier.toLowerCase());
      if (def) links.push({ node, url: def.url, title: def.title });
    }
  });
  return links;
}
export function markdownFolderLinks(body: string) {
  const tree = parser.parse(body) as Root;
  const definitions = definitionsIn(tree);
  const links = new Set<string>(), embeds = new Set<string>();
  visit(tree, node => {
    if (node.type === 'link') links.add(node.url);
    if (node.type === 'linkReference') {
      const target = definitions.get(node.identifier.toLowerCase());
      if (target) links.add(target.url);
    }
    if (node.type === 'html') for (const match of node.value.matchAll(/<img\b[^>]*>/gi)) embeds.add(match[0]);
    if (node.type === 'text') for (const match of node.value.matchAll(/!\[\[[^\]\n]+\]\]/g)) embeds.add(match[0]);
  });
  return { images: [...new Set(imageLinksIn(tree).map(link => link.url))], links, embeds };
}
function titleIn(tree: Root): string {
  const heading = tree.children.find(node => node.type === 'heading' && node.depth === 1);
  const text = (node: RootContent): string => 'children' in node ? node.children.map(child => text(child as RootContent)).join('') : 'value' in node ? node.value : 'alt' in node ? (node.alt ?? '') : '';
  return heading ? text(heading).trim() : '';
}
export function noteImageReferences(body: string, noteRef: string, movedPath?: string) {
  const { images, links, embeds } = markdownFolderLinks(body);
  // Other Markdown readers can use fragments and search parameters on a local image.
  const paths = [...images, ...links].map(url => workspaceNoteImagePath(noteRef, url.split(/[?#]/, 1)[0])).filter(path => path !== null);
  for (const embed of embeds) {
    if (embed.startsWith('![[')) {
      const target = embed.slice(3, -2).split(/[|#]/, 1)[0].trim();
      const relativePath = workspaceNoteImagePath(noteRef, target);
      const rootPath = workspaceNoteImagePath('new.md', target);
      if (relativePath) paths.push(relativePath);
      if (rootPath) paths.push(rootPath);
      // Wiki links can identify an image by a partial path anywhere in the vault.
      if (movedPath && target && !target.startsWith('.') && movedPath.toLowerCase().endsWith(`/${target.toLowerCase()}`)) paths.push(movedPath);
      continue;
    }
    for (const [, name, doubleQuoted, singleQuoted, bare] of embed.matchAll(/\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      if (name.toLowerCase() !== 'src') continue;
      const target = (doubleQuoted ?? singleQuoted ?? bare)?.replaceAll('&amp;', '&');
      if (target) {
        const path = workspaceNoteImagePath(noteRef, target.split(/[?#]/, 1)[0]);
        if (path) paths.push(path);
      }
    }
  }
  return paths;
}
export function referencesNoteImage(body: string, noteRef: string, path: string) {
  const key = path.toLowerCase();
  return noteImageReferences(body, noteRef, path).some(ref => ref.toLowerCase() === key);
}
export function markdownImageUrls(body: string) { return imageLinksIn(parser.parse(body) as Root).map(link => link.url); }
export function rewriteMarkdownImages(body: string, transform: (url: string, offset: number) => string) {
  for (const { node, url, title } of imageLinksIn(parser.parse(body) as Root).reverse()) {
    const { start, end } = node.position!;
    const replacement = transform(url, start.offset!);
    if (replacement === url) continue;
    const alt = (node.alt ?? '').replaceAll('&', '&amp;').replace(/[[\]\\`*_!<>]/g, '\\$&').replace(/\r?\n/g, '&#10;');
    const destination = /[\s()<>]/.test(replacement) ? `<${replacement.replace(/>/g, '%3E')}>` : replacement;
    const optionalTitle = title == null ? '' : ` "${title.replaceAll('&', '&amp;').replace(/["\\]/g, '\\$&').replace(/\r?\n/g, '&#10;')}"`;
    body = body.slice(0, start.offset) + `![${alt}](${destination}${optionalTitle})` + body.slice(end.offset);
  }
  return body;
}
export function markdownImages(body: string, resolve: AssetLinkResolver = localAssetPath) {
  return markdownImageUrls(body).flatMap(url => { const asset = resolve(url); return asset ? [asset] : []; });
}
export function markdownTitle(body: string) { return titleIn(parser.parse(body) as Root) || '未命名笔记'; }
export function markdownMetadata(body: string) {
  const tree = parser.parse(body) as Root;
  const imageUrls = imageLinksIn(tree).map(({ url }) => url);
  return { title: titleIn(tree), imageUrls, images: imageUrls.flatMap(url => { const asset = localAssetPath(url); return asset ? [asset] : []; }) };
}
