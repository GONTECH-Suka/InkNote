import { unified } from 'unified';
import remarkParse from 'remark-parse';
import { visit } from 'unist-util-visit';
import type { Definition, Image, ImageReference, Root, RootContent } from 'mdast';

const parser = unified().use(remarkParse);
export function localAssetPath(url: string): { assetId: string; extension: 'png' | 'jpg' } | null {
  const match = /^\.\.\/assets\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.(png|jpg)$/i.exec(url);
  return match ? { assetId: match[1].toLowerCase(), extension: match[2].toLowerCase() as 'png' | 'jpg' } : null;
}
export function markdownImages(body: string): { assetId: string; extension: 'png' | 'jpg' }[] {
  const tree = parser.parse(body) as Root;
  const definitions = new Map<string, string>();
  visit(tree, 'definition', (node: Definition) => { definitions.set(node.identifier.toLowerCase(), node.url); });
  const urls: string[] = [];
  visit(tree, 'image', (node: Image) => { urls.push(node.url); });
  visit(tree, 'imageReference', (node: ImageReference) => {
    const url = definitions.get(node.identifier.toLowerCase()); if (url) urls.push(url);
  });
  return urls.flatMap(url => { const asset = localAssetPath(url); return asset ? [asset] : []; });
}
export function markdownTitle(body: string): string {
  const tree = parser.parse(body) as Root;
  const heading = tree.children.find(node => node.type === 'heading' && node.depth === 1);
  const text = (node: RootContent): string => 'children' in node ? node.children.map(child => text(child as RootContent)).join('') : 'value' in node ? node.value : 'alt' in node ? (node.alt ?? '') : '';
  return heading ? text(heading).trim() || '未命名笔记' : '未命名笔记';
}
