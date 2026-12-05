import { createElement, useLayoutEffect, useRef } from 'react';
import { useLanguage } from './useLanguage';

// Chromium mirrors the selected option here; focus and selection stay native.
export function SelectValue(){
  const language = useLanguage();
  const content = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const mirror = content.current;
    const selected = mirror?.closest('select')?.selectedOptions[0];
    // Chromium can retain the old option text when the selection itself stays the same.
    if (mirror?.hasChildNodes() && selected && mirror.textContent !== selected.textContent) mirror.textContent = selected.textContent;
  }, [language]);
  return createElement('button',{type:'button',tabIndex:-1},createElement('selectedcontent', { ref: content }));
}
