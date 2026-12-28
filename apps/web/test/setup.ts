import '@testing-library/jest-dom/vitest';
import i18n from '../src/i18n';

// Tests run in English (the default language). For one in Spanish: `useLanguage('es')` from ./i18n-helpers.
beforeEach(async () => {
  if (i18n.language !== 'en') await i18n.changeLanguage('en');
});
