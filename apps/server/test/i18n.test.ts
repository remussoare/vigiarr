import { describe, it, expect, beforeEach } from 'vitest';
import { LANGUAGES } from '@vigiarr/shared';
import { en } from '../src/i18n/locales/en.js';
import { es } from '../src/i18n/locales/es.js';
import { makeTranslator, setLanguage, getLanguage, t } from '../src/i18n/index.js';
import { withUsers, adminCookie, ADMIN_PASS } from './auth-helpers.js';

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('server catalogs', () => {
  it('en and es have the same keys, no empty texts and the same {placeholders}', () => {
    expect(Object.keys(es).sort()).toEqual(Object.keys(en).sort());
    for (const lang of [en, es] as Record<string, string>[]) {
      for (const [k, v] of Object.entries(lang)) expect(v.trim(), k).not.toBe('');
    }
    for (const k of Object.keys(en)) expect(placeholders((es as Record<string, string>)[k]), k).toEqual(placeholders((en as Record<string, string>)[k]));
  });
});

describe('t()', () => {
  const cats = {
    en: { 'x.hello': 'Hello {name}', 'x.items_one': '{count} item', 'x.items_other': '{count} items', 'x.only_en': 'Only English' },
    es: { 'x.hello': 'Hola {name}', 'x.items_one': '{count} elemento', 'x.items_other': '{count} elementos' },
  };
  let lang: 'en' | 'es' = 'en';
  const tt = makeTranslator(cats, () => lang);
  beforeEach(() => { lang = 'en'; });

  it('interpolates and uses the active or the given language', () => {
    expect(tt('x.hello', { name: 'Ana' })).toBe('Hello Ana');
    lang = 'es';
    expect(tt('x.hello', { name: 'Ana' })).toBe('Hola Ana');
    expect(tt('x.hello', { name: 'Ana' }, 'en')).toBe('Hello Ana');
  });
  it('simple plurals', () => {
    expect(tt('x.items', { count: 1 })).toBe('1 item');
    expect(tt('x.items', { count: 3 })).toBe('3 items');
    expect(tt('x.items', { count: 0 }, 'es')).toBe('0 elementos');
  });
  it('if missing in the language it falls back to English and, if it does not exist, returns the key; a placeholder without a value is left as is', () => {
    expect(tt('x.only_en', undefined, 'es')).toBe('Only English');
    expect(tt('x.nope')).toBe('x.nope');
    expect(tt('x.hello', {})).toBe('Hello {name}');
  });
});

describe('active language', () => {
  it('default en; setLanguage ignores unknown values', () => {
    setLanguage('es');
    expect(getLanguage()).toBe('es');
    setLanguage('xx');
    expect(getLanguage()).toBe('en');
    expect(typeof t).toBe('function');
  });
  it('the language setting: default en, is validated, saved and reflected in /setup/status and in t()', async () => {
    const { app } = await withUsers();
    expect((await app.inject({ method: 'GET', url: '/api/setup/status' })).json().language).toBe('en');
    const cookie = await adminCookie(app, 'admin', ADMIN_PASS);
    const bad = await app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { cookie }, payload: { language: 'fr' } });
    expect(bad.statusCode).toBe(400);
    const ok = await app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { cookie }, payload: { language: 'es' } });
    expect(ok.json().language).toBe('es');
    expect(getLanguage()).toBe('es');
    expect((await app.inject({ method: 'GET', url: '/api/setup/status' })).json().language).toBe('es');
    expect(LANGUAGES).toContain('es');
  });
});
