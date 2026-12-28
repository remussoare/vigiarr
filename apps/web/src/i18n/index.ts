import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { DEFAULT_LANGUAGE, LANGUAGES, type Language } from '@vigiarr/shared';
import { resources, NAMESPACES } from './resources';

export { LANGUAGES, DEFAULT_LANGUAGE };
export type { Language };

/** Name of each language in its own language (the Settings > Appearance selector is not translated). */
export const LANGUAGE_NAMES: Record<Language, string> = { en: 'English', es: 'Español' };

/** BCP 47 code used by Intl for each language (see `useFormat`). */
export const INTL_LOCALE: Record<Language, string> = { en: 'en-GB', es: 'es-ES' };

export const isLanguage = (v: unknown): v is Language => (LANGUAGES as readonly unknown[]).includes(v);

/**
 * Synchronous initialization: resources ship inside the bundle, so `t()` works from the first render.
 * Starts in English; `LanguageProvider` switches to the installation's language as soon as /setup/status arrives.
 */
void i18n.use(initReactI18next).init({
  resources,
  lng: DEFAULT_LANGUAGE,
  fallbackLng: DEFAULT_LANGUAGE,
  supportedLngs: [...LANGUAGES],
  ns: NAMESPACES,
  defaultNS: 'common',
  interpolation: { escapeValue: false }, // React already escapes
  returnNull: false,
  react: { useSuspense: false },
  initAsync: false,
});

// Keep <html lang> in sync with the active language (screen readers, hyphenation, browser translation prompts).
const syncHtmlLang = (lng: string) => {
  if (typeof document !== 'undefined') document.documentElement.lang = lng;
};
syncHtmlLang(i18n.language);
i18n.on('languageChanged', syncHtmlLang);

export default i18n;
