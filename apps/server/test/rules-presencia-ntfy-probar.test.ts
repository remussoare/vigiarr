import { describe, it, expect } from 'vitest';
import type { AutomationRule } from '@vigiarr/shared';
import { makeApp } from './helpers.js';
import { evaluateRules } from '../src/rules/evaluator.js';
import { runRuleAction } from '../src/rules/actions.js';
import { ruleProblems } from '../src/rules/support.js';
import { saveRule } from '../src/rules/store.js';
import { saveNotificationSettings } from '../src/notifications/store.js';
import { createFakeHa } from '../src/casa/fake-ha.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, ADMIN_PASS } from './auth-helpers.js';
import fixture from './fixtures/ha-2026-10-16.json' with { type: 'json' };

const rule = (r: Partial<AutomationRule> & Pick<AutomationRule, 'id' | 'triggers' | 'actions'>): AutomationRule =>
  ({ name: r.id, description: '', category: 'casa', enabled: true, cooldownMinutes: 0, conditions: [], triggerCount: 0, createdAt: 0, updatedAt: 0, ...r }) as AutomationRule;

async function setup() {
  let now = 1_000_000;
  const ha = createFakeHa(fixture);
  const people = Object.keys(ha.snapshot().states).filter((id) => id.startsWith('person.'));
  for (const p of people) ha.setState(p, 'not_home');
  const sent: { url: string; body: any }[] = [];
  const notificationsFetch = (async (url: string, init: { body: string }) => (sent.push({ url, body: JSON.parse(init.body) }), new Response('{}'))) as unknown as typeof fetch;
  const { app, deps } = await makeApp({ ha, clock: () => now, notificationsFetch });
  deps.alertsRealtime?.stop();
  saveNotificationSettings(deps.db, {
    telegram: { enabled: true, botToken: 't', chatId: '1', minLevel: 'grave' },
    ntfy: { enabled: true, url: 'https://ntfy.example', topic: 'avisos', casaTopic: 'casa', minLevel: 'grave' },
  } as never);
  return { app, deps, ha, people, sent, tick: (ms: number) => (now += ms) };
}

describe('Presence of a specific person', () => {
  it('"X arrives home" fires only when that person arrives; with no person, with anyone', async () => {
    const s = await setup();
    expect(s.people.length).toBeGreaterThan(1);
    const [a, b] = s.people;
    saveRule(s.deps.db, rule({ id: 'llega-a', triggers: [{ domain: 'casa', event: 'someone_home', entityId: a }], actions: [{ type: 'telegram', telegram: { message: 'llega {{device}}' } }] }));
    saveRule(s.deps.db, rule({ id: 'llega-cualquiera', triggers: [{ domain: 'casa', event: 'someone_home' }], actions: [{ type: 'telegram', telegram: { message: 'alguien: {{device}}' } }] }));
    await evaluateRules(s.deps);
    s.ha.setState(b, 'home');
    s.tick(5_000);
    await evaluateRules(s.deps);
    s.ha.setState(a, 'home');
    s.tick(5_000);
    await evaluateRules(s.deps);
    const texts = s.sent.map((x) => x.body.text);
    expect(texts.filter((t) => t.startsWith('llega '))).toHaveLength(1);
    expect(texts.filter((t) => t.startsWith('alguien: '))).toHaveLength(2);
  });

  it('"X leaves home" fires when that person leaves', async () => {
    const s = await setup();
    const [a] = s.people;
    s.ha.setState(a, 'home');
    saveRule(s.deps.db, rule({ id: 'sale', triggers: [{ domain: 'casa', event: 'someone_left', entityId: a }], actions: [{ type: 'telegram', telegram: { message: 'se fue {{device}}' } }] }));
    await evaluateRules(s.deps);
    s.ha.setState(a, 'not_home');
    s.tick(5_000);
    await evaluateRules(s.deps);
    expect(s.sent.map((x) => x.body.text)).toEqual([expect.stringMatching(/^se fue /)]);
  });
});

describe('ntfy action', () => {
  it('sends via ntfy to the Home topic with title and variables', async () => {
    const s = await setup();
    const [a] = s.people;
    saveRule(s.deps.db, rule({ id: 'n', triggers: [{ domain: 'casa', event: 'someone_home', entityId: a }], actions: [{ type: 'ntfy', ntfy: { title: 'Casa', message: 'Llega {{device}}', target: 'casa', priority: 'high' } }] }));
    await evaluateRules(s.deps);
    s.ha.setState(a, 'home');
    s.tick(5_000);
    await evaluateRules(s.deps);
    const n = s.sent.find((x) => x.url === 'https://ntfy.example');
    expect(n?.body).toMatchObject({ topic: 'casa', title: 'Casa', priority: 4 });
    expect(n?.body.message).toMatch(/^Llega /);
  });
});

describe('ntfy and Telegram: optional fields', () => {
  const run = (s: Awaited<ReturnType<typeof setup>>, action: AutomationRule['actions'][number], vars: Record<string, string> = {}) =>
    runRuleAction(s.deps, action, { ruleId: 'r', ruleName: 'r', vars, casa: null });

  it('ntfy sends tags, link (with variables), icon and markdown', async () => {
    const s = await setup();
    await run(s, { type: 'ntfy', ntfy: { message: 'hola', tags: ['warning', 'tada'], click: 'https://vigiarr.example/{{device}}', icon: 'https://x.example/i.png', markdown: true } }, { device: 'luz' });
    expect(s.sent[0].body).toMatchObject({ tags: ['warning', 'tada'], click: 'https://vigiarr.example/luz', icon: 'https://x.example/i.png', markdown: true });
  });

  it('ntfy does not send the optional fields that have not been set', async () => {
    const s = await setup();
    await run(s, { type: 'ntfy', ntfy: { message: 'hola', tags: [], click: ' ' } });
    expect(Object.keys(s.sent[0].body).sort()).toEqual(['message', 'priority', 'topic']);
  });

  it('Telegram: no sound and a button with a link (with variables)', async () => {
    const s = await setup();
    await run(s, { type: 'telegram', telegram: { message: 'hola', silent: true, buttons: [{ label: 'Abrir {{device}}', do: { kind: 'link', url: 'https://a.example/{{device}}' } }] } }, { device: 'luz' });
    expect(s.sent[0].body).toMatchObject({ disable_notification: true, reply_markup: { inline_keyboard: [[{ text: 'Abrir luz', url: 'https://a.example/luz' }]] } });
  });

  it('Telegram: a button without a URL uses the public Vigiarr one; with none, there is no button', async () => {
    const s = await setup();
    const a = { type: 'telegram' as const, telegram: { message: 'hola', buttons: [{ label: 'Ver', do: { kind: 'link' as const, url: '' } }] } };
    await run(s, a);
    expect(s.sent[0].body.reply_markup).toBeUndefined();
    expect(s.sent[0].body.disable_notification).toBeUndefined();
    s.deps.config.publicUrl = 'https://vigiarr.example';
    await run(s, a);
    expect(s.sent[1].body.reply_markup.inline_keyboard[0][0]).toEqual({ text: 'Ver', url: 'https://vigiarr.example' });
  });

  it('validation warns about links that are not http/s and about more than 5 tags', () => {
    const r = (action: AutomationRule['actions'][number]) => ruleProblems(rule({ id: 'v', triggers: [{ domain: 'schedule', event: 'time', at: '10:00' }], actions: [action] }));
    expect(r({ type: 'ntfy', ntfy: { message: 'a', click: 'javascript:x', icon: 'ftp://x', tags: ['1', '2', '3', '4', '5', '6'] } })).toHaveLength(3);
    expect(r({ type: 'ntfy', ntfy: { message: 'a', click: 'https://x.example/{{device}}', icon: 'https://x.example/i.png' } })).toEqual([]);
    expect(r({ type: 'telegram', telegram: { message: 'a', buttons: [{ label: '', do: { kind: 'link', url: 'nada' } }] } })).toHaveLength(2);
    expect(r({ type: 'telegram', telegram: { message: 'a', buttons: [{ label: 'Ver', do: { kind: 'link', url: '' } }] } })).toEqual([]);
  });
});

describe('Test a rule', () => {
  it('runs the actions now and reports how each one went (messages are flagged as a test)', async () => {
    const s = await setup();
    await createUser(s.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(s.app);
    const r = rule({ id: 'p', triggers: [{ domain: 'servidor', event: 'disk_threshold', threshold: 90 }], actions: [
      { type: 'telegram', telegram: { message: 'Disco {{mount}} al {{percent}} %' } },
      { type: 'alert', alert: { level: 'aviso', title: 'Disco lleno', detail: 'd' } },
    ] });
    const res = await s.app.inject({ method: 'POST', url: '/api/admin/rules/test', headers: { cookie }, payload: { rule: r } });
    expect(res.statusCode).toBe(200);
    expect(res.json().results).toEqual([
      expect.objectContaining({ ok: true, label: 'Send a Telegram' }),
      expect.objectContaining({ ok: true, label: 'Alert in Vigiarr' }),
    ]);
    const tg = s.sent.find((x) => x.url.includes('telegram'))!;
    expect(tg.body.text).toMatch(/^🧪 Test · Disco /);
    expect(tg.body.text).not.toContain('{{mount}}');
  });
});
