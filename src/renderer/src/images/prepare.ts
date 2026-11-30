import type { MaterialSnapshot, AssetView } from '../../../shared/contracts';
import type { OutputSpec } from '../../../shared/images';
import { encodeOutput, loadLocalImage } from './scene';

export async function prepareMaterialImage(material: MaterialSnapshot, range: OutputSpec['range'] = 'full'): Promise<AssetView> {
  const response = await window.inknote.images.prepareOutput({ spec: { materialId: material.id, editSeq: material.editSeq, range, includeAnnotations: true } });
  if (!response.ok) throw new Error(response.error.code === 'CROP_REGIONS_OUTSIDE' ?
    '问题或批注区域超出了裁切范围。请调整区域、移除该区域记录，或选择完整标注图后再试。' : `图片输出未完成（${response.error.code}），请核对素材后重试。`);
  if (response.value.kind === 'ready') return response.value.asset;
  const ticket = response.value.ticket;
  const source = await window.inknote.runtime.getAssetUrl(ticket.sourceAsset.assetId);
  if (!source.ok) throw new Error('原图不可读，标注与文字仍保留。');
  const image = await loadLocalImage(source.value.url);
  try {
    const bytes = await encodeOutput(ticket, image);
    const completed = await window.inknote.images.completeOutput({ ticketId: ticket.ticketId, bytes });
    if (!completed.ok) throw new Error(`图片输出未保存（${completed.error.code}），没有建立笔记。`);
    return completed.value;
  } finally { image.src = ''; }
}
