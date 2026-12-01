import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { visit } from 'unist-util-visit';
import type { Root, RootContent, Definition } from 'mdast';
import { localAssetPath } from './markdown';

const parser = unified().use(remarkParse).use(remarkGfm);
export interface ContentBlock { id: string; kind: string; label: string; from: number; to: number; children: ContentBlock[] }
const start = (node: RootContent) => node.position!.start.offset!;
const end = (node: RootContent) => node.position!.end.offset!;
function label(node: RootContent): string {
  const text = (n: unknown): string => { const v = n as { value?: string; alt?: string; children?: unknown[] }; return v.value ?? v.alt ?? v.children?.map(text).join('') ?? ''; };
  return ({ table: '表格', code: '代码块', list: '列表' } as Record<string, string>)[node.type] ?? (text(node).slice(0, 70) || '内容');
}
function blocksIn(nodes: RootContent[]): ContentBlock[] {
  function blocks(nodes: RootContent[]): ContentBlock[] {
    const result: ContentBlock[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]; if (node.type === 'definition' || (node.type === 'heading' && node.depth === 1)) continue;
      let to = end(node), children: ContentBlock[] = [];
      if (node.type === 'heading') {
        let next = i + 1; while (next < nodes.length && !(nodes[next].type === 'heading' && (nodes[next] as { depth: number }).depth <= node.depth)) next++;
        children = blocks(nodes.slice(i + 1, next)); to = next > i + 1 ? end(nodes[next - 1]) : to; i = next - 1;
      } else if (node.type === 'list') children = node.children.map(item => ({ id: `${start(item)}:${end(item)}`, kind: 'listItem', label: label(item as RootContent), from: start(item), to: end(item), children: [] }));
      result.push({ id: `${start(node)}:${to}`, kind: node.type, label: label(node), from: start(node), to, children });
    }
    return result;
  }
  return blocks(nodes);
}
export function candidateBlocks(markdown: string): ContentBlock[] { return blocksIn((parser.parse(markdown) as Root).children); }
export function flattenBlocks(blocks: ContentBlock[]): ContentBlock[] { return blocks.flatMap(block => [block, ...flattenBlocks(block.children)]); }
export function candidateDocument(markdown: string) {
  const tree = parser.parse(markdown) as Root, definitions = new Map<string, Definition>();
  const blocks = blocksIn(tree.children), all = flattenBlocks(blocks);
  visit(tree, 'definition', node => { if (!definitions.has(node.identifier.toLowerCase())) definitions.set(node.identifier.toLowerCase(), node); });
  const references: { from: number; to: number; value: string }[] = [];
  visit(tree, node => {
    if (node.type !== 'linkReference' && node.type !== 'imageReference') return;
    const definition = definitions.get(node.identifier.toLowerCase()); if (!definition) return;
    const label = node.type === 'imageReference' ? (node.alt ?? '').replace(/[[\]\\]/g, '') : node.children.length ? markdown.slice(start(node.children[0] as RootContent), end(node.children.at(-1)! as RootContent)) : '';
    const title = definition.title ? ` "${definition.title.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : '';
    references.push({ from: start(node), to: end(node), value: `${node.type === 'imageReference' ? '!' : ''}[${label}](<${definition.url.replace(/>/g, '%3E')}>${title})` });
  });
  function select(ids: string[]): string {
    const chosen = all.filter(block => ids.includes(block.id));
    // Equal ranges in a single-item list must keep the outer occurrence.
    const roots = chosen.filter((block, index) => !chosen.some((parent, parentIndex) => parentIndex !== index && parent.from <= block.from && parent.to >= block.to &&
      (parent.from < block.from || parent.to > block.to || parentIndex < index)));
    return roots.map(block => {
      let text = markdown.slice(block.from, block.to);
      for (const ref of references.filter(ref => ref.from >= block.from && ref.to <= block.to).sort((a,b) => b.from - a.from)) text = text.slice(0, ref.from - block.from) + ref.value + text.slice(ref.to - block.from);
      return text;
    }).join('\n\n').trim();
  }
  return { blocks, all, select };
}
export function selectedMarkdown(markdown: string, ids: string[]): string { return candidateDocument(markdown).select(ids); }
export function documentBlocks(markdown: string) {
  const tree = parser.parse(markdown) as Root;
  const definitions = tree.children.filter(node => node.type === 'definition').map(node => markdown.slice(start(node), end(node))).join('\n\n');
  return tree.children.filter(node => node.type !== 'definition').map(node => ({ from: start(node), to: end(node), markdown: markdown.slice(start(node), end(node)) + (definitions ? `\n\n${definitions}` : '') }));
}
export function insertMarkdown(markdown: string, offset: number, insert: string): string {
  const before = markdown.slice(0, offset).trimEnd(), after = markdown.slice(offset).trimStart();
  return [before, insert.trim(), after].filter(Boolean).join('\n\n');
}
export function replaceTitle(markdown: string, title: string): string {
  const heading = (parser.parse(markdown) as Root).children.find(node => node.type === 'heading' && node.depth === 1);
  const value = `# ${title.replace(/[\r\n]+/g, ' ').replace(/^#+\s*/, '').trim()}`;
  return heading ? markdown.slice(0, start(heading)) + value + markdown.slice(end(heading)) : `${value}\n\n${markdown}`;
}
export function imageOccurrences(markdown: string) {
  const tree = parser.parse(markdown) as Root, definitions = new Map<string, string>();
  visit(tree, 'definition', (node: Definition) => { definitions.set(node.identifier.toLowerCase(), node.url); });
  const images: { from: number; to: number; markdown: string; assetId: string }[] = [];
  visit(tree, node => {
    if (node.type !== 'image' && node.type !== 'imageReference') return;
    const url = node.type === 'image' ? node.url : definitions.get(node.identifier.toLowerCase()); const asset = url && localAssetPath(url);
    if (asset) images.push({ from: start(node), to: end(node), markdown: `![${(node.alt || '图片').replace(/[[\]\\]/g, '')}](${url})`, assetId: asset.assetId });
  });
  return images;
}
