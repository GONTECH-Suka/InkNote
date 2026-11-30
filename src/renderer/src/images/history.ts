import type { AnnotationDocument } from '../../../shared/annotations';

export function createAnnotationHistory(initial: AnnotationDocument) {
  let document = structuredClone(initial);
  const undo: AnnotationDocument[] = []; const redo: AnnotationDocument[] = [];
  return {
    current: () => structuredClone(document),
    canUndo: () => undo.length > 0,
    canRedo: () => redo.length > 0,
    commit(next: AnnotationDocument) {
      if (JSON.stringify(next) === JSON.stringify(document)) return;
      undo.push(document); if (undo.length > 100) undo.shift(); redo.length = 0;
      document = structuredClone(next);
    },
    undo() {
      const previous = undo.pop(); if (!previous) return null;
      redo.push(document); document = previous; return structuredClone(document);
    },
    redo() {
      const next = redo.pop(); if (!next) return null;
      undo.push(document); document = next; return structuredClone(document);
    },
  };
}
