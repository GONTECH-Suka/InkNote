import { t } from '../../shared/i18n';
import { useEffect, useRef, useState } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { MergeView, goToNextChunk, goToPreviousChunk } from '@codemirror/merge';
import { Icon } from './Icon';

export function ExternalMergeEditor({ disk, value, disabled, onChange }: { disk: string; value: string; disabled: boolean; onChange(value: string): void }) {
  const host = useRef<HTMLDivElement>(null), view = useRef<MergeView | null>(null);
  const callback = useRef(onChange); callback.current = onChange;
  const editable = useRef(new Compartment());
  const [side, setSide] = useState<'disk' | 'local'>('local'), [differences, setDifferences] = useState<number | null>(null);
  const locked = useRef(disabled); locked.current = disabled;
  useEffect(() => {
    const common = [markdown(), history(), keymap.of([...defaultKeymap, ...historyKeymap]), EditorView.lineWrapping, drawSelection(),
      EditorView.updateListener.of(update => { if (update.docChanged && view.current) setDifferences(view.current.chunks.length); })];
    const merge = new MergeView({ parent: host.current!,
      a: { doc: value, extensions: [...common, editable.current.of([EditorState.readOnly.of(disabled), EditorView.editable.of(!disabled)]),
        EditorView.contentAttributes.of({ 'aria-label': t('软件内修改') }), EditorView.updateListener.of(update => { if (update.docChanged) callback.current(update.state.doc.toString()); })] },
      b: { doc: disk, extensions: [...common, EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.contentAttributes.of({ 'aria-label': t('外部修改（只读）') })] },
      revertControls: 'b-to-a', collapseUnchanged: { margin: 3, minSize: 8 }, diffConfig: { scanLimit: 1000, timeout: 100 },
      renderRevertControl() {
        const button = document.createElement('button'); button.type = 'button'; button.disabled = locked.current;
        const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        icon.setAttribute('viewBox', '0 0 24 24'); icon.setAttribute('class', 'ui-icon'); icon.setAttribute('fill', 'none'); icon.setAttribute('stroke', 'currentColor'); icon.setAttribute('stroke-width', '1.7'); icon.setAttribute('stroke-linecap', 'round'); icon.setAttribute('stroke-linejoin', 'round'); icon.setAttribute('aria-hidden', 'true');
        path.setAttribute('d', 'M20 12H4m6-6-6 6 6 6'); icon.append(path); button.append(icon);
        button.title = t('采用外部这一段'); button.setAttribute('aria-label', t('采用外部这一段'));
        button.addEventListener('click', event => {
          if (event.detail === 0 && !button.disabled) button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        });
        return button;
      },
    });
    view.current = merge; setDifferences(merge.chunks.length);
    return () => { merge.destroy(); view.current = null; };
  }, []);
  useEffect(() => { const editor = view.current?.b; if (editor && editor.state.doc.toString() !== disk) editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: disk } }); }, [disk]);
  useEffect(() => {
    view.current?.a.dispatch({ effects: editable.current.reconfigure([EditorState.readOnly.of(disabled), EditorView.editable.of(!disabled)]) });
    host.current?.querySelectorAll<HTMLButtonElement>('.cm-merge-revert button').forEach(button => { button.disabled = disabled; });
  }, [disabled]);
  function navigate(direction: 'previous' | 'next') {
    if (!view.current) return;
    const target = side === 'disk' && window.matchMedia?.('(max-width: 760px)').matches ? view.current.b : view.current.a;
    (direction === 'previous' ? goToPreviousChunk : goToNextChunk)(target);
  }
  return <div className={`external-merge-area is-view-${side}`}>
    <div className="external-merge-toolbar"><span className="external-difference-count" role="status" aria-live="polite" aria-atomic="true">{differences === null ? t('内容对比') : differences ? t('{{1}} 处差异', { 1: differences }) : t('内容一致')}</span>
      <nav aria-label={t('定位差异')}><button aria-label={t('上一处')} title={t('上一处差异')} disabled={disabled || !differences} onClick={() => navigate('previous')}><Icon name="chevronUp" /><span>{t('上一处')}</span></button><button aria-label={t('下一处')} title={t('下一处差异')} disabled={disabled || !differences} onClick={() => navigate('next')}><Icon name="chevronDown" /><span>{t('下一处')}</span></button></nav>
    </div>
    <div className="external-merge-frame"><div className="external-merge-labels"><div className="external-pane-heading"><Icon name="edit" /><h3>{t('软件内修改')}</h3><span>{t('可编辑')}</span></div><div className="external-pane-heading"><Icon name="notes" /><h3>{t('外部修改')}</h3><span>{t('只读 · 自动更新')}</span></div></div>
      <div className="external-merge-tabs" aria-label={t('比较视图')}><button aria-pressed={side === 'local'} onClick={() => setSide('local')}>{t('软件内修改')}</button><button aria-pressed={side === 'disk'} onClick={() => setSide('disk')}>{t('外部修改')}</button></div>
      <div className="external-merge-host" ref={host} />
    </div>
  </div>;
}
