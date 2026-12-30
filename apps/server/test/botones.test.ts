import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, existsSync, readdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db/index.js';
import type { AutomationRule, RuleAction } from '@vigiarr/shared';
import { makeApp } from './helpers.js';
import { adminCookie, loginCookie, ADMIN_PASS, FAMILY_PASS } from './auth-helpers.js';
import { createUser } from '../src/users/repo.js';
import { runRuleAction } from '../src/rules/actions.js';
import { evaluateRules } from '../src/rules/evaluator.js';
import { saveRule } from '../src/rules/store.js';
import { saveNotificationSettings } from '../src/notifications/store.js';
import { createFakeHa } from '../src/casa/fake-ha.js';
import { casaState } from '../src/casa/service.js';
import { pressButton } from '../src/botones/press.js';
import { buttonToken, claim, getButton, registerGroup } from '../src/botones/store.js';
import { pollOnce } from '../src/botones/telegram.js';
import { startButtons, sweepButtons } from '../src/botones/service.js';
import { sweepPhotos, takePhoto } from '../src/botones/photo.js';
import { listAudit } from '../src/audit/log.js';
import { notificationButtons } from '../src/db/schema.js';
import fixture from './fixtures/ha-2026-10-16.json' with { type: 'json' };

const GARAJE = 'cover.puerta_garaje';
const abrir = { kind: 'casa', entityId: GARAJE, action: 'open' } as const;
const cerrar = { kind: 'casa', entityId: GARAJE, action: 'close' } as const;
const nada = { kind: 'dismiss' } as const;

interface Call { url: string; method: string; headers: Record<string, string>; body: any; form?: FormData }

async function setup(opts: { cameraFails?: boolean; publicUrl?: string | null; updates?: unknown[]; getUpdatesStatus?: number } = {}) {
  let now = 1_700_000_000_000;
  const ha = createFakeHa(fixture);
  if (opts.cameraFails) ha.cameraSnapshot = async () => { throw new Error('ha_http_500'); };
  const calls: Call[] = [];
  let msgId = 100;
  const notificationsFetch = (async (url: string, init: any = {}) => {
    const form = init.body instanceof FormData ? init.body : undefined;
    const body = form ? undefined : typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    calls.push({ url, method: init.method ?? 'GET', headers: init.headers ?? {}, body, form });
    if (url.endsWith('/getUpdates')) {
      if (opts.getUpdatesStatus) return new Response(JSON.stringify({ ok: false, description: 'Conflict' }), { status: opts.getUpdatesStatus });
      const result = opts.updates ?? [];
      opts.updates = [];
      return new Response(JSON.stringify({ ok: true, result }));
    }
    if (url.includes('api.telegram.org')) return new Response(JSON.stringify({ ok: true, result: { message_id: ++msgId, chat: { id: 1 } } }));
    return new Response('{}');
  }) as unknown as typeof fetch;
  const dataDir = mkdtempSync(join(tmpdir(), 'vigiarr-botones-'));
  const { app, deps } = await makeApp({ ha, clock: () => now, notificationsFetch });
  deps.config.dataDir = dataDir;
  if (opts.publicUrl !== null) deps.config.publicUrl = opts.publicUrl ?? 'https://vig.example';
  deps.alertsRealtime?.stop();
  saveNotificationSettings(deps.db, {
    telegram: { enabled: true, botToken: 'tok', chatId: '1', casaChatId: '2', minLevel: 'grave' },
    ntfy: { enabled: true, url: 'https://ntfy.example', topic: 'avisos', casaTopic: 'casa', minLevel: 'grave' },
  } as never, deps.config.secretKey);
  const ctx = { ruleId: 'timbre', ruleName: 'Llaman a la puerta', vars: { hora: '18:02' }, casa: casaState(deps) };
  const run = (a: RuleAction) => runRuleAction(deps, a, ctx);
  const tg = (extra: object = {}): RuleAction => ({ type: 'telegram', telegram: { message: '🔔 Llaman ({{hora}})', ...extra } });
  return { app, deps, ha, calls, run, tg, ctx, tick: (ms: number) => (now += ms), now: () => now, dataDir, updates: (u: unknown[]) => (opts.updates = u) };
}
type S = Awaited<ReturnType<typeof setup>>;

const rows = (s: S) => s.deps.db.select().from(notificationButtons).all();
const sent = (s: S, method: string) => s.calls.filter((c) => c.url.endsWith(`/${method}`));
const press = (s: S, id: string, name = 'Carlos', channel: 'telegram' | 'ntfy' | 'alert' = 'telegram') => pressButton(s.deps, id, { name, channel });
const cb = (id: string, chat: number | string, name = 'Carlos', n = 1) => ({ update_id: n, callback_query: { id: `q${n}`, data: id, from: { first_name: name }, message: { message_id: 101, chat: { id: chat } } } });

describe('Telegram buttons', () => {
  it('sends the camera photo (sendPhoto with the bytes) with the caption message and the buttons', async () => {
    const s = await setup();
    const ok = await s.run(s.tg({ camera: 'camera.calle', buttons: [{ label: 'Abrir puerta', do: abrir }, { label: 'Cancelar', do: nada }] }));
    expect(ok).toBe(true);
    const photo = sent(s, 'sendPhoto');
    expect(photo).toHaveLength(1);
    const f = photo[0].form!;
    expect(f.get('chat_id')).toBe('1');
    expect(f.get('caption')).toBe('🔔 Llaman (18:02)');
    expect(f.get('photo')).toBeInstanceOf(Blob);
    const kb = JSON.parse(f.get('reply_markup') as string).inline_keyboard.flat();
    expect(kb.map((b: any) => b.text)).toEqual(['Abrir puerta', 'Cancelar']);
    const r = rows(s);
    expect(r).toHaveLength(2);
    expect(kb.map((b: any) => b.callback_data)).toEqual(r.map((x) => x.id));
    expect(r.every((x) => x.state === 'pending' && x.messageId === 101 && x.chatId === '1')).toBe(true);
    expect(r[0].expiresAt - r[0].createdAt).toBe(10 * 60_000);
  });

  it('if the camera fails, the message goes out anyway without a photo', async () => {
    const s = await setup({ cameraFails: true });
    await s.run(s.tg({ camera: 'camera.calle', buttons: [{ label: 'Cancelar', do: nada }] }));
    expect(sent(s, 'sendPhoto')).toHaveLength(0);
    expect(sent(s, 'sendMessage')).toHaveLength(1);
    expect(sent(s, 'sendMessage')[0].body.text).toBe('🔔 Llaman (18:02)');
    expect(sent(s, 'sendMessage')[0].body.reply_markup.inline_keyboard[0][0].text).toBe('Cancelar');
  });

  it('a camera that takes more than 5 s is considered failed', async () => {
    const s = await setup();
    s.ha.cameraSnapshot = () => new Promise(() => undefined);
    vi.useFakeTimers();
    try {
      const p = takePhoto(s.deps, 'camera.calle');
      await vi.advanceTimersByTimeAsync(5_001);
      expect(await p).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('single use: two simultaneous presses, only the first counts; the second sees "Already done by X"', async () => {
    const s = await setup();
    await s.run(s.tg({ buttons: [{ label: 'Abrir', do: abrir }] }));
    const id = rows(s)[0].id;
    const [a, b] = await Promise.all([press(s, id, 'Carlos'), press(s, id, 'Lucía')]);
    expect([a.kind, b.kind].sort()).toEqual(['already', 'done']);
    const loser = a.kind === 'already' ? a : (b as typeof a);
    expect(loser.kind === 'already' && loser.by).toBe(a.kind === 'done' ? 'Carlos' : 'Lucía');
    expect(s.ha.snapshot().states[GARAJE].state).not.toBe('closed'); // it opened (once)
    expect(listAudit(s.deps.db, { limit: 50 }).filter((x) => x.action === 'rule.button' && x.target === `casa:${GARAJE}`)).toHaveLength(1);
  });

  it('when one is pressed, the other buttons in the message are disabled', async () => {
    const s = await setup();
    await s.run(s.tg({ buttons: [{ label: 'Abrir', do: abrir }, { label: 'Cancelar', do: nada }] }));
    const [b1, b2] = rows(s);
    expect((await press(s, b1.id)).kind).toBe('done');
    expect(getButton(s.deps.db, b2.id)!.state).toBe('cancelled');
    const o = await press(s, b2.id, 'Lucía');
    expect(o).toMatchObject({ kind: 'already', by: 'Carlos' });
  });

  it('two different buttons of the same message at once: only one acts', async () => {
    const s = await setup();
    await s.run(s.tg({ buttons: [{ label: 'Abrir', do: abrir }, { label: 'Cerrar', do: cerrar }] }));
    const [b1, b2] = rows(s);
    const r = await Promise.all([press(s, b1.id, 'A'), press(s, b2.id, 'B')]);
    expect(r.filter((x) => x.kind === 'done')).toHaveLength(1);
    expect(r.filter((x) => x.kind === 'already')).toHaveLength(1);
  });

  it('a press edits the message and leaves "✅ Opened by Carlos at HH:MM"; Activity and audit record it', async () => {
    const s = await setup();
    await s.run(s.tg({ camera: 'camera.calle', buttons: [{ label: 'Abrir puerta', do: abrir }, { label: 'Cancelar', do: nada }] }));
    const [b1] = rows(s);
    s.updates([cb(b1.id, 1, 'Carlos')]);
    expect(await pollOnce(s.deps, 0)).toBe('ok');
    expect(sent(s, 'answerCallbackQuery')).toHaveLength(1);
    const edit = sent(s, 'editMessageCaption'); // the message carried a photo
    expect(edit).toHaveLength(1);
    expect(edit[0].body.caption).toMatch(/^🔔 Llaman \(18:02\)\n✅ Opened by Carlos at \d\d:\d\d$/);
    expect(edit[0].body.reply_markup).toEqual({ inline_keyboard: [] });
    const d = getButton(s.deps.db, b1.id)!;
    expect(d.state).toBe('done');
    expect(d.pressedBy).toBe('Carlos');
    const act = s.deps.db.$client.prepare("select by, details from activity_runs where target like 'casa:%'").all() as { by: string; details: string }[];
    expect(act).toHaveLength(1);
    expect(act[0].by).toBe('Carlos');
    expect(JSON.parse(act[0].details)).toMatchObject({ boton: 'Abrir puerta', canal: 'Telegram', regla: 'Llaman a la puerta' });
    const audit = listAudit(s.deps.db, { limit: 50 }).find((x) => x.action === 'rule.button');
    expect(audit?.details).toMatchObject({ rule: 'timbre', boton: 'Abrir puerta', canal: 'telegram', by: 'Carlos' });
    // the offset is saved: the next poll asks for the next one
    await pollOnce(s.deps, 0);
    expect(sent(s, 'getUpdates').at(-1)!.body.offset).toBe(2);
  });

  it('then: after pressing, the new button appears (single use, with a new expiry) and the message keeps what was done', async () => {
    const s = await setup();
    await s.run(s.tg({ buttonTtlMinutes: 5, buttons: [{ label: 'Abrir', do: abrir, then: { label: 'Cerrar', do: cerrar } }] }));
    const [b1] = rows(s);
    s.updates([cb(b1.id, 1, 'Carlos')]);
    await pollOnce(s.deps, 0);
    const all = rows(s);
    expect(all).toHaveLength(2);
    const next = all.find((r) => r.label === 'Cerrar')!;
    expect(next).toMatchObject({ state: 'pending', messageId: 101, chatId: '1' });
    expect(next.groupId).not.toBe(b1.groupId);
    const edit = sent(s, 'editMessageText')[0].body;
    expect(edit.reply_markup.inline_keyboard).toEqual([[{ text: 'Cerrar', callback_data: next.id }]]);
    expect(edit.text).toContain('✅ Opened by Carlos');
    // new expiry counted from the press
    s.tick(60_000);
    s.updates([cb(next.id, 1, 'Lucía', 2)]);
    await pollOnce(s.deps, 0);
    expect(sent(s, 'editMessageText').at(-1)!.body.text).toMatch(/Opened by Carlos.*\n✅ Closed by Lucía/s);
    expect(sent(s, 'editMessageText').at(-1)!.body.reply_markup).toEqual({ inline_keyboard: [] });
    expect(await press(s, next.id, 'Carlos')).toMatchObject({ kind: 'already', by: 'Lucía' });
  });

  it('if the action fails, the message says "Could not …: reason" and the button stays available to retry', async () => {
    const s = await setup();
    await s.run(s.tg({ buttons: [{ label: 'Abrir', do: abrir }, { label: 'Cancelar', do: nada }] }));
    const [b1, b2] = rows(s);
    const real = s.ha.callService;
    s.ha.callService = async () => { throw new Error('boom'); };
    s.updates([cb(b1.id, 1)]);
    await pollOnce(s.deps, 0);
    const edit = sent(s, 'editMessageText')[0].body;
    expect(edit.text).toContain('❌ Could not open: Home Assistant did not respond');
    expect(edit.reply_markup.inline_keyboard.flat().map((b: any) => b.text)).toEqual(['Abrir', 'Cancelar']);
    expect(getButton(s.deps.db, b1.id)!.state).toBe('failed');
    expect(getButton(s.deps.db, b2.id)!.state).toBe('pending');
    // retry
    s.ha.callService = real;
    expect((await press(s, b1.id)).kind).toBe('done');
    expect(getButton(s.deps.db, b1.id)!.state).toBe('done');
  });

  it('only the chats configured in Settings count: the rest get "Not authorized" and nothing happens', async () => {
    const s = await setup();
    await s.run(s.tg({ buttons: [{ label: 'Abrir', do: abrir }] }));
    const [b1] = rows(s);
    s.updates([cb(b1.id, 999, 'Intruso')]);
    await pollOnce(s.deps, 0);
    const ans = sent(s, 'answerCallbackQuery');
    expect(ans).toHaveLength(1);
    expect(ans[0].body).toMatchObject({ text: 'Not authorized' });
    expect(getButton(s.deps.db, b1.id)!.state).toBe('pending');
    expect(sent(s, 'editMessageText')).toHaveLength(0);
    // the Home chat is also valid for its own messages, not for those of another chat
    s.updates([cb(b1.id, 2, 'Otro', 2)]);
    await pollOnce(s.deps, 0);
    expect(getButton(s.deps.db, b1.id)!.state).toBe('pending');
  });

  it('a chat that is not in Settings gets no buttons (it is sent without them and that is logged)', async () => {
    const s = await setup();
    await s.run(s.tg({ chatId: '555', buttons: [{ label: 'Abrir', do: abrir }] }));
    expect(rows(s)).toHaveLength(0);
    expect(sent(s, 'sendMessage')[0].body.reply_markup).toBeUndefined();
    expect(listAudit(s.deps.db, { limit: 10 }).some((x) => x.action === 'rule.buttons_skipped')).toBe(true);
  });

  it('getUpdates with 409: stops polling, alerts once and retries after a while', async () => {
    const s = await setup({ getUpdatesStatus: 409 });
    expect(await pollOnce(s.deps, 0)).toBe('conflict');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const stop = startButtons(s.deps, { enabled: true });
    try {
      await s.run(s.tg({ buttons: [{ label: 'Abrir', do: abrir }] })); // starts the polling
      await vi.advanceTimersByTimeAsync(10);
      const polls = () => sent(s, 'getUpdates').length;
      const first = polls();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(polls()).toBe(first); // no more polling
      expect(warn.mock.calls.filter((c) => String(c[0]).includes('Another program is using the Telegram bot'))).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(polls()).toBeGreaterThan(first); // retries
      expect(warn.mock.calls.filter((c) => String(c[0]).includes('Another program is using the Telegram bot'))).toHaveLength(1);
    } finally {
      stop();
      vi.useRealTimers();
      warn.mockRestore();
    }
  });
});

describe('Link buttons', () => {
  const link = { kind: 'link', url: 'https://a.example/{{hora}}' } as const;
  it('Telegram: URL button in the keyboard, without going through callback or the table', async () => {
    const s = await setup();
    await s.run(s.tg({ buttons: [{ label: 'Abrir puerta', do: abrir }, { label: 'Ver', do: link }, { label: 'Vigiarr', do: { kind: 'link', url: '' } }] }));
    const kb = sent(s, 'sendMessage')[0].body.reply_markup.inline_keyboard.flat();
    expect(kb).toEqual([
      { text: 'Abrir puerta', callback_data: rows(s)[0].id },
      { text: 'Ver', url: 'https://a.example/18:02' },
      { text: 'Vigiarr', url: 'https://vig.example' },
    ]);
    expect(rows(s)).toHaveLength(1);
  });
  it('links only: no rows or polling; without a public URL the empty link is omitted', async () => {
    const s = await setup({ publicUrl: null });
    await s.run(s.tg({ buttons: [{ label: 'Vigiarr', do: { kind: 'link', url: '' } }, { label: 'Ver', do: link }] }));
    expect(rows(s)).toHaveLength(0);
    expect(sent(s, 'sendMessage')[0].body.reply_markup.inline_keyboard.flat()).toEqual([{ text: 'Ver', url: 'https://a.example/18:02' }]);
  });
  it('after pressing a button, the link stays in the keyboard', async () => {
    const s = await setup();
    await s.run(s.tg({ buttons: [{ label: 'Abrir', do: abrir, then: { label: 'Cerrar', do: cerrar } }, { label: 'Ver', do: link }] }));
    s.updates([cb(rows(s)[0].id, 1)]);
    await pollOnce(s.deps, 0);
    const kb = sent(s, 'editMessageText')[0].body.reply_markup.inline_keyboard.flat();
    expect(kb.map((b: any) => b.text)).toEqual(['Cerrar', 'Ver']);
  });
  it('ntfy: view action', async () => {
    const s = await setup();
    await s.run({ type: 'ntfy', ntfy: { message: 'hola', buttons: [{ label: 'Ver', do: link }] } });
    expect(s.calls[0].body.actions).toEqual([{ action: 'view', label: 'Ver', url: 'https://a.example/18:02' }]);
    expect(rows(s)).toHaveLength(0);
    await s.run({ type: 'ntfy', ntfy: { message: 'hola', camera: 'camera.calle', buttons: [{ label: 'Ver', do: link }] } });
    expect(s.calls.find((c) => c.method === 'PUT')!.headers['X-Actions']).toBe("view, 'Ver', https://a.example/18:02");
  });
  it('Alert: the alert carries the link, which does not expire', async () => {
    const s = await setup();
    saveRule(s.deps.db, { id: 'r', name: 'R', description: '', category: 'casa', enabled: true, cooldownMinutes: 0, conditions: [], triggerCount: 0, createdAt: 0, updatedAt: 0, triggers: [{ domain: 'schedule', event: 'interval', intervalSeconds: 3600 }], actions: [{ type: 'alert', alert: { level: 'aviso', title: 'Hola', detail: 'x', buttonTtlMinutes: 1, buttons: [{ label: 'Ver', do: { kind: 'link', url: 'https://a.example/x' } }] } }] } as AutomationRule);
    const a = (await evaluateRules(s.deps)).find((x) => x.title === 'Hola')!;
    expect(a.links).toEqual([{ label: 'Ver', url: 'https://a.example/x' }]);
    expect(a.buttons).toBeUndefined();
    s.tick(10 * 60_000);
    await sweepButtons(s.deps);
    expect((await evaluateRules(s.deps)).find((x) => x.title === 'Hola')!.links).toHaveLength(1);
  });
});

describe('Expiry', () => {
  it('after the time passes, the sweep marks expired and removes the buttons from the message with the time', async () => {
    const s = await setup();
    await s.run(s.tg({ buttonTtlMinutes: 5, buttons: [{ label: 'Abrir', do: abrir }, { label: 'Cancelar', do: nada }] }));
    s.tick(4 * 60_000);
    expect(await sweepButtons(s.deps)).toBe(0);
    s.tick(2 * 60_000);
    expect(await sweepButtons(s.deps)).toBe(1);
    expect(rows(s).every((r) => r.state === 'expired')).toBe(true);
    const edit = sent(s, 'editMessageText')[0].body;
    expect(edit.text).toMatch(/⏱ The buttons expired at \d\d:\d\d$/);
    expect(edit.reply_markup).toEqual({ inline_keyboard: [] });
    expect(await sweepButtons(s.deps)).toBe(0); // does not repeat
    const o = await press(s, rows(s)[0].id);
    expect(o.kind).toBe('expired');
  });

  it('pressing an expired button (even if the sweep has not run) does nothing', async () => {
    const s = await setup();
    await s.run(s.tg({ buttonTtlMinutes: 1, buttons: [{ label: 'Abrir', do: abrir }] }));
    s.tick(61_000);
    expect((await press(s, rows(s)[0].id)).kind).toBe('expired');
    expect(s.ha.snapshot().states[GARAJE].state).toBe('closed');
  });
});

describe('ntfy buttons', () => {
  it('with photo: PUT to the topic with the image as body and the headers (Filename, X-Message, X-Actions with signed link)', async () => {
    const s = await setup();
    await s.run({ type: 'ntfy', ntfy: { title: 'Timbre', message: 'Alguien llama {{hora}}', priority: 'high', tags: ['bell'], click: 'https://x.example', icon: 'https://x.example/i.png', markdown: true, camera: 'camera.calle', buttons: [{ label: 'Abrir puerta', do: abrir }, { label: 'Cancelar', do: nada }] } });
    const put = s.calls.find((c) => c.method === 'PUT')!;
    expect(put.url).toBe('https://ntfy.example/avisos');
    expect(put.headers).toMatchObject({ Filename: 'camara.jpg', 'X-Message': 'Alguien llama 18:02', 'X-Title': 'Timbre', 'X-Priority': '4', 'X-Tags': 'bell', 'X-Click': 'https://x.example', 'X-Icon': 'https://x.example/i.png', 'X-Markdown': 'yes' });
    const [b1] = rows(s);
    expect(put.headers['X-Actions']).toContain(`http, 'Abrir puerta', https://vig.example/api/hooks/boton/${b1.id}?t=${buttonToken(s.deps.config.secretKey, b1.id)}, method=POST, clear=true`);
    expect(rows(s)).toHaveLength(2);
  });

  it('without photo: JSON with http POST and clear actions', async () => {
    const s = await setup();
    await s.run({ type: 'ntfy', ntfy: { message: 'hola', buttons: [{ label: 'Abrir', do: abrir }] } });
    const post = s.calls.find((c) => c.url === 'https://ntfy.example')!;
    expect(post.body.actions).toEqual([{ action: 'http', label: 'Abrir', url: expect.stringMatching(/^https:\/\/vig\.example\/api\/hooks\/boton\/.+\?t=.+/), method: 'POST', clear: true }]);
  });

  it('without VIGIARR_PUBLIC_URL: sent without buttons and the reason is logged', async () => {
    const s = await setup({ publicUrl: null });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await s.run({ type: 'ntfy', ntfy: { message: 'hola', buttons: [{ label: 'Abrir', do: abrir }] } });
    warn.mockRestore();
    expect(s.calls[0].body.actions).toBeUndefined();
    expect(rows(s)).toHaveLength(0);
    expect(listAudit(s.deps.db, { limit: 5 }).find((x) => x.action === 'rule.buttons_skipped')?.details).toMatchObject({ canal: 'ntfy' });
  });

  it('the public endpoint: invalid token → 403; valid → does the action; second time → 409', async () => {
    const s = await setup();
    await s.run({ type: 'ntfy', ntfy: { message: 'hola', buttons: [{ label: 'Abrir', do: abrir }] } });
    const [b1] = rows(s);
    const good = buttonToken(s.deps.config.secretKey, b1.id);
    expect((await s.app.inject({ method: 'POST', url: `/api/hooks/boton/${b1.id}?t=mal` })).statusCode).toBe(403);
    expect((await s.app.inject({ method: 'POST', url: `/api/hooks/boton/${b1.id}` })).statusCode).toBe(403);
    // another button's token is not valid
    expect((await s.app.inject({ method: 'POST', url: `/api/hooks/boton/${b1.id}?t=${buttonToken(s.deps.config.secretKey, 'otro')}` })).statusCode).toBe(403);
    expect(getButton(s.deps.db, b1.id)!.state).toBe('pending');
    const ok = await s.app.inject({ method: 'POST', url: `/api/hooks/boton/${b1.id}?t=${good}` });
    expect(ok.statusCode).toBe(200);
    expect(getButton(s.deps.db, b1.id)).toMatchObject({ state: 'done', pressedBy: 'ntfy' });
    expect(ok.json().text).toMatch(/Opened by ntfy at/);
    expect((await s.app.inject({ method: 'POST', url: `/api/hooks/boton/${b1.id}?t=${good}` })).statusCode).toBe(409);
  });

  it('valid token but expired button → 410', async () => {
    const s = await setup();
    await s.run({ type: 'ntfy', ntfy: { message: 'hola', buttonTtlMinutes: 1, buttons: [{ label: 'Abrir', do: abrir }] } });
    const [b1] = rows(s);
    s.tick(2 * 60_000);
    const r = await s.app.inject({ method: 'POST', url: `/api/hooks/boton/${b1.id}?t=${buttonToken(s.deps.config.secretKey, b1.id)}` });
    expect(r.statusCode).toBe(410);
    expect(s.ha.snapshot().states[GARAJE].state).toBe('closed');
  });

  it('then: after a successful press it sends a new notification with the new button; if it fails, it repeats the button', async () => {
    const s = await setup();
    await s.run({ type: 'ntfy', ntfy: { title: 'Timbre', message: 'hola', buttons: [{ label: 'Abrir', do: abrir, then: { label: 'Cerrar', do: cerrar } }] } });
    const [b1] = rows(s);
    const url = `/api/hooks/boton/${b1.id}?t=${buttonToken(s.deps.config.secretKey, b1.id)}`;
    const before = s.calls.length;
    expect((await s.app.inject({ method: 'POST', url })).statusCode).toBe(200);
    const follow = s.calls.slice(before).find((c) => c.url === 'https://ntfy.example')!;
    expect(follow.body).toMatchObject({ topic: 'avisos', title: 'Timbre' });
    expect(follow.body.message).toMatch(/^✅ Opened by ntfy at/);
    const next = rows(s).find((r) => r.label === 'Cerrar')!;
    expect(follow.body.actions[0].url).toContain(`/boton/${next.id}?t=${buttonToken(s.deps.config.secretKey, next.id)}`);
    // if the next one fails, it warns and lets you retry
    s.ha.callService = async () => { throw new Error('boom'); };
    const fail = await s.app.inject({ method: 'POST', url: `/api/hooks/boton/${next.id}?t=${buttonToken(s.deps.config.secretKey, next.id)}` });
    expect(fail.statusCode).toBe(502);
    const retry = s.calls.at(-1)!;
    expect(retry.body.message).toMatch(/Could not close/);
    expect(retry.body.actions[0].url).toContain(`/boton/${next.id}?`);
    expect(getButton(s.deps.db, next.id)!.state).toBe('failed');
  });

  it('rate-limits by address', async () => {
    const s = await setup();
    let last = 0;
    for (let i = 0; i < 40; i++) last = (await s.app.inject({ method: 'POST', url: '/api/hooks/boton/x?t=mal', remoteAddress: '10.9.9.9' })).statusCode;
    expect(last).toBe(429);
  });
});

describe('Alert in Vigiarr', () => {
  const alertRule = (action: RuleAction): AutomationRule =>
    ({ id: 'timbre', name: 'Llaman a la puerta', description: '', category: 'casa', enabled: true, cooldownMinutes: 0, conditions: [], triggerCount: 0, createdAt: 0, updatedAt: 0, triggers: [{ domain: 'schedule', event: 'interval', intervalSeconds: 3600 }], actions: [action] }) as AutomationRule;

  it('saves the photo, serves it through a route with a session and the alert carries photo and buttons; pressing uses the session user', async () => {
    const s = await setup();
    await createUser(s.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(s.app);
    saveRule(s.deps.db, alertRule({ type: 'alert', alert: { level: 'aviso', title: 'Llaman', detail: 'a las {{hora}}', camera: 'camera.calle', buttons: [{ label: 'Abrir puerta', do: abrir, then: { label: 'Cerrar puerta', do: cerrar } }, { label: 'Cancelar', do: nada }] } }));
    const alerts = await evaluateRules(s.deps);
    const a = alerts.find((x) => x.title === 'Llaman')!;
    expect(a.buttons?.map((b) => b.label)).toEqual(['Abrir puerta', 'Cancelar']);
    expect(a.photoUrl).toMatch(/^\/api\/avisos\/foto\/[a-f0-9]{24}$/);
    expect(a.buttonsExpireAt).toBe(s.now() + 10 * 60_000);
    // photo: only with a session
    expect((await s.app.inject({ method: 'GET', url: a.photoUrl! })).statusCode).toBe(401);
    const img = await s.app.inject({ method: 'GET', url: a.photoUrl!, headers: { cookie } });
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toContain('image/');
    expect(img.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(img.headers['x-content-type-options']).toBe('nosniff');
    expect((await s.app.inject({ method: 'GET', url: '/api/avisos/foto/..%2F..%2Fetc', headers: { cookie } })).statusCode).toBe(404);
    // press
    const id = a.buttons![0].id;
    expect((await s.app.inject({ method: 'POST', url: `/api/avisos/boton/${id}` })).statusCode).toBe(401);
    const r = await s.app.inject({ method: 'POST', url: `/api/avisos/boton/${id}`, headers: { cookie } });
    expect(r.statusCode).toBe(200);
    expect(getButton(s.deps.db, id)!.pressedBy).toBe('admin');
    const after = (await evaluateRules(s.deps)).find((x) => x.title === 'Llaman')!;
    expect(after.buttons?.map((b) => b.label)).toEqual(['Cerrar puerta']);
    expect(after.buttonsNote).toMatch(/^✅ Opened by admin at/);
    expect((await s.app.inject({ method: 'POST', url: `/api/avisos/boton/${id}`, headers: { cookie } })).statusCode).toBe(409);
  });

  it('on expiry, the alert is drawn without buttons and says at what time they expired; old photos are deleted', async () => {
    const s = await setup();
    saveRule(s.deps.db, alertRule({ type: 'alert', alert: { level: 'aviso', title: 'Llaman', detail: 'x', camera: 'camera.calle', buttonTtlMinutes: 2, buttons: [{ label: 'Abrir', do: abrir }] } }));
    await evaluateRules(s.deps);
    s.tick(3 * 60_000);
    await sweepButtons(s.deps);
    const a = (await evaluateRules(s.deps)).find((x) => x.title === 'Llaman')!;
    expect(a.buttons).toBeUndefined();
    expect(a.buttonsNote).toMatch(/^The buttons expired at \d\d:\d\d$/);
    // photos: more than 24 h
    const dir = join(s.dataDir, 'alert-photos');
    expect(readdirSync(dir)).toHaveLength(1);
    const old = (s.now() - 25 * 3600_000) / 1000;
    utimesSync(join(dir, readdirSync(dir)[0]), old, old);
    expect(sweepPhotos(s.deps)).toBe(1);
    expect(existsSync(join(dir, 'x'))).toBe(false);
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it('family users can also press (Home permission = session)', async () => {
    const s = await setup();
    await createUser(s.deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const cookie = await loginCookie(s.app, 'ana', FAMILY_PASS);
    saveRule(s.deps.db, alertRule({ type: 'alert', alert: { level: 'aviso', title: 'Llaman', detail: 'x', buttons: [{ label: 'Abrir', do: abrir }] } }));
    const a = (await evaluateRules(s.deps)).find((x) => x.title === 'Llaman')!;
    const r = await s.app.inject({ method: 'POST', url: `/api/avisos/boton/${a.buttons![0].id}`, headers: { cookie } });
    expect(r.statusCode).toBe(200);
    expect(getButton(s.deps.db, a.buttons![0].id)!.pressedBy).toBe('ana');
  });
});

describe('Survives restarts', () => {
  it('buttons are in SQLite: after reopening the database they are still pending and can be pressed', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'vigiarr-db-')), 'v.sqlite');
    const db1 = openDb(file);
    const rows1 = registerGroup(db1, 1_000, { ruleId: 'r', ruleName: 'R', channel: 'telegram', chatId: '1', ttlMinutes: 10, meta: { text: 'hola', log: [] } }, [{ label: 'Abrir', do: abrir }]);
    db1.$client.close();
    const db2 = openDb(file);
    expect(getButton(db2, rows1[0].id)).toMatchObject({ state: 'pending', label: 'Abrir', action: abrir });
    expect(claim(db2, rows1[0].id, 'Carlos', 2_000)).toBe(true);
    expect(claim(db2, rows1[0].id, 'Lucía', 2_001)).toBe(false);
  });
});
