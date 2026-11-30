import { useEffect, useRef } from 'react';
import { EditorState, Compartment, Transaction } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';

export function Editor({ value, readOnly, onChange }: { value: string; readOnly: boolean; onChange: (text: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const editable = useRef(new Compartment());
  const changed = useRef(onChange); changed.current = onChange;
  const syncing = useRef(false);
  useEffect(() => {
    const editor = new EditorView({ parent: host.current!, state: EditorState.create({ doc: value, extensions: [
      markdown(), history(), keymap.of([...defaultKeymap, ...historyKeymap]), EditorView.lineWrapping,
      editable.current.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
      EditorView.contentAttributes.of({ 'aria-label': 'Markdown 编辑器' }),
      placeholder('# 笔记标题\n\n写下你的观察、问题和想法……'),
      EditorView.updateListener.of(update => { if (update.docChanged && !syncing.current) changed.current(update.state.doc.toString()); }),
    ] }) });
    view.current = editor;
    return () => { editor.destroy(); view.current = null; };
  }, []);
  useEffect(() => {
    const editor = view.current;
    if (!editor || editor.state.doc.toString() === value) return;
    syncing.current = true;
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: value }, annotations: Transaction.addToHistory.of(false) });
    syncing.current = false;
  }, [value]);
  useEffect(() => { view.current?.dispatch({ effects: editable.current.reconfigure([
    EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly),
  ]) }); }, [readOnly]);
  return <div className="editor-host" ref={host} />;
}
