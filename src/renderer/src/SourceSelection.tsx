import { t } from '../../shared/i18n';
import type { ContentBlock } from '../../shared/composition';
import { useMemo } from 'react';
import { flattenBlocks } from '../../shared/composition';
import { MarkdownContent } from './MarkdownContent';
import { Icon } from './Icon';
import type { AssetLinkResolver } from '../../shared/markdown';

export function SourceSelection({ markdown, blocks, selected, disabled, onChange, onAll, onClear, resolve }: {
  markdown: string; blocks: ContentBlock[]; selected: string[]; disabled: boolean;
  onChange(ids: string[]): void; onAll(): void; onClear(): void; resolve?: AssetLinkResolver;
}) {
  const selectedIds = useMemo(() => new Set(selected), [selected]);
  const definitions = useMemo(() => flattenBlocks(blocks).filter(block => block.kind === 'definition').map(block => markdown.slice(block.from, block.to)).join('\n\n'), [markdown, blocks]);
  const preview = (from: number, to: number) => <MarkdownContent resolve={resolve} markdown={markdown.slice(from, to) + (definitions ? `\n\n${definitions}` : '')} />;
  function tree(items: ContentBlock[], inherited = false) { return items.map(block => {
    const checked = selectedIds.has(block.id), included = inherited || checked;
    return <section className={`candidate-preview-block candidate-kind-${block.kind}${checked ? ' is-selected' : ''}`} key={`${block.kind}:${block.id}`}>
      <label className="candidate-block-tools"><input type="checkbox" aria-label={t('选择发送内容：{{1}}', { 1: ['table', 'list', 'code'].includes(block.kind) ? t(block.label) : block.label })} checked={included} disabled={disabled || inherited} onChange={event => {
        const descendants = new Set(flattenBlocks(block.children).map(child => child.id));
        onChange(event.target.checked ? [...selected.filter(id => !descendants.has(id) && id !== block.id), block.id] : selected.filter(id => id !== block.id));
      }} /></label>
      {block.children.length ? <>{block.kind === 'heading' ? preview(block.from, block.children[0].from) : <span className="candidate-group-label">{t('整组列表')}</span>}
        <div className="candidate-section-children">{tree(block.children, included)}</div></> : block.kind === 'definition' ? <pre>{markdown.slice(block.from, block.to)}</pre> : preview(block.from, block.to)}
    </section>;
  }); }
  return <div className="source-selection" aria-label={t('选择发送原文')}><header className="source-selection-toolbar"><div className="source-selection-title"><Icon name="notes" /><span>{t('选择发送内容')}</span></div><div className="source-selection-actions"><button disabled={disabled} onClick={onAll}><Icon name="check" />{t('全选')}</button><button disabled={disabled} onClick={onClear}>{t('清空')}</button></div></header>
    <article className="source-selection-content"><div className="candidate-outline">{tree(blocks)}</div></article>
  </div>;
}
