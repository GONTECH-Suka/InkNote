import { useCallback, useEffect, useMemo, useState } from 'react';
import type { InkNoteBridge } from '../../shared/bridge';
import { localAssetPath, markdownImageUrls, type AssetLink } from '../../shared/markdown';

export function workspaceImageKey(url: string) {
  try { return decodeURI(url); } catch { return url; }
}

export function useWorkspaceImages(api: InkNoteBridge, draftId?: string, markdown = '', enabled = true) {
  const [checked, setChecked] = useState<{ draftId: string; links: ReadonlyMap<string, AssetLink | null> }>();
  const [revision, setRevision] = useState(0);
  const urlsKey = useMemo(() => JSON.stringify([...new Set(markdownImageUrls(markdown))].filter(url => url.length <= 4096).slice(0, 10000)), [markdown]);
  useEffect(() => {
    if (!enabled) return;
    return api.runtime.onNotesChanged?.(() => setRevision(value => value + 1));
  }, [api, enabled]);
  useEffect(() => {
    if (!enabled || !draftId || !api.images?.resolveLinks || urlsKey === '[]') return;
    let active = true;
    void api.images.resolveLinks({ draftId, urls: JSON.parse(urlsKey) as string[] }).then(result => {
      if (active && result.ok) setChecked({ draftId, links: new Map(result.value.map(link => [workspaceImageKey(link.url), link.asset])) });
    }).catch(() => { /* A later file event or edit retries the lookup. */ });
    return () => { active = false; };
  }, [api, draftId, enabled, urlsKey, revision]);
  return useCallback((url: string) => (checked?.draftId === draftId ? checked?.links.get(workspaceImageKey(url)) : undefined) ?? localAssetPath(url), [checked, draftId]);
}
