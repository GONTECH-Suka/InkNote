import { useEffect, useState } from 'react';
import { localAssetPath } from '../../shared/markdown';

export function SafeImage({ source, alt, loading }: { source: string; alt: string; loading?: 'lazy' | 'eager' }) {
  const asset = localAssetPath(source);
  const [url, setUrl] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let active = true;
    setUrl(null); setMissing(false);
    if (asset) void window.inknote.runtime.getAssetUrl(asset.assetId).then(result => {
      if (!active) return;
      if (result.ok) setUrl(result.value.url); else setMissing(true);
    }).catch(() => { if (active) setMissing(true); });
    return () => { active = false; };
  }, [asset?.assetId, retry]);
  if (!asset) return <span className="disabled-resource">外部或未知图片已禁用 · {alt || '图片'}</span>;
  if (!url || missing) return <span className="disabled-resource">{missing ? '图片缺失或不可读，原引用仍保留' : '正在读取本地图片…'} · {alt}
    {missing && <button onClick={() => setRetry(retry + 1)}>重新读取</button>}</span>;
  return <img className="note-image" src={url} alt={alt} loading={loading} onError={() => setMissing(true)} />;
}
