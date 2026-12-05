import { createElement } from 'react';

// Chromium mirrors the selected option here; focus and selection stay native.
export function SelectValue(){
  return createElement('button',{type:'button',tabIndex:-1},createElement('selectedcontent'));
}
