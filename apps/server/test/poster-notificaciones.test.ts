import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AutomationRule, RuleAction } from '@vigiarr/shared';
import { RuleActionSchema } from '@vigiarr/shared';
import { makeApp } from './helpers.js';
import { runRuleAction } from '../src/rules/actions.js';
import { evaluateRules } from '../src/rules/evaluator.js';
import { saveRule } from '../src/rules/store.js';
import { ruleProblems } from '../src/rules/support.js';
import { mediaExtraVars } from '../src/rules/labels.js';
import { testRule } from '../src/rules/test-run.js';
import { defaultTemplates } from '../src/rules/templates.js';
import { saveNotificationSettings } from '../src/notifications/store.js';
import { listAudit } from '../src/audit/log.js';
import { fetchPoster, POSTER_MAX_BYTES } from '../src/botones/photo.js';

/** The key carried by the poster URL: it must not appear in ANYTHING that leaves the server. */
const KEY = 'CLAVE-SECRETA-9f3a';
const POSTER = `https://jelly.example/Items/42/Images/Primary?fillWidth=400&api_key=${KEY}`;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);

interface Call { url: string; method: string; headers: Record<string, string>; body: any; form?: FormData }

type PosterReply = (url: string, init: any) => Response | Promise<Response>;
const image = (type = 'image/png', body: Buffer = PNG) => new Response(new Uint8Array(body), { status: 200, headers: { 'content-type': type } });

async function setup(poster: PosterReply = () => image(), opts: { mediaService?: unknown } = {}) {
  const calls: Call[] = [];
  const posterCalls: Array<{ url: string; init: any }> = [];
  const notificationsFetch = (async (url: string, init: any = {}) => {
    const form = init.body instanceof FormData ? init.body : undefined;
    const body = form ? undefined : typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    calls.push({ url, method: init.method ?? 'GET', headers: init.headers ?? {}, body, form });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 7, chat: { id: 1 } } }));
  }) as unknown as typeof fetch;
  const posterFetch = (async (url: string, init: any) => {
    posterCalls.push({ url, init });
    return poster(url, init);
  }) as unknown as typeof fetch;
  const { deps } = await makeApp({ notificationsFetch, posterFetch, clock: () => 1_700_000_000_000, ...(opts.mediaService ? { mediaService: opts.mediaService as never } : {}) });
  deps.config.dataDir = mkdtempSync(join(tmpdir(), 'vigiarr-poster-'));
  deps.config.publicUrl = 'https://vig.example';
  deps.alertsRealtime?.stop();
  saveNotificationSettings(deps.db, {
    telegram: { enabled: true, botToken: 'tok', chatId: '1', minLevel: 'grave' },
    ntfy: { enabled: true, url: 'https://ntfy.example', topic: 'avisos', minLevel: 'grave' },
  } as never, deps.config.secretKey);
  const ctx = { ruleId: 'peli', ruleName: 'Película nueva', vars: { title: 'Dune', enlace: 'https://jelly.example/web/#/details?id=42' }, casa: null, media: { poster: POSTER } };
  const tg = (extra: object = {}): RuleAction => ({ type: 'telegram', telegram: { message: '🎬 {{title}}', poster: true, ...extra } });
  const everything = () => JSON.stringify([calls.map((c) => ({ ...c, form: c.form ? [...c.form.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : `[${(v as File).type}]`]) : undefined })), listAudit(deps.db, { limit: 200 })]);
  return { deps, calls, posterCalls, ctx, tg, everything, run: (a: RuleAction, c: object = {}) => runRuleAction(deps, a, { ...ctx, ...c }) };
}
const sent = (calls: Call[], method: string) => calls.filter((c) => c.url.endsWith(`/${method}`));
const skipped = (s: Awaited<ReturnType<typeof setup>>) => listAudit(s.deps.db, { limit: 50 }).filter((a) => a.action === 'rule.poster_skipped');

describe('Movie or series poster in notifications', () => {
  it('Telegram: downloads it on the server and uploads the bytes with sendPhoto; the key appears nowhere', async () => {
    const s = await setup();
    expect(await s.run(s.tg())).toBe(true);
    expect(s.posterCalls).toHaveLength(1);
    expect(s.posterCalls[0].url).toBe(POSTER); // the server does use it to download
    expect(s.posterCalls[0].init.redirect).toBe('manual');
    const photo = sent(s.calls, 'sendPhoto');
    expect(photo).toHaveLength(1);
    const f = photo[0].form!;
    expect(f.get('caption')).toBe('🎬 Dune');
    const blob = f.get('photo') as File;
    expect(blob.type).toBe('image/png');
    expect(Buffer.from(await blob.arrayBuffer()).equals(PNG)).toBe(true);
    expect(s.everything()).not.toContain(KEY);
    expect(s.everything()).not.toContain('jelly.example/Items');
  });

  it('ntfy: goes as an attachment (PUT with the image)', async () => {
    const s = await setup();
    expect(await s.run({ type: 'ntfy', ntfy: { message: '🎬 {{title}}', poster: true } })).toBe(true);
    const put = s.calls.find((c) => c.method === 'PUT')!;
    expect(put.url).toBe('https://ntfy.example/avisos');
    expect(put.headers['Content-Type']).toBe('image/png');
    expect(Buffer.from(put.body as Uint8Array).equals(PNG)).toBe(true);
    expect(s.everything()).not.toContain(KEY);
  });

  it('Alert: saves the poster in alert-photos', async () => {
    const s = await setup();
    await s.run({ type: 'alert', alert: { level: 'info', title: 'Dune', detail: 'x', poster: true } }, { alertId: 'rule:event:peli:42' });
    const dir = join(s.deps.config.dataDir, 'alert-photos');
    expect(existsSync(dir)).toBe(true);
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(readFileSync(join(dir, files[0])).equals(PNG)).toBe(true);
    expect(s.everything()).not.toContain(KEY);
  });

  const fallos: Array<[string, PosterReply]> = [
    ['la descarga da error', () => new Response('no', { status: 404 })],
    ['la red falla (el error lleva la URL)', (u) => { throw new Error(`fetch failed ${u}`); }],
    ['no es una imagen', () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } })],
    ['pesa demasiado (content-length)', () => new Response(new Uint8Array(10), { status: 200, headers: { 'content-type': 'image/jpeg', 'content-length': String(POSTER_MAX_BYTES + 1) } })],
    ['pesa demasiado (sin content-length)', () => image('image/jpeg', Buffer.alloc(POSTER_MAX_BYTES + 10))],
    ['redirige a otro servidor', () => new Response(null, { status: 302, headers: { location: 'https://otro.example/p.png' } })],
    ['viene vacío', () => image('image/png', Buffer.alloc(0))],
  ];
  for (const [nombre, reply] of fallos) {
    it(`if ${nombre}, the message goes out anyway without a poster and is logged without the URL`, async () => {
      const s = await setup(reply);
      expect(await s.run(s.tg())).toBe(true);
      expect(sent(s.calls, 'sendPhoto')).toHaveLength(0);
      expect(sent(s.calls, 'sendMessage')[0].body.text).toBe('🎬 Dune');
      expect(skipped(s)).toHaveLength(1);
      expect(s.everything()).not.toContain(KEY);
    });
  }

  it('follows a redirect within the same server, but not to another', async () => {
    let n = 0;
    const r = await fetchPoster({ posterFetch: (async () => (n++ === 0 ? new Response(null, { status: 301, headers: { location: '/otra/ruta.png' } }) : image())) as never }, POSTER);
    expect(r.ok).toBe(true);
    const bad = await fetchPoster({ posterFetch: (async () => new Response(null, { status: 301, headers: { location: 'http://127.0.0.1/x.png' } })) as never }, POSTER);
    expect(bad).toEqual({ ok: false, reason: 'the poster redirects to another server' });
  });

  it('http(s) only', async () => {
    const f = vi.fn();
    for (const u of ['file:///etc/passwd', 'ftp://x/y.png', 'javascript:1', '', undefined]) {
      expect((await fetchPoster({ posterFetch: f as never }, u)).ok).toBe(false);
    }
    expect(f).not.toHaveBeenCalled();
  });

  it('a poster that does not respond in 5 s is considered failed (with a fake clock, after waiting for the request)', async () => {
    const s = await setup(() => new Promise<Response>(() => undefined));
    vi.useFakeTimers();
    try {
      const p = s.run(s.tg());
      await vi.waitFor(() => expect(s.posterCalls).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(5_001);
      expect(await p).toBe(true);
      expect(sent(s.calls, 'sendPhoto')).toHaveLength(0);
      expect(sent(s.calls, 'sendMessage')).toHaveLength(1);
      expect(s.everything()).not.toContain(KEY);
    } finally {
      vi.useRealTimers();
    }
  });

  it('without a title with poster (trigger without media) the message goes out without an image and without an error', async () => {
    const s = await setup();
    expect(await s.run(s.tg(), { media: undefined })).toBe(true);
    expect(s.posterCalls).toHaveLength(0);
    expect(sent(s.calls, 'sendPhoto')).toHaveLength(0);
    expect(skipped(s)).toHaveLength(1);
  });

  it('with a real rule: the premiere reaches the action with its poster, and the synopsis, rating and link reach the texts', async () => {
    const s = await setup();
    const rule: AutomationRule = {
      id: 'peli', name: 'Peli', description: '', category: 'media', enabled: true, cooldownMinutes: 0, conditions: [], triggerCount: 0, createdAt: 0, updatedAt: 0,
      triggers: [{ domain: 'media', event: 'jellyfin_item_added', mediaSource: 'jellyfin', mediaType: 'all' }],
      actions: [{ type: 'telegram', telegram: { message: '{{title}}|{{sinopsis}}|{{nota}}|{{enlace}}', poster: true, buttons: [{ label: 'Ver', do: { kind: 'link', url: '{{enlace}}' } }] } }],
    };
    saveRule(s.deps.db, rule);
    await evaluateRules(s.deps, { overview: { recentlyAdded: [] } as never });
    const item = { id: 'jellyfin-42', title: 'Dune', year: 2021, type: 'movie', mediaSource: 'jellyfin', poster: POSTER, rating: 8.04, overview: 'Un joven.', webUrl: 'https://jelly.example/web/#!/details?id=42' };
    await evaluateRules(s.deps, { overview: { recentlyAdded: [item] } as never });
    const f = sent(s.calls, 'sendPhoto')[0].form!;
    expect(f.get('caption')).toBe('Dune|Un joven.|8.0|https://jelly.example/web/#!/details?id=42');
    expect(JSON.parse(f.get('reply_markup') as string).inline_keyboard[0][0]).toEqual({ text: 'Ver', url: 'https://jelly.example/web/#!/details?id=42' });
    expect(s.everything()).not.toContain(KEY);
  });

  it('the link button with an empty or non-http(s) {{enlace}} is omitted (it does not fall back to the Vigiarr address)', async () => {
    const s = await setup();
    const btn = [{ label: 'Ver', do: { kind: 'link' as const, url: '{{enlace}}' } }];
    await s.run(s.tg({ buttons: btn }), { vars: { title: 'Dune', enlace: '' } });
    await s.run(s.tg({ buttons: btn }), { vars: { title: 'Dune', enlace: 'javascript:alert(1)' } });
    await s.run(s.tg({ buttons: [{ label: 'Vigiarr', do: { kind: 'link' as const, url: '' } }] }), { vars: { title: 'Dune' } });
    const kbs = sent(s.calls, 'sendPhoto').map((c) => JSON.parse(c.form!.get('reply_markup') as string ?? 'null'));
    expect(kbs[0]?.inline_keyboard ?? []).toEqual([]);
    expect(kbs[1]?.inline_keyboard ?? []).toEqual([]);
    expect(kbs[2].inline_keyboard[0][0].url).toBe('https://vig.example'); // empty on purpose = Vigiarr
    // ntfy too
    await s.run({ type: 'ntfy', ntfy: { message: 'x', buttons: btn } }, { vars: { enlace: '' } });
    expect(s.calls.at(-1)!.body.actions).toBeUndefined();
  });
});

describe('Variables {{sinopsis}}, {{nota}} and {{enlace}}', () => {
  it('trims the synopsis to 300 with "…", puts one decimal on the rating and picks the first link', () => {
    const v = mediaExtraVars({ overview: 'a'.repeat(400), rating: 7.46, jellyfinUrl: 'https://j/x', plexUrl: 'https://p/x' });
    expect(v.sinopsis).toHaveLength(300);
    expect(v.sinopsis.endsWith('…')).toBe(true);
    expect(v.nota).toBe('7.5');
    expect(v.enlace).toBe('https://j/x');
    expect(mediaExtraVars({ webUrl: 'https://w', jellyfinUrl: 'https://j' }).enlace).toBe('https://w');
    expect(mediaExtraVars({ plexUrl: 'https://p' }).enlace).toBe('https://p');
  });
  it('empty when there is no data; they never carry the poster', () => {
    expect(mediaExtraVars({ rating: 0 })).toEqual({ sinopsis: '', nota: '', enlace: '' });
    expect(Object.values(mediaExtraVars({ overview: 'x', rating: 1, webUrl: 'https://w', ...({ poster: POSTER } as object) })).join(' ')).not.toContain(KEY);
  });
});

describe('Validation', () => {
  const base = (action: RuleAction, trigger: AutomationRule['triggers'][number] = { domain: 'media', event: 'jellyfin_item_added' }): AutomationRule =>
    ({ id: 'r', name: 'R', description: '', category: 'media', enabled: true, cooldownMinutes: 0, conditions: [], triggerCount: 0, createdAt: 0, updatedAt: 0, triggers: [trigger], actions: [action] }) as AutomationRule;

  it('rejects camera and poster at once, in the three actions', () => {
    for (const a of [
      { type: 'telegram', telegram: { message: 'm', camera: 'camera.calle', poster: true } },
      { type: 'ntfy', ntfy: { message: 'm', camera: 'camera.calle', poster: true } },
      { type: 'alert', alert: { level: 'info', title: 't', detail: 'd', camera: 'camera.calle', poster: true } },
    ] as RuleAction[]) {
      expect(ruleProblems(base(a)).join(' ')).toContain('poster');
    }
  });
  it('the poster needs a Media trigger', () => {
    const a: RuleAction = { type: 'telegram', telegram: { message: 'm', poster: true } };
    expect(ruleProblems(base(a, { domain: 'schedule', event: 'interval', intervalSeconds: 60 }))).toEqual(['The poster can only be sent with a Media trigger (new movie or series).']);
    expect(ruleProblems(base(a))).toEqual([]);
    // mix: valid (the one without a title will go out without an image)
    const mix = base(a);
    mix.triggers.push({ domain: 'schedule', event: 'interval', intervalSeconds: 60 });
    expect(ruleProblems(mix)).toEqual([]);
  });
  it('rules saved with a camera are still valid', () => {
    expect(ruleProblems(base({ type: 'telegram', telegram: { message: 'm', camera: 'camera.calle' } }, { domain: 'schedule', event: 'interval', intervalSeconds: 60 }))).toEqual([]);
    expect(RuleActionSchema.parse({ type: 'telegram', telegram: { message: 'm', camera: 'camera.calle' } })).toMatchObject({ telegram: { camera: 'camera.calle' } });
    expect(RuleActionSchema.parse({ type: 'telegram', telegram: { message: 'm', poster: true } })).toMatchObject({ telegram: { poster: true } });
  });
});

describe('Template', () => {
  it('"New movie or series via Telegram" is valid and sends the poster with a button to the link', () => {
    const t = defaultTemplates().find((x) => x.id === 'tpl-media-poster-telegram')!;
    expect(t).toMatchObject({ category: 'media', enabled: false });
    expect(t.triggers[0]).toMatchObject({ domain: 'media', event: 'jellyfin_item_added' });
    expect(t.actions[0].telegram).toMatchObject({ poster: true, buttons: [{ label: 'Watch on Jellyfin', do: { kind: 'link', url: '{{enlace}}' } }] });
    expect(t.actions[0].telegram!.message).toContain('{{sinopsis}}');
    expect(ruleProblems(t as AutomationRule)).toEqual([]);
  });
});

describe('Test with poster', () => {
  const rule = (extra: object = {}): AutomationRule =>
    ({ id: 'p', name: 'Peli', description: '', category: 'media', enabled: true, cooldownMinutes: 0, conditions: [], triggerCount: 0, createdAt: 0, updatedAt: 0, triggers: [{ domain: 'media', event: 'jellyfin_item_added' }], actions: [{ type: 'telegram', telegram: { message: '{{title}} {{nota}}', poster: true, ...extra } }] }) as AutomationRule;
  const item = { id: 'jellyfin-1', title: 'Dune', year: 2021, type: 'movie', poster: POSTER, rating: 8, overview: 'x' };

  it('uses the most recent Media title and uploads its poster', async () => {
    const s = await setup(() => image(), { mediaService: { getOverview: async () => ({ recentlyAdded: [item, { ...item, id: 'b', title: 'Otra' }] }) } });
    const r = await testRule(s.deps, rule());
    expect(r[0].ok).toBe(true);
    expect(r[0].detail).toContain('the poster of "Dune"');
    const f = sent(s.calls, 'sendPhoto')[0].form!;
    expect(f.get('caption')).toBe('🧪 Test · Dune 8.0');
    expect(s.everything()).not.toContain(KEY);
    expect(JSON.stringify(r)).not.toContain(KEY);
  });
  it('without recent titles it sends without a poster and says so', async () => {
    const s = await setup(() => image(), { mediaService: { getOverview: async () => ({ recentlyAdded: [] }) } });
    const r = await testRule(s.deps, rule());
    expect(r[0].ok).toBe(true);
    expect(r[0].detail).toContain('no poster');
    expect(s.posterCalls).toHaveLength(0);
    expect(sent(s.calls, 'sendPhoto')).toHaveLength(0);
    expect(sent(s.calls, 'sendMessage')).toHaveLength(1);
  });
  it('if the poster does not download it says so without the URL', async () => {
    const s = await setup(() => new Response('', { status: 500 }), { mediaService: { getOverview: async () => ({ recentlyAdded: [item] }) } });
    const r = await testRule(s.deps, rule());
    expect(r[0].detail).toContain('no poster');
    expect(JSON.stringify(r)).not.toContain(KEY);
  });
});
