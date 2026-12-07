import { unified } from 'unified';
import remarkParse from 'remark-parse';
import { visit } from 'unist-util-visit';
import type { Definition, Image, ImageReference, Root, RootContent } from 'mdast';

const parser = unified().use(remarkParse);
export interface AssetLink { assetId: string; extension: 'png' | 'jpg'; revision?: string }
export type AssetLinkResolver = (url: string) => AssetLink | null;
export function localAssetPath(url: string): AssetLink | null {
  const match = /^\.\.\/assets\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.(png|jpg)$/i.exec(url);
  return match ? { assetId: match[1].toLowerCase(), extension: match[2].toLowerCase() as 'png' | 'jpg' } : null;
}
export function workspaceAssetPath(noteRef: string, url: string): string | null {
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
  return segments.length > 1 && segments[0].toLowerCase() === 'assets' && /\.(png|jpe?g)$/i.test(segments.at(-1)!) ? segments.join('/') : null;
}
export function relativeAssetUrl(noteRef: string, assetRef: string): string {
  return '../'.repeat(noteRef.split('/').length - 1) + assetRef.split('/').map(encodeURIComponent).join('/');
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
