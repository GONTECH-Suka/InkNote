import { t } from '../../shared/i18n';
import ReactMarkdown from 'react-markdown';
import { createContext, memo, useContext, useId, type ReactNode } from 'react';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { visit } from 'unist-util-visit';
import type { Root, Element } from 'hast';
import type { Root as MarkdownRoot } from 'mdast';
import { localAssetPath, type AssetLinkResolver } from '../../shared/markdown';
import { imageMimeForPath } from '../../shared/images';
import { SafeImage } from './SafeImage';
import { MarkdownCodeBlock } from './MarkdownCodeBlock';
import { useLanguage } from './useLanguage';
import type { NoteImageCheck } from './workspace-images';
import './markdown.css';

export interface MarkdownImageOptions {
  resolve?: AssetLinkResolver;
  checkNoteImage?(url: string): NoteImageCheck | undefined;
  onRelink?(url: string, offset: number): void;
  onMoveNoteImage?(path: string): void;
}
const ImageContext = createContext<MarkdownImageOptions & { resolve: AssetLinkResolver; offset: number }>({ resolve: localAssetPath, offset: 0 });
type RenderBlock = (offset: number, content: ReactNode) => ReactNode;
const BlockContext = createContext<RenderBlock | undefined>(undefined);
const MarkdownBlock: NonNullable<Components['section']> = ({ node, children }) => {
  const render = useContext(BlockContext);
  const offset = node?.properties['data-block-offset'];
  return render && typeof offset === 'number' ? render(offset, children) : children;
};
const localImageLink = (url: string) => /^[^/\\][^:\\\0?#]*$/.test(url) && Boolean(imageMimeForPath(url));
const MarkdownImage: NonNullable<Components['img']> = ({ alt, src, node }) => {
  const { resolve, checkNoteImage, offset, onRelink, onMoveNoteImage } = useContext(ImageContext);
  const url = typeof src === 'string' ? src : '', position = node?.position?.start.offset;
  const status = checkNoteImage?.(url);
  if (status?.kind === 'misplaced') {
    const move = status.movable ? onMoveNoteImage : undefined;
    const message = move ? t('请点击“移动”把素材移动到正确的目录中') : status.movable ? t('这张图还在笔记目录里') : t('这个路径指向另一张图片，请在文件管理器中处理');
    return <span className="disabled-resource misplaced-note-image">
      <span role="status">{message}<span className="misplaced-note-image-path">{status.path}</span></span>
      {move && <span className="note-image-actions">
        <button type="button" className="primary" onClick={() => move(status.path)}>{t('移动')}</button>
      </span>}
    </span>;
  }
  if (status?.kind === 'checking' && localImageLink(url)) return <span className="disabled-resource" role="status">{t('正在检查图片…')}</span>;
  const relink = onRelink && localImageLink(url) && position !== undefined ? () => onRelink(url, offset + position) : undefined;
  return <SafeImage source={url} alt={alt || ''} link={resolve(url)} onRelink={relink} />;
};
function isFootnoteLink(node: Element | undefined) {
  return node?.properties.dataFootnoteRef !== undefined || node?.properties.dataFootnoteBackref !== undefined;
}

const MarkdownLink: NonNullable<Components['a']> = ({ node, href, children, ...props }) => {
  if (!isFootnoteLink(node) || !href?.startsWith('#')) return <span className="disabled-link">{children}</span>;
  return <a {...props} href={href} className="markdown-footnote-link" onClick={event => {
    event.preventDefault();
    const target = event.currentTarget.ownerDocument.getElementById(href.slice(1));
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest' });
  }}>{children}</a>;
};

const MarkdownTable: NonNullable<Components['table']> = ({ node: _node, ...props }) =>
  <div className="markdown-table-scroll" role="region" aria-label={t('Markdown 表格')} tabIndex={0}><table {...props} /></div>;

// Stable component identities keep unchanged images mounted as the Markdown text changes.
const components: Components = {
  img: MarkdownImage,
  a: MarkdownLink,
  pre: MarkdownCodeBlock,
  code: ({ children }) => <code className="markdown-inline-code">{children}</code>,
  table: MarkdownTable,
  input: ({ checked }) => <input type="checkbox" checked={checked} readOnly disabled />,
};
const ImageParagraph: NonNullable<Components['p']> = ({ node: _node, ...props }) => <p {...props} />;

// Keep prohibited HTML inspectable as text without creating executable DOM nodes.
function disabledHtml() {
  return (tree: MarkdownRoot) => {
    visit(tree, 'html', (node, index, parent) => {
      if (index === undefined || !parent) return;
      const text = { type: 'text' as const, value: t('外部资源或 HTML 内容已禁用：{{1}}', { 1: node.value }) };
      parent.children[index] = ['root', 'blockquote', 'listItem', 'footnoteDefinition'].includes(parent.type)
        ? { type: 'paragraph', children: [text], position: node.position, data: { hProperties: { className: ['disabled-resource'] } } }
        : text;
    });
  };
}

function stableImageParagraphs(renderers: Components, resolve: AssetLinkResolver) {
  return () => (tree: Root) => {
    visit(tree, 'element', (node: Element) => {
      if (node.tagName !== 'p') return;
      let assetId: string | undefined;
      visit(node, 'element', image => {
        if (image.tagName === 'img' && typeof image.properties.src === 'string') assetId ??= resolve(image.properties.src)?.assetId;
      });
      if (!assetId) return;
      if (node.children.every(child => child.type === 'element' && child.tagName === 'img' || child.type === 'text' && !child.value.trim())) node.properties['data-image-only'] = true;
      // react-markdown keys siblings by tag and occurrence. A dedicated tag keeps
      // local-image paragraphs stable when unrelated text paragraphs are inserted.
      const tag = `inknote-image-${assetId}`;
      node.tagName = tag;
      Object.assign(renderers, { [tag]: ImageParagraph });
    });
  };
}

function scopeFootnotes(prefix: string) {
  return () => (tree: Root) => {
    visit(tree, 'element', node => {
      const properties = node.properties;
      if (properties.id === 'footnote-label') properties.id = `${prefix}label`;
      if (properties.dataFootnoteRef === true) properties.ariaDescribedBy = [`${prefix}label`];
      if (node.tagName === 'li' && typeof properties.id === 'string' && properties.id.startsWith(`${prefix}fn-`)) {
        properties.tabIndex = -1;
      }
    });
  };
}

function wrapDocumentBlocks(renderers: Components, blocks: ReadonlyMap<number, string>) {
  return () => (tree: Root) => {
    tree.children = tree.children.map(node => {
      const offset = node.position?.start.offset;
      const key = offset !== undefined ? blocks.get(offset) : undefined;
      if (node.type !== 'element' || key === undefined) return node;
      const tagName = `inknote-block-${key.replace(/[^a-z0-9-]/gi, '-')}`;
      Object.assign(renderers, { [tagName]: MarkdownBlock });
      return { type: 'element', tagName, properties: { 'data-block-offset': offset }, children: [node] };
    });
  };
}

export const MarkdownContent = memo(function MarkdownContent({ markdown, resolve = localAssetPath, checkNoteImage, onRelink, onMoveNoteImage, offset = 0, blocks, renderBlock }: MarkdownImageOptions & {
  markdown: string; offset?: number;
  blocks?: ReadonlyMap<number, string>; renderBlock?: RenderBlock;
}) {
  useLanguage();
  const renderers = { ...components };
  const footnotePrefix = `inknote-footnote-${useId()}-`;
  const plugins = [stableImageParagraphs(renderers, resolve), scopeFootnotes(footnotePrefix)];
  if (blocks) plugins.push(wrapDocumentBlocks(renderers, blocks));
  return <BlockContext.Provider value={renderBlock}><ImageContext.Provider value={{ resolve, checkNoteImage, onRelink, onMoveNoteImage, offset }}>
    <ReactMarkdown
      remarkPlugins={[remarkGfm, disabledHtml]}
      remarkRehypeOptions={{ clobberPrefix: footnotePrefix, footnoteLabel: t('脚注'), footnoteBackLabel: t('返回脚注引用') }}
      rehypePlugins={plugins}
      skipHtml
      urlTransform={(url, key, node) => {
        if (key === 'href' && isFootnoteLink(node) && url.startsWith('#')) return url;
        if (key === 'src' && (checkNoteImage?.(url)?.kind === 'misplaced' || resolve(url) || (onRelink || checkNoteImage) && localImageLink(url))) return url;
        return '';
      }}
      components={renderers}
    >{markdown}</ReactMarkdown>
  </ImageContext.Provider></BlockContext.Provider>;
});
