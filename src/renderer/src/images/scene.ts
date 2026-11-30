import Konva from 'konva';
import { textAnnotations, type AnnotationDocument } from '../../../shared/annotations';
import type { OutputTicket } from '../../../shared/images';

// Both the editor and the isolated export scene use this same shape construction.
export function annotationNodes(document: AnnotationDocument): (Konva.Shape | Konva.Group)[] {
  const labels = new Map(textAnnotations(document).map(entry => [entry.item.id, entry.label]));
  return document.items.flatMap<Konva.Shape | Konva.Group>(item => {
    if (item.kind === 'pen') return [new Konva.Line({ id: item.id, points: item.points, stroke: item.color,
      strokeWidth: item.widthPx, lineCap: 'round', lineJoin: 'round' })];
    if (item.kind === 'rect' || item.kind === 'highlight') return [new Konva.Rect({ id: item.id, ...item.rect,
      stroke: item.kind === 'rect' ? item.color : undefined, fill: item.kind === 'highlight' ? item.color : undefined,
      strokeWidth: item.widthPx, opacity: item.opacity })];
    if (!('rect' in item) || !item.rect) return [];
    const group = new Konva.Group({ id: item.id });
    group.add(new Konva.Rect({ ...item.rect, stroke: '#355c46', strokeWidth: 2, dash: [6, 3] }));
    group.add(new Konva.Text({ x: item.rect.x + 3, y: item.rect.y + 3, text: labels.get(item.id)!,
      fill: '#355c46', fontSize: 16, fontFamily: 'Arial' }));
    return [group];
  });
}

export function renderOutputCanvas(ticket: OutputTicket, image: CanvasImageSource): HTMLCanvasElement {
  const previousPixelRatio = Konva.pixelRatio;
  Konva.pixelRatio = 1;
  let stage: Konva.Stage | undefined;
  try {
    const container = Konva.isBrowser ? document.createElement('div') : undefined;
    stage = new Konva.Stage({ container: container!, width: ticket.targetWidth, height: ticket.targetHeight, listening: false });
    const layer = new Konva.Layer({ listening: false });
    const sx = ticket.targetWidth / ticket.rect.width; const sy = ticket.targetHeight / ticket.rect.height;
    const group = new Konva.Group({ x: -ticket.rect.x * sx, y: -ticket.rect.y * sy, scaleX: sx, scaleY: sy });
    group.add(new Konva.Image({ image, width: ticket.sourceAsset.width, height: ticket.sourceAsset.height }));
    if (ticket.spec.includeAnnotations) group.add(...annotationNodes(ticket.annotations));
    layer.add(group); stage.add(layer); layer.draw();
    return stage.toCanvas({ pixelRatio: 1, width: ticket.targetWidth, height: ticket.targetHeight });
  } finally { try { stage?.destroy(); } finally { Konva.pixelRatio = previousPixelRatio; } }
}

export async function loadLocalImage(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.crossOrigin = 'anonymous';
  await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error('IMAGE_UNREADABLE')); image.src = url; });
  if (image.decode) await image.decode();
  return image;
}

export async function encodeOutput(ticket: OutputTicket, image: CanvasImageSource): Promise<Uint8Array> {
  if (typeof document !== 'undefined' && document.fonts?.ready) await document.fonts.ready;
  const canvas = renderOutputCanvas(ticket, image);
  try {
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('OUTPUT_FAILED')), 'image/png'));
    if (blob.size > 20 * 1024 * 1024) throw new Error('IMAGE_TOO_LARGE');
    return new Uint8Array(await blob.arrayBuffer());
  } finally { canvas.width = 0; canvas.height = 0; }
}
