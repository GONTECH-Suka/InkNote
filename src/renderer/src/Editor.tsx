import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { EditorState, Compartment, Transaction, StateEffect, StateField } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, isolateHistory, invertedEffects, undo, redo } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';

// Preserve the unchanged ranges so non-history updates (e.g. save appending an
// attachment) can map earlier undo steps without swallowing the whole document.
function documentChange(before: string, after: string) {
  let from = 0, oldEnd = before.length, newEnd = after.length;
  while (from < oldEnd && from < newEnd && before[from] === after[from]) from++;
  while (oldEnd > from && newEnd > from && before[oldEnd - 1] === after[newEnd - 1]) { oldEnd--; newEnd--; }
  return { from, to: oldEnd, insert: after.slice(from, newEnd) };
}

const setAttachments = StateEffect.define<readonly string[]>();
const attachments = StateField.define<readonly string[]>({ create: () => [], update(value, transaction) {
  for (const effect of transaction.effects) if (effect.is(setAttachments)) value = [...effect.value]; return value;
} });
export interface EditorHandle { replace(text: string, attachmentIds?: string[]): void; undo(): void; redo(): void }
export const Editor = forwardRef<EditorHandle, { value: string; attachmentIds?: string[]; readOnly: boolean; onChange: (text: string, attachmentIds?: string[]) => void }>(function Editor({ value, attachmentIds = [], readOnly, onChange }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const editable = useRef(new Compartment());
  const changed = useRef(onChange); changed.current = onChange;
  const syncing = useRef(false);
  useImperativeHandle(ref, () => ({
    replace(text, ids) { const editor = view.current; if (editor && !editor.state.readOnly) editor.dispatch({ changes: documentChange(editor.state.doc.toString(), text), effects: ids ? setAttachments.of(ids) : [], annotations: isolateHistory.of('full') }); },
    undo() { if (view.current && !view.current.state.readOnly) undo(view.current); },
    redo() { if (view.current && !view.current.state.readOnly) redo(view.current); },
  }));
  useEffect(() => {
    const editor = new EditorView({ parent: host.current!, state: EditorState.create({ doc: value, extensions: [
      markdown(), history(), keymap.of([...defaultKeymap, ...historyKeymap]), EditorView.lineWrapping,
      attachments.init(() => [...attachmentIds]),
      invertedEffects.of(transaction => transaction.effects.some(effect => effect.is(setAttachments)) ? [setAttachments.of(transaction.startState.field(attachments))] : []),
      editable.current.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
      EditorView.contentAttributes.of({ 'aria-label': 'Markdown 编辑器' }),
      placeholder('# 笔记标题\n\n写下你的观察、问题和想法……'),
      EditorView.updateListener.of(update => {
        const attachmentsChanged = update.startState.field(attachments) !== update.state.field(attachments);
        if ((update.docChanged || attachmentsChanged) && !syncing.current) changed.current(update.state.doc.toString(), attachmentsChanged ? [...update.state.field(attachments)] : undefined);
      }),
    ] }) });
    view.current = editor;
    return () => { editor.destroy(); view.current = null; };
  }, []);
  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const sameText = editor.state.doc.toString() === value, sameAttachments = JSON.stringify(editor.state.field(attachments)) === JSON.stringify(attachmentIds);
    if (sameText && sameAttachments) return;
    syncing.current = true;
    editor.dispatch({ changes: sameText ? undefined : documentChange(editor.state.doc.toString(), value), effects: sameAttachments ? [] : setAttachments.of(attachmentIds), annotations: Transaction.addToHistory.of(false) });
    syncing.current = false;
  }, [value, attachmentIds]);
  useEffect(() => { view.current?.dispatch({ effects: editable.current.reconfigure([
    EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly),
  ]) }); }, [readOnly]);
  return <div className="editor-host" ref={host} />;
});
