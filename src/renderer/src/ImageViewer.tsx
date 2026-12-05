import { t } from '../../shared/i18n';
import { errorMessage, UserFacingError } from './user-feedback';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AssetView } from '../../shared/contracts';
import { IconButton } from './Icon';
import { ErrorPopup } from './ErrorPopup';
import './image-viewer.css';

type ImageSource = { assetId: string; frozen?: never } | { assetId?: never; frozen: { asset: AssetView; url: string } };

export function ImageViewer({ assetId, frozen, alt, onClose }: ImageSource & { alt: string; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [asset, setAsset] = useState<AssetView | null>(null), [original, setOriginal] = useState<string>();
  const [originalView, setOriginalView] = useState(false), [url, setUrl] = useState(''), [error, setError] = useState('');
  const [zoom, setZoom] = useState(1);
  const fit = (image: AssetView) => Math.max(.05, Math.min(1, (window.innerWidth - 64) / image.width, (window.innerHeight - 140) / image.height));
  useEffect(() => {
    const node = dialog.current!;
    const opener = document.activeElement;
    if (typeof node.showModal === 'function') node.showModal(); else node.setAttribute('open', '');
    node.querySelector<HTMLButtonElement>('.image-viewer-close')?.focus();
    return () => {
      if (node.open && typeof node.close === 'function') node.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  useEffect(() => {
    if (frozen) {
      setAsset(frozen.asset); setUrl(frozen.url); setZoom(fit(frozen.asset)); setError('');
      return;
    }
    if (!assetId) return;
    let active = true; setUrl(''); setError('');
    void (async () => {
      const view = await window.inknote.images.inspect({ assetId: originalView ? original! : assetId });
      if (!view.ok || view.value.availability !== 'ready') throw new UserFacingError(t('图片缺失或不可读，原引用仍保留'));
      const result = await window.inknote.runtime.getAssetUrl(view.value.assetId);
      if (!result.ok) throw new UserFacingError(t('图片暂时无法读取，请关闭后重试'));
      if (active) { setAsset(view.value); setUrl(result.value.url); setZoom(fit(view.value)); if (!originalView) setOriginal(view.value.originalAssetId); }
    })().catch(cause => { if (active) setError(errorMessage(cause, t('图片暂时无法读取，请重新打开后重试'))); });
    return () => { active = false; };
  }, [assetId, originalView, frozen]);
  return createPortal(<dialog className="image-viewer" aria-label={t('图片查看')} ref={dialog} onCancel={event => { event.preventDefault(); event.stopPropagation(); onClose(); }}>
    <header><strong>{originalView ? t('原图') : alt || t('图片')}</strong><span className="image-viewer-dimensions">{asset && `${asset.width} × ${asset.height}`}</span>
      <div className="image-viewer-tools"><IconButton icon="minus" label={t('缩小图片')} disabled={!url || zoom <= .05} onClick={() => setZoom(value => Math.max(.05, value / 1.25))} />
        <output aria-label={t('缩放比例')}>{Math.round(zoom * 100)}%</output><IconButton icon="plus" label={t('放大图片')} disabled={!url || zoom >= 8} onClick={() => setZoom(value => Math.min(8, value * 1.25))} />
        <button disabled={!asset || !url} onClick={() => asset && setZoom(fit(asset))}>{t('适应窗口')}</button><button disabled={!url} onClick={() => setZoom(1)}>{t('实际尺寸')}</button>
        {original && <button aria-pressed={originalView} onClick={() => setOriginalView(value => !value)}>{originalView ? t('返回笔记图片') : t('查看原图')}</button>}
        <IconButton className="image-viewer-close" icon="close" label={t('关闭图片查看')} onClick={onClose} /></div></header>
    <div className="image-viewer-stage">{error ? <p role="status">{t('图片暂不可查看')}</p> : url && asset ? <img src={url} alt={originalView ? t('原图') : alt} style={{ width: asset.width * zoom, height: asset.height * zoom }} onError={() => { setUrl(''); setError(t('图片读取失败，请关闭后重试')); }} /> : <p role="status">{t('正在读取图片…')}</p>}</div>
    <ErrorPopup message={error} />
  </dialog>, document.body);
}
