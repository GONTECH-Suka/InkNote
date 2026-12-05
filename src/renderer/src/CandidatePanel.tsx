import { t } from '../../shared/i18n';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { GenerationCandidate } from '../../shared/generation';
import { candidateDocument, flattenBlocks, replaceTitle, type ContentBlock } from '../../shared/composition';
import { MarkdownContent } from './MarkdownContent';
import { markdownTitle } from '../../shared/markdown';
import { ActionMenu } from './ActionMenu';
import { IconButton } from './Icon';

export interface CandidateInsertion { markdown: string; blockIds: string[]; jobId: string }
export interface MaterialCandidateActions { writeNew(markdown: string): void; addToNote(markdown: string): void }
// A one-item list and its item can have the same range; UI choices still need distinct identities.
const selectionKey = (block: ContentBlock) => `${block.kind}:${block.id}`;
export function CandidatePanel({ candidate, selectionResetVersion, jobId, disabled, currentMarkdown, onInsert, onAppend, onReplace, onTitle, onBeforeSelectionChange, actionsTarget, placing, onCancelPlacement, materialActions }: {
  selectionResetVersion?: number;
  candidate: GenerationCandidate; jobId: string; disabled: boolean; currentMarkdown: string;
  onInsert(input: CandidateInsertion): void; onAppend(input: CandidateInsertion): void; onTitle(title: string, jobId: string): void;
  onReplace(input: CandidateInsertion): void;
  onBeforeSelectionChange(action: () => void): void;
  actionsTarget: HTMLElement | null;
  placing: boolean; onCancelPlacement(): void;
  materialActions?: MaterialCandidateActions;
}) {
  const [selected, setSelected] = useState<string[]>([]), [title, setTitle] = useState(candidate.suggestedTitle ?? '');
  const [repeat, setRepeat] = useState<(() => void) | null>(null);
  useEffect(() => { setSelected([]); setTitle(candidate.suggestedTitle ?? ''); setRepeat(null); }, [candidate.candidateId]);
  useEffect(() => { if (selectionResetVersion !== undefined) { setSelected([]); setRepeat(null); } }, [selectionResetVersion]);
  const document = useMemo(() => candidateDocument(candidate.bodyMarkdown), [candidate.bodyMarkdown]);
  const { blocks, all } = document;
  const selectedIds = [...new Set(all.filter(block => selected.includes(selectionKey(block))).map(block => block.id))];
  const previews = useMemo(() => new Map(all.map(block => [block.id, document.select([block.id])])), [document]);
  const hasDefinitions = /^\s{0,3}\[[^\]]+\]:/m.test(candidate.bodyMarkdown);
  const canReplace = candidate.scope === 'full' || candidate.scope === 'empty';
  const applied = (candidate.appliedBlockIds ?? []).filter(id => { const block = all.find(block => block.id === id); return block && (currentMarkdown.includes(candidate.bodyMarkdown.slice(block.from, block.to).trim()) || (hasDefinitions && currentMarkdown.includes(previews.get(id)!))); });
  function insertion(ids: string[], action: (input: CandidateInsertion) => void) {
    const included = all.filter(block => ids.some(id => { const parent = all.find(b => b.id === id); return parent && parent.from <= block.from && parent.to >= block.to; })).map(block => block.id);
    const perform = () => action({ markdown: document.select(ids), blockIds: included, jobId });
    if (included.some(id => applied.includes(id))) setRepeat(() => perform); else perform();
  }
  function tree(items: ContentBlock[], ancestorSelected = false) { return items.map(block => {
    const key = selectionKey(block), chosen = selected.includes(key), included = ancestorSelected || chosen;
    const label = ['table', 'list', 'code'].includes(block.kind) ? t(block.label) : block.label;
    return <section className={`candidate-preview-block candidate-kind-${block.kind}${chosen ? ' is-selected' : ''}`} key={key}>
    <label className="candidate-block-tools"><input type="checkbox" title={ancestorSelected ? t('已随上级内容选中，取消上级选择后可单独选择') : t('选择{{1}}：{{2}}', { 1: block.kind === 'heading' ? t('整章') : t('内容'), 2: label })} aria-label={t('选择内容：{{1}}', { 1: label })} disabled={disabled || ancestorSelected} checked={included} onChange={event => {
      if (disabled || ancestorSelected) return;
      const checked = event.target.checked;
      onBeforeSelectionChange(() => {
        const descendants = new Set(flattenBlocks(block.children).map(selectionKey));
        setRepeat(null); setSelected(old => checked ? [...old.filter(id => id !== key && !descendants.has(id)), key] : old.filter(id => id !== key));
      });
    }} /></label>
    {applied.includes(block.id) && <small className="adopted-mark">{t('已插入')}</small>}
    {block.children.length ? <>
      {block.kind === 'heading' ? <MarkdownContent markdown={candidate.bodyMarkdown.slice(block.from, block.children[0].from).trim()} /> : <span className="candidate-group-label">{t('整组列表')}</span>}
      <div className="candidate-section-children">{tree(block.children, included)}</div>
    </> : <MarkdownContent markdown={previews.get(block.id)!} />}
  </section>; }); }
  const replace = () => onReplace({ markdown: title.trim() ? replaceTitle(candidate.bodyMarkdown, title) : candidate.bodyMarkdown, blockIds: ['title', ...all.map(block => block.id)], jobId });
  const chosen = () => selected.length ? document.select(selectedIds) : candidate.bodyMarkdown;
  const materialDisabled = disabled || (!selected.length && candidate.quality === 'invalid');
  const actions = materialActions ? <div className="candidate-footer-content"><div className="candidate-actions material-candidate-actions">
    <span className="candidate-selection-count" role="status">{selected.length ? t('已选 {{1}} 块', { 1: selected.length }) : t('采用全部内容')}</span>
    <button disabled={materialDisabled} onClick={() => materialActions.addToNote(document.select(selected.length ? selectedIds : blocks.map(block => block.id)))}>{t('加入已有笔记')}</button>
    <button className="primary" disabled={materialDisabled} onClick={() => materialActions.writeNew(replaceTitle(chosen(), title.trim() || markdownTitle(candidate.bodyMarkdown)))}>{t('写入新笔记')}</button>
  </div></div> : <div className="candidate-footer-content">
    {repeat && <div className="repeat-warning" role="alert"><p>{t('所选内容已插入过，是否再次插入？')}</p><button disabled={disabled} onClick={() => { const action = repeat; setRepeat(null); action(); }}>{t('仍然插入')}</button><button onClick={() => setRepeat(null)}>{t('取消重复插入')}</button></div>}
    <div className="candidate-actions"><span className="candidate-selection-count">{selected.length ? t('已选 {{1}} 块', { 1: selected.length }) : t('核对后采用')}</span>
      <button className="primary" aria-label={placing ? t('取消插入') : selected.length ? t('选择插入位置') : canReplace ? t('替换整篇笔记') : t('插入全部')} disabled={disabled || (!selected.length && candidate.quality === 'invalid')} onClick={() => placing ? onCancelPlacement() : selected.length ? insertion(selectedIds, onInsert) : canReplace ? replace() : insertion(blocks.map(block => block.id), onInsert)}>{placing ? t('取消插入') : selected.length ? t('插入所选 · {{1}} 块', { 1: selected.length }) : canReplace ? t('替换整篇笔记') : t('插入全部')}</button>
      <ActionMenu label={t('更多采用方式')} disabled={disabled} upwards items={[
        { label: selected.length ? t('追加所选到文末') : t('追加到笔记'), disabled: disabled || !blocks.length, onClick: () => insertion(selected.length ? selectedIds : blocks.map(block => block.id), onAppend) },
        ...(selected.length && canReplace ? [{ label: t('替换整篇笔记'), disabled: disabled || candidate.quality === 'invalid', onClick: replace }] : []),
      ]} /></div>
  </div>;
  return <div className="candidate-composer">
    <article className="candidate-document" aria-label={t('AI 候选完整预览')}>{candidate.suggestedTitle ? <div className="candidate-document-title"><input aria-label={t('建议标题')} title={t('编辑建议标题')} maxLength={300} value={title} disabled={disabled} onChange={event => setTitle(event.target.value)} />{!materialActions && <IconButton icon="check" label={t('采用标题')} title={t('仅采用这个标题')} disabled={disabled || !title.trim()} onClick={() => onTitle(title, jobId)} />}</div> : <h1>{markdownTitle(candidate.bodyMarkdown)}</h1>}<div className="candidate-outline" aria-label={t('候选内容大纲')}>{tree(blocks)}</div></article>
    {actionsTarget ? createPortal(actions, actionsTarget) : actions}
  </div>;
}
