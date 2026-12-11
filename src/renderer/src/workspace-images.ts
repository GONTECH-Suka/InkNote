import { useCallback, useEffect, useMemo, useState } from 'react';
import type { InkNoteBridge } from '../../shared/bridge';
import { localAssetPath, markdownImageUrls, type AssetLink } from '../../shared/markdown';

type CheckedImage = { asset: AssetLink | null; misplacedPath?: string; movable?: boolean };
export type NoteImageCheck = { kind: 'checking' } | { kind: 'misplaced'; path: string; movable: boolean };

export function workspaceImageKey(url: string) {
  try { return decodeURI(url); } catch { return url; }
}

export function useWorkspaceImages(api: InkNoteBridge, draftId?: string, markdown = '', enabled = true, attachmentIds: readonly string[] = []) {
  const [checked, setChecked] = useState<{ draftId: string; urlsKey: string; revision: number; links?: ReadonlyMap<string, CheckedImage> }>();
  const [revision, setRevision] = useState(0);
  const urlsKey = useMemo(() => JSON.stringify([
    ...new Set([...attachmentIds.map(id => `../assets/${id}.png`), ...markdownImageUrls(markdown)]),
  ].filter(url => url.length <= 4096).slice(0, 10000)), [markdown, attachmentIds]);
  const keys = useMemo(() => new Set((JSON.parse(urlsKey) as string[]).map(workspaceImageKey)), [urlsKey]);
  const canCheck = Boolean(enabled && draftId && api.images?.resolveLinks);
  useEffect(() => {
    if (!enabled) return;
    return api.runtime.onNotesChanged?.(() => setRevision(value => value + 1));
  }, [api, enabled]);
  useEffect(() => {
    if (!enabled || !draftId || !api.images?.resolveLinks || urlsKey === '[]') return;
    let active = true;
    void api.images.resolveLinks({ draftId, urls: JSON.parse(urlsKey) as string[] })
      .then(result => result.ok ? new Map(result.value.map(link => [workspaceImageKey(link.url), link])) : undefined)
      .catch(() => undefined).then(links => {
        if (active) setChecked(previous => ({ draftId, urlsKey, revision, links: links ?? (previous?.draftId === draftId ? previous.links : undefined) }));
      });
    return () => { active = false; };
  }, [api, draftId, enabled, urlsKey, revision]);
  const links = checked?.draftId === draftId ? checked?.links : undefined;
  const checking = canCheck && (checked?.draftId !== draftId || checked?.urlsKey !== urlsKey || checked?.revision !== revision);
  const resolve = useCallback((url: string) => {
    const key = workspaceImageKey(url), image = links?.get(key);
    if (image) return image.asset;
    return canCheck && keys.has(key) ? null : localAssetPath(url);
  }, [canCheck, keys, links]);
  const checkNoteImage = useCallback((url: string): NoteImageCheck | undefined => {
    const key = workspaceImageKey(url), image = links?.get(key);
    if (image?.misplacedPath) return { kind: 'misplaced', path: image.misplacedPath, movable: image.movable !== false };
    if (checking && !image?.asset && keys.has(key)) return { kind: 'checking' };
  }, [checking, keys, links]);
  return { resolve, checkNoteImage };
}
