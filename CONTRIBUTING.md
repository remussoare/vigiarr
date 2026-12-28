# Contributing to Vigiarr

Thank you for your interest! Vigiarr is distributed under the [AGPL-3.0](LICENSE): by contributing you agree that your contribution is published under the same license.

## Requirements

- Node.js 22 or later and npm.
- Docker (only to build the image or test the real integration).
- Optional: Chrome and Playwright for the end-to-end tests.

## Running locally

```bash
npm ci
npm run build
VIGIARR_SECRET_KEY=$(openssl rand -base64 32) VIGIARR_DATA_DIR=./data VIGIARR_FAKE_DOCKER=1 node apps/server/dist/main.js
```

`VIGIARR_FAKE_DOCKER=1` starts with simulated Docker, Glances, RAID and Home Assistant (never in production). The server listens on port 8080 and serves the built web app.

For development with hot reload: `npm run dev` (server) and `npm run dev -w apps/web` (Vite).

## Structure

- `apps/server`: API and real time (Fastify, SQLite with Drizzle).
- `apps/web`: user interface (React, Vite, Tailwind).
- `packages/shared`: shared schemas and types (Zod).
- `e2e`: end-to-end tests (Playwright).

## Tests

Run **`npm run build` before `npm test`**: the web app uses the compiled `packages/shared`.

```bash
npm run build
npm test                          # server, web and shared
cd apps/server && npx vitest run  # server only
cd apps/web && npx vitest run     # web only
```

Every fix or new feature must come with its test. Tests must not depend on external services or real data: use fictitious data (names like "Jane Example", documentation IPs `192.0.2.x`, `example.com` domains).

## Conventions

- Strict TypeScript; follow the style of the existing code.
- User interface and user-facing messages are translated (English by default, plus Spanish; see below). Names of people, rooms or devices never go in the code: they come from Home Assistant or Settings.
- Small commits with descriptive messages.
- Do not include secrets, keys or personal data in the code, tests or fixtures.

## Translations


The panel has **one language for the whole installation**, chosen by the administrator in *Settings > Appearance* (setting `language`, `'en' | 'es'`, default `en`). It applies to the web UI and to every text the server generates (notifications, alerts, activity, AI prompts/answers). English is the default; Spanish is a translation. The list of languages is `LANGUAGES` in `packages/shared/src/schemas.ts`.

### Web (`apps/web`)

* Libraries: `i18next` + `react-i18next`. Initialised in `src/i18n/index.ts`; the language comes from the public `GET /api/setup/status` (`{ needsSetup, language }`) through `LanguageProvider` (mounted in `App.tsx`), so even the login screen is in the right language and nothing renders in the wrong one first.
* Texts live in `src/locales/<lang>/<namespace>.json` (`en` and `es`). They are bundled statically (`import.meta.glob`): **adding a namespace means creating the two JSON files, nothing to register**.
* **One namespace per area** (`nav`, `common`, `auth`, `more`, `settings-appearance`, …) so that people working on different areas never touch the same file. Put generic words used everywhere in `common`; do not reuse another area's keys, add your own.

Pattern to migrate a component:

```tsx
import { useTranslation } from 'react-i18next';

export function More() {
  const { t } = useTranslation('more');           // namespace of the area
  return <h1>{t('title')}</h1>;                    // locales/en/more.json: { "title": "More" }
}
```

* Interpolation: `t('greeting', { name })` with `"Hello, {{name}}"`.
* Plurals: define `"files_one": "{{count}} file"` and `"files_other": "{{count}} files"` and call `t('files', { count })`. Never build plurals by hand (`n === 1 ? ... : ...`).
* Outside React (plain functions, e.g. `errorText` in `ui/kit.tsx`): `import i18n from '../i18n'` and `i18n.t('common:errors.busy')`. The text is resolved at call time, so do not store it in long-lived state: keep the code/key and translate when rendering.
* Static data (like `NAV_ITEMS`) keeps **keys** (`labelKey: 'items.home'`) and is translated where it is rendered (`t(item.labelKey)`).
* Dates, times and numbers: `const f = useFormat()` (`src/i18n/useFormat.ts`, based on `Intl` and the active language): `f.date(ts)`, `f.time(ts)`, `f.dateTime(ts)`, `f.number(n)`, `f.percent(x)`, `f.relative(-2, 'hour')`, `f.dateWith(ts, options)`. Do not hardcode `'es-ES'`.
* Key conventions: English, hierarchical, descriptive, camelCase segments: `auth.login.submit`, `nav.items.home`, `settings-appearance.defaults.menu.title`. Name by *what it is* (`title`, `submit`, `aria`, `empty`, `error.network`), not by its wording. `aria-label`s, `title`s, `alt`s, placeholders and error messages are texts too.
* Tests run in English. Text assertions use the English strings. To test Spanish: `await setTestLanguage('es')` from `test/i18n-helpers.ts` before `render`.

### Server (`apps/server/src/i18n`)

```ts
import { t } from '../i18n/index.js';

t('alerts.disk.full', { name: 'sda', pct: 93 });   // "{name} is {pct}% full"  (single braces)
t('docker.containers', { count: 3 });              // docker.containers_one / docker.containers_other
t('alerts.disk.full', { name: 'sda' }, 'es');      // explicit language (rarely needed)
```

Signature: `t(key: MessageKey, params?: Record<string, string | number>, lang?: Language): string`. The active language is a process-wide value: `setLanguage()` is called when the app is built (`buildApp`) and whenever `language` is saved in `PUT /admin/settings`; `getLanguage()` reads it. So `t()` needs no `db` and no dependency passing. Missing key in the language falls back to English, then to the key itself.

Catalogs are typed objects, one pair of files per area: `locales/<area>.en.ts` and `locales/<area>.es.ts` (areas today: alerts, activity, notifications, ai, rules, errors, docker, media), flat dot-separated keys; the Spanish file is typed `Catalog<typeof en>` so the compiler rejects missing/extra keys. Aggregated in `locales/en.ts` / `locales/es.ts` (one line per area). `test/i18n.test.ts` checks same keys, no empty values and same `{placeholders}`.

### Adding a language

1. Add its code to `LANGUAGES` in `packages/shared/src/schemas.ts`.
2. Web: add `INTL_LOCALE` and `LANGUAGE_NAMES` entries in `src/i18n/index.ts` (the name in its own language), and a `src/locales/<code>/` folder with a JSON per namespace.
3. Server: add `locales/<area>.<code>.ts` for every area, register it in a new `locales/<code>.ts` and in `CATALOGS` (`i18n/index.ts`).
4. Run the tests: the parity tests tell you what is missing.

### Parity test

`apps/web/test/i18n-locales.test.ts` fails if, for any namespace, `en` and `es` differ in keys (plural suffixes included), contain empty values, or use different `{{placeholders}}`. `apps/server/test/i18n.test.ts` does the same for the server catalogs. Always add both languages in the same commit.

### Rules

* **Never concatenate sentence fragments** (`t('a') + name + t('b')`): word order differs between languages. Use one key with a placeholder.
* **Never split plurals by hand**; use `_one` / `_other`.
* **Do not translate identifiers**: ids, enum values, route paths, setting keys, API error codes, and **rules-engine event ids / trigger and action types** stay as they are. Only the visible label gets a translation key.
* Do not put names of devices, containers or users in the catalogs: those come from Home Assistant or Settings.
* `packages/shared`: it must not contain visible text. If shared code produces text for display today (labels, rule descriptions in `rules-yaml.ts` / schemas), return a **key and parameters** (`{ key: 'rules.trigger.time', params: { at } }`) and let the consumer translate it (web with `t`, server with `server/i18n`). Those will be migrated area by area; do not add new visible text there.
* Code comments, test titles and documentation are written in English.

## Database migrations

Edit `apps/server/src/db/schema.ts` and generate the migration **only** with:

```bash
cd apps/server && npx drizzle-kit generate
```

Do not write or edit by hand the SQL files or the `meta/*.json` files in `apps/server/drizzle`.

## Pull requests

1. Create a branch from `main`.
2. Make sure `npm run build` and `npm test` pass.
3. Describe what changes and why. For vulnerabilities, follow [SECURITY.md](SECURITY.md) instead of opening a public PR.
