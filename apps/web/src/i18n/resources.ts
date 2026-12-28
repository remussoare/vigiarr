import { LANGUAGES, type Language } from '@vigiarr/shared';

/**
 * Static (network-free) loading of ALL the JSON files in `src/locales/<language>/<namespace>.json`.
 * Adding a namespace = create `locales/en/<ns>.json` and `locales/es/<ns>.json`; it does not need registering anywhere.
 */
const modules = import.meta.glob<Record<string, unknown>>('../locales/*/*.json', { eager: true, import: 'default' });

export type Resources = Record<Language, Record<string, Record<string, unknown>>>;

export const resources: Resources = Object.fromEntries(LANGUAGES.map((l) => [l, {}])) as Resources;
for (const [path, json] of Object.entries(modules)) {
  const m = /\/locales\/([^/]+)\/([^/]+)\.json$/.exec(path);
  if (m && (LANGUAGES as readonly string[]).includes(m[1])) resources[m[1] as Language][m[2]] = json;
}

export const NAMESPACES = Object.keys(resources.en);
