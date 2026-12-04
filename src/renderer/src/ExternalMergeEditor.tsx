import { useEffect, useRef, useState } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { MergeView, goToNextChunk, goToPreviousChunk } from '@codemirror/merge';

export function ExternalMergeEditor({ disk, value, disabled, onChange }: { disk: string; value: string; disabled: boolean; onChange(value: string): void }) {
  const host = useRef<HTMLDivElement>(null), view = useRef<MergeView | null>(null);
  const callback = useRef(onChange); callback.current = onChange;
  const editable = useRef(new Compartment());
  const [side, setSide] = useState<'disk' | 'local'>('local');
  useEffect(() => {
    const common = [markdown(), history(), keymap.of([...defaultKeymap, ...historyKeymap]), EditorView.lineWrapping, drawSelection()];
    const merge = new MergeView({ parent: host.current!,
      a: { doc: value, extensions: [...common, editable.current.of([EditorState.readOnly.of(disabled), EditorView.editable.of(!disabled)]),
        EditorView.contentAttributes.of({ 'aria-label': '软件内修改' }), EditorView.updateListener.of(update => { if (update.docChanged) callback.current(update.state.doc.toString()); })] },
      b: { doc: disk, extensions: [...common, EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.contentAttributes.of({ 'aria-label': '外部修改（只读）' })] },
      revertControls: 'b-to-a', collapseUnchanged: { margin: 3, minSize: 8 }, diffConfig: { scanLimit: 1000, timeout: 100 },
      renderRevertControl() { const button = document.createElement('button'); button.type = 'button'; button.textContent = '采用'; button.title = '将外部修改的这一段放入左侧'; button.setAttribute('aria-label', '采用外部这一段'); return button; },
    });
    view.current = merge;
    return () => { merge.destroy(); view.current = null; };
  }, []);
  useEffect(() => { const editor = view.current?.b; if (editor && editor.state.doc.toString() !== disk) editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: disk } }); }, [disk]);
  useEffect(() => { view.current?.a.dispatch({ effects: editable.current.reconfigure([EditorState.readOnly.of(disabled), EditorView.editable.of(!disabled)]) }); }, [disabled]);
  return <div className={`external-merge-area is-view-${side}`}><div className="external-merge-labels"><h3>软件内修改 <small>可编辑</small></h3><h3>外部修改 <small>只读</small></h3><div className="external-merge-tabs" aria-label="比较视图"><button aria-pressed={side === 'local'} onClick={() => setSide('local')}>软件内修改</button><button aria-pressed={side === 'disk'} onClick={() => setSide('disk')}>外部修改</button></div><nav aria-label="定位差异"><button onClick={() => { if (view.current) goToPreviousChunk(view.current.a); }}>上一处</button><button onClick={() => { if (view.current) goToNextChunk(view.current.a); }}>下一处</button></nav></div><div className="external-merge-host" ref={host} /></div>;
}
