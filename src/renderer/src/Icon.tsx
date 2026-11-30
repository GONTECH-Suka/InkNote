const paths = {
  plus: 'M12 5v14M5 12h14',
  capture: 'M8 3H4a1 1 0 0 0-1 1v4M16 3h4a1 1 0 0 1 1 1v4M21 16v4a1 1 0 0 1-1 1h-4M8 21H4a1 1 0 0 1-1-1v-4M7 7h10v10H7z',
  clipboard: 'M9 5H6a2 2 0 0 0-2 2v13a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V7a2 2 0 0 0-2-2h-3M9 3h6v4H9zM8 12h8M8 16h5',
  search: 'M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  notes: 'M7 3h8l4 4v14H5V3h2M14 3v5h5M9 12h6M9 16h6',
  basket: 'M3 9h18l-2 11H5L3 9zM7 9l4-6M17 9l-4-6M9 12v5M15 12v5',
  settings: 'M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1 1-3zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  collapse: 'M14 7l-5 5 5 5M3 3h18v18H3zM7 3v18',
  expand: 'M11 7l5 5-5 5M3 3h18v18H3zM7 3v18',
  close: 'M6 6l12 12M18 6L6 18',
} as const;
export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg className="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d={paths[name]} /></svg>;
}
