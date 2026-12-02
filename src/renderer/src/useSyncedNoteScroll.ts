import { useEffect, type RefObject } from 'react';

// The source and rendered Markdown have different heights. Keep their scroll
// progress together. Only the pane receiving user input drives the other one,
// so CodeMirror's virtual layout and programmatic scrolls cannot form a loop.
export function useSyncedNoteScroll(root: RefObject<HTMLDivElement | null>, enabled: boolean, noteId: string | undefined) {
  useEffect(() => {
    if (!enabled) return;
    const source = root.current?.querySelector<HTMLElement>('.cm-scroller');
    const preview = root.current?.querySelector<HTMLElement>('.preview>article');
    if (!source || !preview) return;
    let driver = source, frame = 0;
    function sync(from: HTMLElement) {
      const to = from === source ? preview! : source!;
      const fromMax = from.scrollHeight - from.clientHeight, toMax = to.scrollHeight - to.clientHeight;
      if (fromMax <= 0 || toMax <= 0) return;
      const top = Math.max(0, Math.min(1, from.scrollTop / fromMax)) * toMax;
      if (Math.abs(to.scrollTop - top) <= 1) return;
      to.scrollTop = top;
    }
    function schedule() {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; sync(driver); });
    }
    const cleanups = [source, preview].map(pane => {
      const scroll = () => {
        if (pane === driver) sync(pane);
      };
      const activate = () => { driver = pane; };
      pane.addEventListener('scroll', scroll, { passive: true });
      for (const event of ['wheel', 'pointerdown', 'touchstart', 'keydown', 'input']) pane.addEventListener(event, activate, { passive: true });
      return () => {
        pane.removeEventListener('scroll', scroll);
        for (const event of ['wheel', 'pointerdown', 'touchstart', 'keydown', 'input']) pane.removeEventListener(event, activate);
      };
    });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
    observer?.observe(source); observer?.observe(preview);
    const content = source.querySelector('.cm-content'); if (content) observer?.observe(content);
    const changes = new MutationObserver(schedule); changes.observe(preview, { childList: true, characterData: true, subtree: true });
    preview.addEventListener('load', schedule, true);
    window.addEventListener('resize', schedule);
    schedule();
    return () => {
      cleanups.forEach(cleanup => cleanup()); observer?.disconnect(); changes.disconnect();
      preview.removeEventListener('load', schedule, true); window.removeEventListener('resize', schedule); cancelAnimationFrame(frame);
    };
  }, [enabled, noteId, root]);
}
