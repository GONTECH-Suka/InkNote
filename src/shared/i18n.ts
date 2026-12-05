import { createInstance } from 'i18next';
import english from './english.json';

export const languages = ['zh-CN', 'en-US'] as const;
export type Language = typeof languages[number];
export const defaultLanguage: Language = 'en-US';

const i18n = createInstance();
void i18n.init({
  initAsync: false,
  lng: defaultLanguage,
  supportedLngs: languages,
  fallbackLng: 'zh-CN',
  load: 'currentOnly',
  // The flat keys are the original Simplified Chinese sentences.
  keySeparator: false,
  nsSeparator: false,
  resources: { 'en-US': { translation: english }, 'zh-CN': { translation: {} } },
  interpolation: { escapeValue: false, skipOnVariables: true },
});

export const t = i18n.t;

export function getLanguage() { return i18n.language as Language; }

export async function setLanguage(next: Language) {
  if (next !== getLanguage()) await i18n.changeLanguage(next);
}

export function subscribeLanguage(listener: () => void) {
  i18n.on('languageChanged', listener);
  return () => { i18n.off('languageChanged', listener); };
}
