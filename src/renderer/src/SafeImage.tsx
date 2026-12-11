import { t } from '../../shared/i18n';
import { useEffect, useRef, useState } from 'react';
import { ImageViewer } from './ImageViewer';
import { localAssetPath, type AssetLink } from '../../shared/markdown';

export function SafeImage({ source, alt, loading, link, onRelink }: { source: string; alt: string; loading?: 'lazy' | 'eager'; link?: AssetLink | null; onRelink?(): void }) {
  const asset = link === undefined ? localAssetPath(source) : link;
  const [url, setUrl] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [missing, setMissing] = useState(false);
  const [open, setOpen] = useState(false), image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    let active = true;
    setUrl(null); setMissing(false);
    if (asset) void window.inknote.runtime.getAssetUrl(asset.assetId).then(result => {
      if (!active) return;
      if (result.ok) setUrl(result.value.url); else setMissing(true);
    }).catch(() => { if (active) setMissing(true); });
    return () => { active = false; };
  }, [asset?.assetId, asset?.revision, retry]);
  const relink = onRelink && <span className="note-image-actions"><button type="button" onClick={onRelink}>{t('关联图片')}</button></span>;
  if (!asset) return <span className="disabled-resource">{onRelink ? t('找不到图片 · ') : t('外部或未知图片已禁用 · ')}{alt || t('图片')}{relink}</span>;
  if (!url || missing) return <span className="disabled-resource">{missing ? t('图片缺失或不可读，原引用仍保留') : t('正在读取本地图片…')} · {alt}
    {missing && <><button onClick={() => setRetry(retry + 1)}>{t('重新读取')}</button>{relink}</>}</span>;
  return <><img ref={image} className="note-image" src={url} alt={alt} loading={loading} role="button" tabIndex={0} aria-label={t('查看图片：{{1}}', { 1: alt || t('图片') })} title={t('点击查看大图')} onClick={() => setOpen(true)} onKeyDown={event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); setOpen(true); }
  }} onError={() => setMissing(true)} />
    {open && <ImageViewer assetId={asset.assetId} alt={alt} onClose={() => { setOpen(false); image.current?.focus(); }} />}</>;
}
