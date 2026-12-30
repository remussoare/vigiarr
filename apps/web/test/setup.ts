import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';
import i18n from '../src/i18n';

// Allow lazy-loaded route chunks enough time to resolve under parallel Vitest load.
configure({ asyncUtilTimeout: 5000 });

// Tests run in English (the default language). For one in Spanish: `useLanguage('es')` from ./i18n-helpers.
beforeEach(async () => {
  if (i18n.language !== 'en') await i18n.changeLanguage('en');
});
