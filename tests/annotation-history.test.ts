import { expect, test } from 'vitest';
import { createAnnotationHistory } from '../src/renderer/src/images/history';
import { emptyAnnotations } from '../src/shared/annotations';

test('undo and redo keep only session edits and a new edit replaces the undone branch', () => {
  const history = createAnnotationHistory(emptyAnnotations());
  const stroke = { ...emptyAnnotations(), items: [{ id: 'pen', kind: 'pen' as const, points: [1, 1, 3, 3], color: '#ff0000', widthPx: 2 }] };
  history.commit(stroke);
  history.commit({ ...stroke, crops: [{ cropId: 'crop', rect: { x: 0, y: 0, width: 2, height: 2 } }] });
  expect(history.undo()).toEqual(stroke);
  expect(history.redo()?.crops).toHaveLength(1);
  history.undo(); history.commit(emptyAnnotations());
  expect(history.redo()).toBeNull();
  expect(createAnnotationHistory(history.current()).undo()).toBeNull();
});
