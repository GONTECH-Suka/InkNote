import { t } from '../../../shared/i18n';
import type { MaterialSnapshot, AssetView } from '../../../shared/contracts';
import { svgMime, type OutputSpec } from '../../../shared/images';
import { encodeOutput, loadLocalImage } from './scene';
import { resultValue } from '../user-feedback';

export async function prepareMaterialImage(material: MaterialSnapshot, range: OutputSpec['range'] = 'full'): Promise<AssetView> {
  if (material.mime === svgMime) return resultValue(await window.inknote.images.inspect({ assetId: material.originalAssetId }));
  const response = resultValue(await window.inknote.images.prepareOutput({ spec: { materialId: material.id, editSeq: material.editSeq, range, includeAnnotations: true } }), t('图片处理未完成，请核对素材后重试'));
  if (response.kind === 'ready') return response.asset;
  const ticket = response.ticket;
  const source = resultValue(await window.inknote.runtime.getAssetUrl(ticket.sourceAsset.assetId), t('原图读取失败，标注已保留，请重新打开素材'));
  const image = await loadLocalImage(source.url);
  try {
    const bytes = await encodeOutput(ticket, image);
    return resultValue(await window.inknote.images.completeOutput({ ticketId: ticket.ticketId, bytes }), t('图片未能保存，请检查磁盘和文件夹权限后重试'));
  } finally { image.src = ''; }
}
