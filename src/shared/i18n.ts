import english from './english.json';

export const languages = ['zh-CN', 'en-US'] as const;
export type Language = typeof languages[number];
export const defaultLanguage: Language = 'en-US';

const translations: Readonly<Record<string, string>> = english;
const listeners = new Set<() => void>();
let language: Language = defaultLanguage;

export function getLanguage() { return language; }
export function setLanguage(next: Language) {
  if (language === next) return;
  language = next;
  for (const listener of listeners) listener();
}
export function subscribeLanguage(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Chinese source messages are also the fallback for older or missing translations. */
export function t(message: string, ...args: unknown[]): string {
  const key = message.trim().replace(/\s+/g, ' ');
  let translated = message;
  if (language === 'en-US' && Object.hasOwn(translations, key)) {
    translated = translations[key];
    if (message.startsWith(' ') && !translated.startsWith(' ')) translated = ' ' + translated;
    if (message.endsWith(' ') && !translated.endsWith(' ')) translated += ' ';
  }
  return args.length ? translated.replace(/\{(\d+)\}/g, (match, index: string) => String(args[Number(index) - 1] ?? match)) : translated;
}
