import { LANGUAGES } from '@vigiarr/shared';
import { resources, NAMESPACES } from '../src/i18n/resources';

type Json = string | { [k: string]: Json };

/** Aplana {a:{b:'x'}} → {'a.b':'x'}. */
function flatten(obj: Json, prefix = ''): Record<string, string> {
  if (typeof obj === 'string') return { [prefix]: obj };
  return Object.entries(obj).reduce((acc, [k, v]) => Object.assign(acc, flatten(v, prefix ? `${prefix}.${k}` : k)), {} as Record<string, string>);
}
const placeholders = (s: string) => [...s.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]).sort();
// The plurals of each language may differ in suffixes (_one/_other in en and es); they are compared as they are.

describe('locales: parity between languages', () => {
  it('there are the same namespaces in all languages', () => {
    expect(NAMESPACES.length).toBeGreaterThan(0);
    for (const l of LANGUAGES) expect(Object.keys(resources[l]).sort(), l).toEqual([...NAMESPACES].sort());
  });

  for (const ns of NAMESPACES) {
    describe(ns, () => {
      const en = flatten(resources.en[ns] as Json);
      for (const lang of LANGUAGES.filter((l) => l !== 'en')) {
        const other = flatten(resources[lang][ns] as Json);
        it(`${lang}: same keys as en (including plurals)`, () => {
          expect(Object.keys(other).sort()).toEqual(Object.keys(en).sort());
        });
        it(`${lang}: the {{placeholders}} match en`, () => {
          for (const k of Object.keys(en)) if (k in other) expect(placeholders(other[k]), k).toEqual(placeholders(en[k]));
        });
      }
      it('there are no empty values', () => {
        for (const l of LANGUAGES) for (const [k, v] of Object.entries(flatten(resources[l][ns] as Json))) expect(v.trim(), `${l}:${ns}.${k}`).not.toBe('');
      });
    });
  }
});
