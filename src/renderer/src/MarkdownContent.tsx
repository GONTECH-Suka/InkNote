import { t } from '../../shared/i18n';
import ReactMarkdown from 'react-markdown';
import { createContext, memo, useContext } from 'react';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { visit } from 'unist-util-visit';
import type { Root, Element } from 'hast';
import type { Root as MarkdownRoot } from 'mdast';
import { localAssetPath, type AssetLinkResolver } from '../../shared/markdown';
import { SafeImage } from './SafeImage';
import { useLanguage } from './useLanguage';

const ImageContext = createContext<{ resolve: AssetLinkResolver; offset: number; onRelink?(url: string, offset: number): void }>({ resolve: localAssetPath, offset: 0 });
const localImageLink = (url: string) => /^[^/\\][^:\\\0?#]*\.(png|jpe?g)$/i.test(url);
const MarkdownImage: NonNullable<Components['img']> = ({ alt, src, node }) => {
  const { resolve, offset, onRelink } = useContext(ImageContext);
  const url = typeof src === 'string' ? src : '', position = node?.position?.start.offset;
  return <SafeImage source={url} alt={alt || ''} link={resolve(url)} onRelink={onRelink && localImageLink(url) && position !== undefined ? () => onRelink(url, offset + position) : undefined} />;
};
// Stable component identities keep unchanged images mounted as the Markdown text changes.
const components: Components = {
  img: MarkdownImage,
  a: ({ children }) => <span className="disabled-link">{children}</span>,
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
        ? { type: 'paragraph', children: [text], data: { hProperties: { className: ['disabled-resource'] } } }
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

export const MarkdownContent = memo(function MarkdownContent({ markdown, resolve = localAssetPath, onRelink, offset = 0 }: {
  markdown: string; resolve?: AssetLinkResolver; onRelink?(url: string, offset: number): void; offset?: number;
}) {
  useLanguage();
  const renderers = { ...components };
  return <ImageContext.Provider value={{ resolve, onRelink, offset }}><ReactMarkdown remarkPlugins={[remarkGfm, disabledHtml]} rehypePlugins={[stableImageParagraphs(renderers, resolve)]} skipHtml urlTransform={(url, key) => key === 'src' && (resolve(url) || onRelink && localImageLink(url)) ? url : ''} components={renderers}>
    {markdown}
  </ReactMarkdown></ImageContext.Provider>;
});
