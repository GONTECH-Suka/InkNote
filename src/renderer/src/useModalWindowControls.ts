import { useLayoutEffect } from 'react';

let openDialogs = 0;

export function useModalWindowControls() {
  useLayoutEffect(() => {
    const setLocked = window.inknote?.desktop?.setModalWindowControls;
    if (!setLocked) return;
    if (++openDialogs === 1) void setLocked(true).catch(() => {});
    return () => {
      if (--openDialogs === 0) void setLocked(false).catch(() => {});
    };
  }, []);
}
