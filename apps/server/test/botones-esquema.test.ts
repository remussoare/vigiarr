import { describe, it, expect } from 'vitest';
import { RuleActionSchema, type AutomationRule } from '@vigiarr/shared';
import { ruleProblems } from '../src/rules/support.js';

const rule = (action: unknown): AutomationRule =>
  ({ id: 'r', name: 'r', description: '', category: 'casa', enabled: true, cooldownMinutes: 0, conditions: [], triggerCount: 0, createdAt: 0, updatedAt: 0, triggers: [{ domain: 'schedule', event: 'time', at: '10:00' }], actions: [action] }) as AutomationRule;

const abrir = { kind: 'casa', entityId: 'cover.garaje', action: 'open' } as const;
const tg = (extra: Record<string, unknown>) => ({ type: 'telegram', telegram: { message: 'hola', ...extra } });

describe('Buttons: schema and validation', () => {
  it('accepts a camera and up to 3 buttons with "then" and "dismiss"', () => {
    const r = RuleActionSchema.safeParse(tg({ camera: 'camera.entrada', buttonTtlMinutes: 30, buttons: [{ label: 'Abrir', do: abrir, then: { label: 'Cerrar', do: { kind: 'casa', entityId: 'cover.garaje', action: 'close' } } }, { label: 'Nada', do: { kind: 'dismiss' } }] }));
    expect(r.success).toBe(true);
  });

  it('rejects more than 3 buttons, expiry outside 1-1440 and actions outside the list', () => {
    const b = { label: 'x', do: { kind: 'dismiss' } };
    expect(RuleActionSchema.safeParse(tg({ buttons: [b, b, b, b] })).success).toBe(false);
    expect(RuleActionSchema.safeParse(tg({ buttons: [b], buttonTtlMinutes: 0 })).success).toBe(false);
    expect(RuleActionSchema.safeParse(tg({ buttons: [b], buttonTtlMinutes: 1441 })).success).toBe(false);
    expect(RuleActionSchema.safeParse(tg({ buttons: [{ label: 'x', do: { kind: 'casa', entityId: 'cover.a', action: 'explotar' } }] })).success).toBe(false);
    expect(RuleActionSchema.safeParse(tg({ buttons: [{ label: 'x', do: { kind: 'shell', cmd: 'ls' } }] })).success).toBe(false);
  });

  it('also in ntfy and in the alert', () => {
    const b = [{ label: 'x', do: { kind: 'dismiss' } }];
    expect(RuleActionSchema.safeParse({ type: 'ntfy', ntfy: { message: 'm', camera: 'camera.a', buttons: b } }).success).toBe(true);
    expect(RuleActionSchema.safeParse({ type: 'alert', alert: { title: 't', detail: 'd', camera: 'camera.a', buttons: b } }).success).toBe(true);
  });

  it('ruleProblems: required text, camera.* camera and complete "Do"', () => {
    expect(ruleProblems(rule(tg({ buttons: [{ label: 'Abrir', do: abrir }] })))).toEqual([]);
    expect(ruleProblems(rule(tg({ buttons: [{ label: ' ', do: abrir }] }))).join()).toMatch(/needs a label/);
    expect(ruleProblems(rule(tg({ camera: 'light.sala' }))).join()).toMatch(/camera/);
    expect(ruleProblems(rule(tg({ buttons: [{ label: 'a', do: { kind: 'casa', entityId: '', action: 'open' } }] }))).join()).toMatch(/which device/);
    expect(ruleProblems(rule(tg({ buttons: [{ label: 'a', do: { kind: 'casa', entityId: 'light.a', action: 'brightness' } }] }))).join()).toMatch(/brightness/);
    expect(ruleProblems(rule(tg({ buttons: [{ label: 'a', do: abrir, then: { label: '', do: abrir } }] }))).join()).toMatch(/needs a label/);
  });
});

describe('Link button', () => {
  it('"Open a link" is a valid Do; the old telegram.button becomes a link button', () => {
    expect(RuleActionSchema.safeParse(tg({ buttons: [{ label: 'Ver', do: { kind: 'link', url: '' } }] })).success).toBe(true);
    const old = RuleActionSchema.parse({ type: 'telegram', telegram: { message: 'm', button: { label: 'Ver', url: 'https://a.example' }, buttons: [{ label: 'x', do: { kind: 'dismiss' } }] } });
    expect(old.telegram).toEqual({ message: 'm', buttons: [{ label: 'Ver', do: { kind: 'link', url: 'https://a.example' } }, { label: 'x', do: { kind: 'dismiss' } }] });
    expect(RuleActionSchema.parse({ type: 'telegram', telegram: { message: 'm', button: { label: '', url: '' } } }).telegram).toEqual({ message: 'm' });
  });
  it('ruleProblems: link with http(s) and no "switch to another button"', () => {
    expect(ruleProblems(rule(tg({ buttons: [{ label: 'a', do: { kind: 'link', url: 'nada' } }] }))).join()).toMatch(/link/);
    expect(ruleProblems(rule(tg({ buttons: [{ label: 'a', do: { kind: 'link', url: 'https://a.example/{{hora}}' } }] })))).toEqual([]);
    expect(ruleProblems(rule(tg({ buttons: [{ label: 'a', do: { kind: 'link', url: '' }, then: { label: 'b', do: abrir } }] }))).join()).toMatch(/link.*cannot/i);
  });
});

describe('AI assistant', () => {
  it('the prompt teaches it camera and buttons, and its response with buttons is validated (nonexistent camera = problem)', async () => {
    const { makeApp } = await import('./helpers.js');
    const { saveConnection, recordProbe } = await import('../src/connections/store.js');
    const { saveSettings } = await import('../src/settings/store.js');
    const { generateRuleWithAi } = await import('../src/rules/ai.js');
    const { createFakeHa } = await import('../src/casa/fake-ha.js');
    const fixture = (await import('./fixtures/ha-2026-10-16.json', { with: { type: 'json' } })).default;
    const { deps } = await makeApp({ ha: createFakeHa(fixture) });
    deps.alertsRealtime?.stop();
    const URL = 'https://opencode.ai/zen/go/v1';
    saveConnection(deps.db, deps.config.secretKey, 'opencode', { url: URL, apiKey: 'k' });
    recordProbe(deps.db, 'opencode', { ok: true, detail: 'ok' }, 1);
    saveSettings(deps.db, { aiProvider: 'opencode' as never });
    const bodies: any[] = [];
    const f = (async (_u: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return new Response(JSON.stringify({ data: [{ id: 'm' }] }));
      bodies.push(JSON.parse(String(init.body)));
      const rule = { name: 'Timbre', triggers: [{ domain: 'casa', event: 'state_changed', entityId: 'cover.puerta_garaje' }], actions: [{ type: 'telegram', telegram: { message: 'Llaman', camera: 'camera.no_existe', buttons: [{ label: 'Abrir', do: { kind: 'casa', entityId: 'cover.puerta_garaje', action: 'open' } }] } }], explanation: 'ok' };
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(rule) } }] }));
    }) as unknown as typeof fetch;
    const res = await generateRuleWithAi('avísame por Telegram con foto y un botón para abrir el garaje', deps, f);
    const system = bodies[0].messages[0].content as string;
    expect(system).toContain('"camera"');
    expect(system).toContain('"buttons"');
    expect(system).toContain('"kind": "dismiss"');
    expect(res.rule.actions[0].telegram?.buttons?.[0].label).toBe('Abrir');
    expect(JSON.stringify(res)).toContain('camera.no_existe');
  });
});
