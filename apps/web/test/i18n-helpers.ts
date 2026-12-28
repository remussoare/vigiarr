import { act } from '@testing-library/react';
import type { Language } from '@vigiarr/shared';
import i18n from '../src/i18n';

/**
 * Changes the active i18n language for the current test (the global setup goes back to 'en' before each test).
 * Use it BEFORE render(): `await setTestLanguage('es')`.
 */
export async function setTestLanguage(lang: Language) {
  await act(async () => {
    await i18n.changeLanguage(lang);
  });
}
