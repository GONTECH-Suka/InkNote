import { Fragment, useMemo } from 'react';
import { documentBlocks, imageOccurrences } from '../../shared/composition';
import { markdownImages } from '../../shared/markdown';
import { MarkdownContent } from './MarkdownContent';
import { SafeImage } from './SafeImage';
import { Icon, IconButton } from './Icon';
export interface Placement { markdown: string; snapshot: string; jobId?: string; blockIds?: string[]; move?: { from: number; to: number }; moves?: { from: number; to: number }[] }
export function CompositionPreview({ markdown, attachmentIds, placement, offset, disabled, onPick, onPlace, onConfirm, onCancel }: {
  markdown: string; attachmentIds: string[]; placement: Placement | null; offset: number | null; disabled: boolean;
  onPick(offset: number): void; onPlace(input: Placement): void; onConfirm(): void; onCancel(): void;
}) {
  const { blocks, occurrences, used } = useMemo(() => {
    const occurrences = imageOccurrences(markdown), keys = new Map<string, number>();
    const blocks = documentBlocks(markdown).map((block, index) => {
      const images = occurrences.filter(image => image.from >= block.from && image.to <= block.to);
      const key = images.map(image => image.assetId).join(',') || `text:${index}`;
      const count = keys.get(key) ?? 0; keys.set(key, count + 1);
      return { ...block, images, key: `${key}:${count}` };
    });
    return { blocks, occurrences, used: new Set(markdownImages(markdown).map(image => image.assetId)) };
  }, [markdown]);
  const attachments = attachmentIds.filter(id => !used.has(id));
  function gap(position: number, index: number) { return placement && <div className={`insertion-gap${offset === position ? ' chosen' : ''}`}>
    {offset === position ? <section className="placement-preview" aria-label="插入预览"><span>将放在这里</span><MarkdownContent markdown={placement.markdown} /><div className="actions"><button className="primary" disabled={disabled} onClick={onConfirm}>确认插入</button>{!placement.jobId && <button onClick={onCancel}>取消插入</button>}</div></section> :
      <button className="insertion-target" disabled={disabled} aria-label={`插入位置 ${index + 1}`} onClick={() => onPick(position)}>＋ 插入到这里</button>}
  </div>; }
  return <div className="composition-preview">
    {placement && !placement.jobId && <div className="placement-hint" role="status">在段落之间选择位置，预览后确认。<button onClick={onCancel}>取消选择位置</button></div>}
    <article aria-label="笔记编排预览">{blocks.map((block, index) => <Fragment key={block.key}>
      {gap(block.from, index)}<section className="composition-block"><MarkdownContent markdown={block.markdown} />{block.images.map((image, imageIndex) => <IconButton key={image.from} icon="move" className="image-move-handle" style={{ right: 8 + imageIndex * 36 }} label={`移动图片 ${occurrences.indexOf(image) + 1}`} disabled={disabled} onClick={() => onPlace({ markdown: image.markdown, snapshot: markdown, move: { from: image.from, to: image.to } })} />)}</section>
    </Fragment>)}{gap(markdown.length, blocks.length)}</article>
    {(occurrences.length > 0 || attachments.length > 0) && <details className="composition-images" aria-label="图片位置"><summary><Icon name="image" />图片<span>{occurrences.length + attachments.length}</span></summary><div className="composition-image-list">
      {occurrences.map((image, index) => <div key={`${image.assetId}:${image.from}`}><SafeImage source={`../assets/${image.assetId}.png`} alt={`正文图片 ${index + 1}`} /><button disabled={disabled} onClick={() => onPlace({ markdown: image.markdown, snapshot: markdown, move: { from: image.from, to: image.to } })}>从列表移动图片 {index + 1}</button></div>)}
      {attachments.map((id, index) => <div key={id}><SafeImage source={`../assets/${id}.png`} alt={`待放置图片 ${index + 1}`} /><button disabled={disabled} onClick={() => onPlace({ markdown: `![图片](../assets/${id}.png)`, snapshot: markdown })}>插入图片 {index + 1}</button></div>)}
    </div></details>}
  </div>;
}
