import type { ButtonHTMLAttributes } from 'react';

const paths = {
  terminal: 'M3 5h18v14H3zM7 9l3 3-3 3M13 15h4',
  stop: 'M7 7h10v10H7z',
  rectangle:'M4 5h16v14H4z',
  highlight:'m8 14 7-10 6 4-7 10-6-4zM8 14l-3 5h7M3 22h18',
  comment:'M4 4h16v13H9l-5 4V4zM8 8h8M8 12h5',
  crop:'M6 3v15h15M3 6h15v15',
  edit:'m15 4 5 5M4 20l4-1L21 6l-4-4L4 15v5z',
  filter:'M4 5h16M7 12h10M10 19h4',
  folder: 'M3 7V5h6l2 2h10v13H3V7z',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
  help: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M9.5 9a2.5 2.5 0 1 1 4 2c-1 .6-1.5 1-1.5 2M12 17h.01',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 11v6M12 7h.01',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  undo: 'M8 4 3 9l5 5M3 9h11a7 7 0 0 1 0 14',
  redo: 'm16 4 5 5-5 5M21 9H10a7 7 0 0 0 0 14',
  split: 'M3 4h18v16H3zM12 4v16',
  image: 'M3 4h18v16H3zM3 16l6-6 4 4 3-3 5 5M16 8h.01',
  move: 'M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3',
  refresh: 'M20 7a9 9 0 1 0 1 8M20 3v5h-5',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  capture: 'M8 3H4a1 1 0 0 0-1 1v4M16 3h4a1 1 0 0 1 1 1v4M21 16v4a1 1 0 0 1-1 1h-4M8 21H4a1 1 0 0 1-1-1v-4M7 7h10v10H7z',
  clipboard: 'M9 5H6a2 2 0 0 0-2 2v13a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V7a2 2 0 0 0-2-2h-3M9 3h6v4H9zM8 12h8M8 16h5',
  search: 'M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  notes: 'M7 3h8l4 4v14H5V3h2M14 3v5h5M9 12h6M9 16h6',
  basket: 'M3 9h18l-2 11H5L3 9zM7 9l4-6M17 9l-4-6M9 12v5M15 12v5',
  settings: 'M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1 1-3zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  collapse: 'M14 7l-5 5 5 5M3 3h18v18H3zM7 3v18',
  expand: 'M11 7l5 5-5 5M3 3h18v18H3zM7 3v18',
  close: 'M6 6l12 12M18 6L6 18',
  chevronUp: 'm6 15 6-6 6 6',
  chevronDown: 'm6 9 6 6 6-6',
  arrowLeft: 'M20 12H4m6-6-6 6 6 6',
  sparkles: 'm12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4L12 3zM20 2v4M18 4h4',
  link: 'M10 13a5 5 0 0 0 7 .5l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7-.5l-3 3a5 5 0 0 0 7 7l2-2',
  shield: 'M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6l-8-3zM8.5 12l2.5 2.5 4.5-5',
  check: 'M5 12l4 4L19 6',
  checkbox: 'M4 4h16v16H4zM8 12l3 3 5-6',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2',
  key: 'M14 10a5 5 0 1 1-4-4M10 14l-7 7M6 18l-2-2M9 15l-2-2M14 3l7 7M18 6l-6 6',
} as const;
export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg className="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d={paths[name]} /></svg>;
}
export function IconButton({ icon, label, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: keyof typeof paths; label: string }) {
  return <button {...props} className={`icon-button ${props.className ?? ''}`} aria-label={label} title={props.title ?? label}><Icon name={icon} /><span className="sr-only">{label}</span></button>;
}
