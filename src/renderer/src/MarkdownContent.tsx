import { t } from '../../shared/i18n';
import ReactMarkdown from 'react-markdown';
import { memo } from 'react';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { visit } from 'unist-util-visit';
import type { Root, Element } from 'hast';
import type { Root as MarkdownRoot } from 'mdast';
import { localAssetPath } from '../../shared/markdown';
import { SafeImage } from './SafeImage';
import { useLanguage } from './useLanguage';

// Stable component identities keep unchanged images mounted as the Markdown text changes.
const components: Components = {
  img: ({ alt, src }) => <SafeImage source={typeof src === 'string' ? src : ''} alt={alt || ''} />,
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

function stableImageParagraphs(renderers: Components) {
  return () => (tree: Root) => {
    visit(tree, 'element', (node: Element) => {
      if (node.tagName !== 'p') return;
      let assetId: string | undefined;
      visit(node, 'element', image => {
        if (image.tagName === 'img' && typeof image.properties.src === 'string') assetId ??= localAssetPath(image.properties.src)?.assetId;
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

export const MarkdownContent = memo(function MarkdownContent({ markdown }: { markdown: string }) {
  useLanguage();
  const renderers = { ...components };
  return <ReactMarkdown remarkPlugins={[remarkGfm, disabledHtml]} rehypePlugins={[stableImageParagraphs(renderers)]} skipHtml urlTransform={url => localAssetPath(url) ? url : ''} components={renderers}>
    {markdown}
  </ReactMarkdown>;
});
