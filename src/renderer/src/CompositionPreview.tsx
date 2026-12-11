import { t } from '../../shared/i18n';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { documentBlocks, imageOccurrences } from '../../shared/composition';
import { markdownImages, rewriteMarkdownImages, type AssetLinkResolver } from '../../shared/markdown';
import { MarkdownContent, type MarkdownImageOptions } from './MarkdownContent';
import { SafeImage } from './SafeImage';
import { Icon, IconButton } from './Icon';
export interface Placement { markdown: string; snapshot: string; jobId?: string; blockIds?: string[]; move?: { from: number; to: number }; moves?: { from: number; to: number }[] }
function selectedImage(placement: Placement | null, input: Placement) { return Boolean(placement && !placement.jobId && placement.snapshot === input.snapshot && placement.markdown === input.markdown && placement.move?.from === input.move?.from && placement.move?.to === input.move?.to); }
function placementMarkdown(markdown: string, url?: string) {
  return url ? rewriteMarkdownImages(markdown, () => url) : markdown;
}
export function ImagePlacementMenu({ markdown, attachmentIds, placement, disabled, onPlace, onCancel, resolve }: {
  markdown: string; attachmentIds: string[]; placement: Placement | null; disabled: boolean;
  onPlace(input: Placement): void; onCancel(): void; resolve?: AssetLinkResolver;
}) {
  const picker = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  const { occurrences, attachments } = useMemo(() => {
    const used = new Set(markdownImages(markdown, resolve).map(image => image.assetId));
    return { occurrences: imageOccurrences(markdown, resolve), attachments: [...new Set(attachmentIds)].filter(id => !used.has(id)) };
  }, [markdown, attachmentIds, resolve]);
  useEffect(() => {
    const dismiss = (event: MouseEvent) => { if (picker.current && !picker.current.contains(event.target as Node)) picker.current.open = false; };
    document.addEventListener('mousedown', dismiss);
    return () => document.removeEventListener('mousedown', dismiss);
  }, []);
  function place(input: Placement) { if (selectedImage(placement, input)) onCancel(); else onPlace(input); }
  return (occurrences.length > 0 || attachments.length > 0) && <details ref={picker} className="composition-images" aria-label={t('图片位置')} onToggle={event => setOpen(event.currentTarget.open)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.open = false; }} onKeyDown={event => {
    if (event.key === 'Escape' && picker.current?.open) { event.preventDefault(); event.stopPropagation(); picker.current.open = false; picker.current.querySelector('summary')?.focus(); }
  }}><summary><Icon name="image" />{t('图片')}</summary><div className="composition-image-list">
    {occurrences.map((image, index) => {
      const input = { markdown: placementMarkdown(image.markdown, image.canonicalUrl), snapshot: markdown, move: { from: image.from, to: image.to } }, active = selectedImage(placement, input);
      return <div key={`${image.assetId}:${image.from}`}>{open && <SafeImage source={`../assets/${image.assetId}.png`} alt={t('正文图片 {{1}}', { 1: index + 1 })} />}<button aria-pressed={active} aria-label={t('{{1}}图片 {{2}}', { 1: active ? t('取消移动') : t('从列表移动'), 2: index + 1 })} disabled={disabled} onClick={() => place(input)}>{active ? t('取消移动') : t('移动图片')} {index + 1}</button></div>;
    })}
    {attachments.map((id, index) => {
      const source = `../assets/${id}.png`;
      const input = { markdown: placementMarkdown(t('![图片](../assets/{{1}}.png)', { 1: id }), resolve?.(source)?.canonicalUrl), snapshot: markdown }, active = selectedImage(placement, input);
      return <div key={id}>{open && <SafeImage source={`../assets/${id}.png`} alt={t('待放置图片 {{1}}', { 1: index + 1 })} />}<button aria-pressed={active} disabled={disabled} onClick={() => place(input)}>{active ? t('取消插入') : t('插入')}{t('图片 ')}{index + 1}</button></div>;
    })}
  </div></details>;
}
export function CompositionPreview({ markdown, placement, offset, disabled, onPick, onPlace, onConfirm, onCancel, ...imageOptions }: MarkdownImageOptions & {
  markdown: string; placement: Placement | null; offset: number | null; disabled: boolean;
  onPick(offset: number): void; onPlace(input: Placement): void; onConfirm(): void; onCancel(): void;
}) {
  const { resolve } = imageOptions;
  const { blocks, occurrences } = useMemo(() => {
    const occurrences = imageOccurrences(markdown, resolve), keys = new Map<string, number>();
    const blocks = new Map(documentBlocks(markdown).map((block, index) => {
      const images = occurrences.filter(image => image.from >= block.from && image.to <= block.to);
      const key = images.map(image => image.assetId).join(',') || `text:${index}`;
      const count = keys.get(key) ?? 0; keys.set(key, count + 1);
      return [block.from, { images, key: `${key}:${count}`, index }];
    }));
    return { blocks, occurrences };
  }, [markdown, resolve]);
  function place(input: Placement) { if (selectedImage(placement, input)) onCancel(); else onPlace(input); }
  function gap(position: number, index: number) { return placement && <div className={`insertion-gap${offset === position ? ' chosen' : ''}`}>
    {offset === position ? <section className="placement-preview" aria-label={t('插入预览')}><span>{t('将放在这里')}</span><MarkdownContent markdown={placement.markdown} resolve={resolve} /><div className="actions"><button className="primary" disabled={disabled} onClick={onConfirm}>{t('确认插入')}</button>{!placement.jobId && <button onClick={onCancel}>{t('取消插入')}</button>}</div></section> :
      <button className="insertion-target" disabled={disabled} aria-label={t('插入位置 {{1}}', { 1: index + 1 })} onClick={() => onPick(position)}>{t('＋ 插入到这里')}</button>}
  </div>; }
  function renderBlock(from: number, content: ReactNode) {
    const block = blocks.get(from);
    if (!block) return content;
    return <>
        {gap(from, block.index)}<section className="composition-block">{content}{block.images.map((image, imageIndex) => {
          const input = { markdown: placementMarkdown(image.markdown, image.canonicalUrl), snapshot: markdown, move: { from: image.from, to: image.to } }, active = selectedImage(placement, input);
          return <IconButton key={image.from} icon={active ? 'close' : 'move'} aria-pressed={active} className="image-move-handle" style={{ right: 8 + imageIndex * 36 }} label={t('{{1}}图片 {{2}}', { 1: active ? t('取消移动') : t('移动'), 2: occurrences.indexOf(image) + 1 })} disabled={disabled} onClick={() => place(input)} />;
        })}</section></>;
  }
  const blockKeys = useMemo(() => new Map([...blocks].map(([from, block]) => [from, block.key])), [blocks]);
  return <div className="composition-preview">
      <article aria-label={t('笔记编排预览')}>
        <MarkdownContent markdown={markdown} {...imageOptions} blocks={blockKeys} renderBlock={renderBlock} />
        {gap(markdown.length, blocks.size)}
      </article>
    </div>;
}
