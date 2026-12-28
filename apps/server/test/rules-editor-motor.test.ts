import { describe, it, expect } from 'vitest';
import { AutomationRuleSchema, ruleToYaml, yamlToRule, type AutomationRule } from '@vigiarr/shared';
import { eq } from 'drizzle-orm';
import { makeApp } from './helpers.js';
import { evaluateRules } from '../src/rules/evaluator.js';
import { saveRule, listRules } from '../src/rules/store.js';
import { runRuleAction, interpolate } from '../src/rules/actions.js';
import { ruleProblems, isEventTrigger, RULE_EVENTS, RULE_CONDITIONS } from '../src/rules/support.js';
import { saveNotificationSettings } from '../src/notifications/store.js';
import { createFakeHa } from '../src/casa/fake-ha.js';
import { buildCatalog } from '../src/casa/catalog.js';
import { resolveAction } from '../src/casa/actions.js';
import { settings } from '../src/db/schema.js';
import fixture from './fixtures/ha-2026-10-16.json' with { type: 'json' };

const base = {
  name: 'r',
  description: '',
  category: 'hibrido' as const,
  enabled: true,
  cooldownMinutes: 0,
  conditions: [],
  triggerCount: 0,
  createdAt: 0,
  updatedAt: 0,
};
const rule = (r: Partial<AutomationRule> & Pick<AutomationRule, 'id' | 'triggers' | 'actions'>): AutomationRule => ({ ...base, ...r }) as AutomationRule;
const tg = (message: string, extra: object = {}) => ({ type: 'telegram' as const, telegram: { message, ...extra } });

function recorder() {
  const sent: { chat: string; text: string }[] = [];
  const f = (async (_u: string, init: { body: string }) => {
    const b = JSON.parse(init.body);
    sent.push({ chat: b.chat_id, text: b.text });
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
  return { sent, f };
}

function haSetup() {
  const ha = createFakeHa(fixture);
  const calls: { call: string; data: Record<string, unknown> }[] = [];
  const orig = ha.callService.bind(ha);
  ha.callService = async (d, s, data, id) => {
    calls.push({ call: `${d}.${s}:${id}`, data });
    return orig(d, s, data, id);
  };
  const cat = buildCatalog(ha.snapshot(), { entities: {}, zones: {} });
  const all = Object.values(cat.devices);
  const lights = all.filter((d) => d.kind === 'light' && d.id.startsWith('light.'));
  return { ha, calls, cat, all, lights, dimmable: lights.find((d) => d.caps.brightness)!, blind: all.find((d) => d.kind === 'blind' && d.caps.position)!, climate: all.find((d) => d.kind === 'climate')!, scene: all.find((d) => d.kind === 'scene')! };
}

async function appWith(start = new Date(2026, 9, 19, 12, 0, 0).getTime(), over: Parameters<typeof makeApp>[0] = {}) {
  let now = start;
  const r = recorder();
  const { app, deps } = await makeApp({ clock: () => now, notificationsFetch: r.f, ...over });
  deps.alertsRealtime?.stop();
  saveNotificationSettings(deps.db, { telegram: { enabled: true, botToken: 't', chatId: 'normal', casaChatId: 'casa', minLevel: 'grave' } } as never);
  return { app, deps, sent: r.sent, tick: (ms: number) => (now += ms), setNow: (t: number) => (now = t) };
}

describe('Rules with several triggers: compatibility', () => {
  it('a rule saved with "trigger" (one) is read as "triggers: [trigger]"', () => {
    const r = AutomationRuleSchema.parse({ id: 'a', name: 'a', trigger: { domain: 'casa', event: 'everyone_left' }, actions: [] });
    expect(r.triggers).toEqual([{ domain: 'casa', event: 'everyone_left' }]);
    expect((r as Record<string, unknown>).trigger).toBeUndefined();
  });

  it('the YAML accepts both forms and is always written with "triggers"', () => {
    const viejo = yamlToRule('id: x\nname: x\ntrigger:\n  domain: casa\n  event: someone_home\nactions: []\n');
    expect(viejo.rule?.triggers).toHaveLength(1);
    const nuevo = yamlToRule('id: x\nname: x\ntriggers:\n  - domain: casa\n    event: someone_home\n  - domain: schedule\n    event: time\n    at: "23:00"\nactions: []\n');
    expect(nuevo.rule?.triggers.map((t) => t.event)).toEqual(['someone_home', 'time']);
    const yaml = ruleToYaml(nuevo.rule!);
    expect(yaml).toMatch(/^triggers:/m);
    expect(yaml).not.toMatch(/^trigger:/m);
  });

  it('when reading from the database, old rules become "triggers"', async () => {
    const { deps } = await appWith();
    const antigua = { id: 'vieja', name: 'vieja', description: '', category: 'casa', enabled: false, cooldownMinutes: 5, trigger: { domain: 'casa', event: 'everyone_left' }, conditions: [], actions: [{ type: 'alert', alert: { level: 'aviso', title: 't', detail: 'd' } }], triggerCount: 3, createdAt: 5, updatedAt: 6 };
    deps.db.insert(settings).values({ key: 'automation.rules', value: [antigua] as never }).run();
    const [leida] = listRules(deps.db);
    expect(leida.triggers).toEqual([{ domain: 'casa', event: 'everyone_left' }]);
    expect(leida.triggerCount).toBe(3);
    expect(leida.yaml).toMatch(/^triggers:/m);
  });
});

describe('Validation on save: what the engine can do', () => {
  const alerta = { type: 'alert' as const, alert: { level: 'aviso' as const, title: 't', detail: 'd' } };
  it('the list of what it can do includes the new things', () => {
    expect(RULE_EVENTS.schedule).toEqual(expect.arrayContaining(['interval', 'time']));
    expect(RULE_CONDITIONS).toEqual(expect.arrayContaining(['presence', 'disk_percent', 'device_state', 'time_range']));
  });
  it('requires at least one trigger', () => {
    expect(ruleProblems(rule({ id: 'a', triggers: [], actions: [alerta] })).join(' ')).toMatch(/no trigger/);
  });
  it('"at a time" requires HH:MM and days between 1 and 7', () => {
    const t = (x: object) => ruleProblems(rule({ id: 'a', triggers: [{ domain: 'schedule', event: 'time', ...x }], actions: [alerta] })).join(' ');
    expect(t({ at: '23:00' })).toBe('');
    expect(t({ at: '23:00', weekdays: [1, 7] })).toBe('');
    expect(t({})).toMatch(/time/);
    expect(t({ at: '25:00' })).toMatch(/time/);
    expect(t({ at: '23:00', weekdays: [0] })).toMatch(/weekdays/);
  });
  it('"for at least" is only valid on a device that changes state', () => {
    const ok = rule({ id: 'a', triggers: [{ domain: 'casa', event: 'state_changed', entityId: 'light.x', from: '*', to: 'on', forMinutes: 10 }], actions: [alerta] });
    expect(ruleProblems(ok)).toEqual([]);
    const mal = rule({ id: 'a', triggers: [{ domain: 'servidor', event: 'disk_threshold', forMinutes: 10 }], actions: [alerta] });
    expect(ruleProblems(mal).join(' ')).toMatch(/for at least/i);
  });
  it('the new conditions are validated', () => {
    const c = (cond: object) => ruleProblems(rule({ id: 'a', triggers: [{ domain: 'casa', event: 'someone_home' }], conditions: [cond as never], actions: [alerta] })).join(' ');
    expect(c({ type: 'device_state', target: 'light.x', operator: '==', value: 'on' })).toBe('');
    expect(c({ type: 'device_state', operator: '==', value: 'on' })).toMatch(/device/);
    expect(c({ type: 'time_range', after: '22:00', before: '06:00', weekdays: [5] })).toBe('');
    expect(c({ type: 'time_range', after: '22:00' })).toMatch(/time range/i);
  });
  it('the new device actions need their value, within range', () => {
    const a = (casa: object) => ruleProblems(rule({ id: 'a', triggers: [{ domain: 'casa', event: 'someone_home' }], actions: [{ type: 'casa_action', casa: casa as never }] })).join(' ');
    expect(a({ entityId: 'light.x', action: 'brightness', value: 60 })).toBe('');
    expect(a({ entityId: 'light.x', action: 'brightness', value: 160 })).toMatch(/brightness/i);
    expect(a({ entityId: 'cover.x', action: 'position', value: -1 })).toMatch(/position/i);
    expect(a({ entityId: 'climate.x', action: 'mode' })).toMatch(/mode/i);
    expect(a({ entityId: 'climate.x', action: 'temperature', value: 'x' })).toMatch(/temperature/i);
    expect(a({ entityId: 'scene.x', action: 'activate' })).toBe('');
  });
  it('with the catalog, rejects modes and temperatures the appliance does not have', () => {
    const { cat, climate, blind } = haSetup();
    const a = (casa: object) => ruleProblems(rule({ id: 'a', triggers: [{ domain: 'casa', event: 'someone_home' }], actions: [{ type: 'casa_action', casa: casa as never }] }), cat).join(' ');
    expect(a({ entityId: climate.id, action: 'mode', value: 'cool' })).toBe('');
    expect(a({ entityId: climate.id, action: 'mode', value: 'turbo' })).toMatch(/does not support/);
    expect(a({ entityId: climate.id, action: 'temperature', value: 99 })).toMatch(/does not support/);
    expect(a({ entityId: blind.id, action: 'open' })).toBe('');
    expect(a({ entityId: blind.id, action: 'brightness', value: 5 })).toMatch(/does not support/);
  });
  it('a time or interval trigger is an event; a state one without "from / to" is not', () => {
    expect(isEventTrigger({ domain: 'schedule', event: 'time', at: '23:00' })).toBe(true);
    expect(isEventTrigger({ domain: 'casa', event: 'state_changed', entityId: 'light.x', from: '*', to: '*' })).toBe(true);
    expect(isEventTrigger({ domain: 'casa', event: 'state_changed', entityId: 'light.x' })).toBe(false);
  });
});

describe('New device actions (via resolveAction, with ranges)', () => {
  it('climate: turn off, mode (only its own) and temperature within its minimum and maximum', () => {
    const { climate } = haSetup();
    expect(resolveAction(climate, { action: 'off' })).toMatchObject({ ok: true, domain: 'climate', service: 'set_hvac_mode', data: { hvac_mode: 'off' } });
    expect(resolveAction({ ...climate, caps: { ...climate.caps, hvacModes: ['heat'] } }, { action: 'off' })).toMatchObject({ ok: true, service: 'turn_off' });
    expect(resolveAction(climate, { action: 'mode', value: 'cool' })).toMatchObject({ ok: true, service: 'set_hvac_mode', data: { hvac_mode: 'cool' } });
    expect(resolveAction(climate, { action: 'mode', value: 'turbo' })).toMatchObject({ ok: false });
    expect(resolveAction(climate, { action: 'temperature', value: climate.caps.maxTemp! + 1 })).toMatchObject({ ok: false });
    expect(resolveAction(climate, { action: 'temperature', value: climate.caps.minTemp! - 1 })).toMatchObject({ ok: false });
    expect(resolveAction(climate, { action: 'temperature', value: 24 })).toMatchObject({ ok: true, data: { temperature: 24 } });
  });

  it('climate: preset, fan and swing only with the modes the appliance declares', () => {
    const { all } = haSetup();
    const climate = all.find((d) => d.kind === 'climate' && d.caps.fanModes?.length && d.caps.swingModes?.length)!;
    const fan = climate.caps.fanModes![0];
    const swing = climate.caps.swingModes![0];
    expect(resolveAction(climate, { action: 'fan', value: fan })).toMatchObject({ ok: true, service: 'set_fan_mode', data: { fan_mode: fan } });
    expect(resolveAction(climate, { action: 'swing', value: swing })).toMatchObject({ ok: true, service: 'set_swing_mode', data: { swing_mode: swing } });
    expect(resolveAction(climate, { action: 'fan', value: 'inventado' })).toMatchObject({ ok: false });
    expect(resolveAction(climate, { action: 'preset', value: 'eco' })).toMatchObject({ ok: false }); // this appliance declares no presets
    const conPreset = { ...climate, caps: { ...climate.caps, presetModes: ['eco', 'sleep'] } };
    expect(resolveAction(conPreset, { action: 'preset', value: 'eco' })).toMatchObject({ ok: true, domain: 'climate', service: 'set_preset_mode', data: { preset_mode: 'eco' } });
    expect(resolveAction(conPreset, { action: 'preset', value: 'turbo' })).toMatchObject({ ok: false });
  });
  it('the catalog picks up the appliance presets (preset_modes)', () => {
    const { ha, climate } = haSetup();
    const snap = ha.snapshot();
    snap.states[climate.id] = { ...snap.states[climate.id], attributes: { ...snap.states[climate.id].attributes, preset_modes: ['eco', 'away'] } };
    expect(buildCatalog(snap, { entities: {}, zones: {} }).devices[climate.id].caps.presetModes).toEqual(['eco', 'away']);
  });
  it('the rule validates and runs preset, fan and swing', async () => {
    const { ha, calls, cat, all } = haSetup();
    const climate = all.find((d) => d.kind === 'climate' && d.caps.fanModes?.length && d.caps.swingModes?.length)!;
    const problems = (casa: object, c = cat) => ruleProblems(rule({ id: 'a', triggers: [{ domain: 'casa', event: 'someone_home' }], actions: [{ type: 'casa_action', casa: casa as never }] }), c).join(' ');
    expect(problems({ entityId: climate.id, action: 'fan' })).toMatch(/fan/i);
    expect(problems({ entityId: climate.id, action: 'preset' })).toMatch(/preset/i);
    expect(problems({ entityId: climate.id, action: 'swing', value: 'inventado' })).toMatch(/does not support/);
    expect(problems({ entityId: climate.id, action: 'fan', value: climate.caps.fanModes![0] })).toBe('');
    const { deps } = await appWith(undefined, { ha });
    const run = (casaAction: object) => runRuleAction(deps, { type: 'casa_action', casa: casaAction as never }, { ruleId: 'r', ruleName: 'r', vars: {}, casa: cat });
    expect(await run({ entityId: climate.id, action: 'fan', value: climate.caps.fanModes![0] })).toBe(true);
    expect(await run({ entityId: climate.id, action: 'swing', value: climate.caps.swingModes![0] })).toBe(true);
    expect(await run({ entityId: climate.id, action: 'preset', value: 'eco' })).toBe(false);
    expect(calls.map((c) => c.call)).toEqual([`climate.set_fan_mode:${climate.id}`, `climate.set_swing_mode:${climate.id}`]);
  });

  it('a rule runs them: brightness, position, mode, temperature, scene and turning off the climate', async () => {
    const { ha, calls, dimmable, blind, climate, scene } = haSetup();
    const { deps } = await appWith(undefined, { ha });
    const casa = buildCatalog(ha.snapshot(), { entities: {}, zones: {} });
    const run = (casaAction: object) => runRuleAction(deps, { type: 'casa_action', casa: casaAction as never }, { ruleId: 'r', ruleName: 'r', vars: {}, casa });
    expect(await run({ entityId: dimmable.id, action: 'brightness', value: 40 })).toBe(true);
    expect(await run({ entityId: blind.id, action: 'position', value: 30 })).toBe(true);
    expect(await run({ entityId: climate.id, action: 'mode', value: 'cool' })).toBe(true);
    expect(await run({ entityId: climate.id, action: 'temperature', value: 24 })).toBe(true);
    expect(await run({ entityId: climate.id, action: 'turn_off' })).toBe(true);
    expect(await run({ entityId: scene.id, action: 'activate' })).toBe(true);
    expect(calls.map((c) => c.call)).toEqual([
      `light.turn_on:${dimmable.id}`,
      `cover.set_cover_position:${blind.id}`,
      `climate.set_hvac_mode:${climate.id}`,
      `climate.set_temperature:${climate.id}`,
      `climate.set_hvac_mode:${climate.id}`,
      `scene.turn_on:${scene.id}`,
    ]);
    expect(calls[0].data).toMatchObject({ brightness_pct: 40 });
    expect(calls[1].data).toMatchObject({ position: 30 });
    // "Cool to 24 °C": mode and temperature in a single action, in that order.
    const antes = calls.length;
    expect(await run({ entityId: climate.id, action: 'mode', value: 'heat', temperature: 21 })).toBe(true);
    expect(calls.slice(antes).map((c) => c.call)).toEqual([`climate.set_hvac_mode:${climate.id}`, `climate.set_temperature:${climate.id}`]);
    const previo = calls.length;
    expect(await run({ entityId: climate.id, action: 'mode', value: 'heat', temperature: 99 })).toBe(false);
    expect(calls.length).toBe(previo); // not even the mode is touched
    // Out of range or with a mode the appliance does not have: Home Assistant is not called.
    const n = calls.length;
    expect(await run({ entityId: dimmable.id, action: 'brightness', value: 140 })).toBe(false);
    expect(await run({ entityId: climate.id, action: 'mode', value: 'turbo' })).toBe(false);
    expect(await run({ entityId: climate.id, action: 'temperature', value: 99 })).toBe(false);
    expect(calls.length).toBe(n);
  });
});

describe('Triggers: several, at a time and "for"', () => {
  it('fires on ANY of the triggers and each with its own state', async () => {
    const { ha, lights } = haSetup();
    const [a, b] = lights;
    ha.setState(a.id, 'off');
    ha.setState(b.id, 'off');
    const { deps, sent, tick } = await appWith(undefined, { ha });
    saveRule(deps.db, rule({ id: 'dos', triggers: [{ domain: 'casa', event: 'state_changed', entityId: a.id, from: '*', to: '*' }, { domain: 'casa', event: 'state_changed', entityId: b.id, from: '*', to: 'on' }], actions: [tg('cambio {{device}}')] }));
    await evaluateRules(deps);
    ha.setState(a.id, 'on');
    tick(5_000);
    await evaluateRules(deps);
    ha.setState(b.id, 'on');
    tick(5_000);
    await evaluateRules(deps);
    ha.setState(b.id, 'off'); // the second only watches "to on"
    tick(5_000);
    await evaluateRules(deps);
    expect(sent.map((s) => s.text)).toEqual([`cambio ${a.name}`, `cambio ${b.name}`]);
  });

  it('ALL the conditions have to be met', async () => {
    const { ha, lights } = haSetup();
    const [a, b] = lights;
    ha.setState(a.id, 'off');
    ha.setState(b.id, 'off');
    const { deps, sent, tick } = await appWith(new Date(2026, 9, 19, 23, 30).getTime(), { ha });
    saveRule(deps.db, rule({
      id: 'todas',
      triggers: [{ domain: 'casa', event: 'state_changed', entityId: a.id, from: '*', to: 'on' }],
      conditions: [{ type: 'device_state', target: b.id, operator: '==', value: 'on' }, { type: 'time_range', after: '22:00', before: '06:00' }],
      actions: [tg('ok')],
    }));
    await evaluateRules(deps);
    ha.setState(a.id, 'on'); // b off: the first is not met
    tick(5_000);
    await evaluateRules(deps);
    expect(sent).toEqual([]);
    ha.setState(a.id, 'off');
    tick(5_000);
    await evaluateRules(deps);
    ha.setState(b.id, 'on');
    ha.setState(a.id, 'on'); // both are met
    tick(5_000);
    await evaluateRules(deps);
    expect(sent.map((s) => s.text)).toEqual(['ok']);
  });

  it('time-window condition: crosses midnight and respects the days (the window belongs to the day it starts)', async () => {
    const { ha, lights } = haSetup();
    const l = lights[0];
    ha.setState(l.id, 'off');
    // Monday 19 Oct 2026 at 12:00
    const { deps, sent, tick, setNow } = await appWith(undefined, { ha });
    saveRule(deps.db, rule({ id: 'franja', triggers: [{ domain: 'casa', event: 'state_changed', entityId: l.id, from: '*', to: 'on' }], conditions: [{ type: 'time_range', after: '22:00', before: '06:00', weekdays: [5] }], actions: [tg('x')], cooldownMinutes: 0 }));
    const pulsa = async (t: Date) => {
      setNow(t.getTime());
      ha.setState(l.id, 'off');
      await evaluateRules(deps);
      tick(1_000);
      ha.setState(l.id, 'on');
      await evaluateRules(deps);
    };
    await pulsa(new Date(2026, 9, 23, 23, 0)); // Friday 23:00 → yes
    await pulsa(new Date(2026, 9, 24, 3, 0)); // Saturday 03:00, Friday's window → yes
    await pulsa(new Date(2026, 9, 24, 23, 0)); // Saturday 23:00 → no (not Friday)
    await pulsa(new Date(2026, 9, 23, 12, 0)); // Friday at midday → no (outside the window)
    expect(sent).toHaveLength(2);
  });

  it('"at a time": fires once in the minute, even if evaluated every 5 s and even if the server restarts', async () => {
    const { deps, sent, tick, setNow } = await appWith(new Date(2026, 9, 19, 22, 59, 50).getTime());
    const r = rule({ id: 'hora', triggers: [{ domain: 'schedule', event: 'time', at: '23:00' }], actions: [tg('son las {{hora}}')] });
    saveRule(deps.db, r);
    for (let i = 0; i < 4; i++) {
      await evaluateRules(deps);
      tick(5_000);
    } // 22:59:50 … 23:00:05
    expect(sent.map((s) => s.text)).toEqual(['son las 23:00']);
    // Restart within the same minute: the rule's memory is lost, the firing is not repeated.
    saveRule(deps.db, r);
    setNow(new Date(2026, 9, 19, 23, 0, 40).getTime());
    await evaluateRules(deps);
    expect(sent).toHaveLength(1);
    // The next day it does.
    setNow(new Date(2026, 9, 20, 23, 0, 5).getTime());
    await evaluateRules(deps);
    expect(sent).toHaveLength(2);
  });

  it('"at a time" with weekdays only fires on those days', async () => {
    const { deps, sent, setNow } = await appWith();
    saveRule(deps.db, rule({ id: 'dias', triggers: [{ domain: 'schedule', event: 'time', at: '08:00', weekdays: [1, 3] }], actions: [tg('x')] }));
    for (const d of [19, 20, 21, 22]) {
      setNow(new Date(2026, 9, d, 8, 0, 10).getTime()); // Mon, Tue, Wed, Thu
      await evaluateRules(deps);
    }
    expect(sent).toHaveLength(2);
  });

  it('"for at least X min": fires only if the new state holds', async () => {
    const { ha, lights } = haSetup();
    const l = lights[0];
    ha.setState(l.id, 'off');
    const { deps, sent, tick } = await appWith(undefined, { ha });
    saveRule(deps.db, rule({ id: 'durante', triggers: [{ domain: 'casa', event: 'state_changed', entityId: l.id, from: '*', to: 'on', forMinutes: 10 }], actions: [tg('lleva rato')] }));
    await evaluateRules(deps);
    // It turns on, but turns off after 5 min: does not fire.
    ha.setState(l.id, 'on');
    tick(5_000);
    await evaluateRules(deps);
    tick(5 * 60_000);
    await evaluateRules(deps);
    ha.setState(l.id, 'off');
    tick(5_000);
    await evaluateRules(deps);
    tick(20 * 60_000);
    await evaluateRules(deps);
    expect(sent).toEqual([]);
    // It turns on and stays: fires only once at 10 min.
    ha.setState(l.id, 'on');
    tick(5_000);
    await evaluateRules(deps);
    tick(9 * 60_000);
    await evaluateRules(deps);
    expect(sent).toEqual([]);
    tick(2 * 60_000);
    await evaluateRules(deps);
    tick(30 * 60_000);
    await evaluateRules(deps);
    expect(sent.map((s) => s.text)).toEqual(['lleva rato']);
  });
});

describe('Action context', () => {
  it('Telegram goes to the normal chat or the Home one, and the texts carry the variables in Spanish', async () => {
    const { ha, lights } = haSetup();
    const l = lights[0];
    ha.setState(l.id, 'off');
    const { deps, sent, tick } = await appWith(new Date(2026, 9, 19, 9, 5).getTime(), { ha });
    saveRule(deps.db, rule({
      id: 'ctx',
      triggers: [{ domain: 'casa', event: 'state_changed', entityId: l.id, from: '*', to: '*' }],
      actions: [tg('{{device}} se ha {{estado}} en {{habitación}} a las {{hora}} ({{state}}/{{zone}})'), tg('casa', { target: 'casa' }), tg('normal', { target: 'avisos' })],
    }));
    await evaluateRules(deps);
    ha.setState(l.id, 'on');
    tick(5_000);
    await evaluateRules(deps);
    expect(sent.map((s) => s.chat)).toEqual(['normal', 'casa', 'normal']);
    expect(sent[0].text).toMatch(new RegExp(`^${l.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} se ha on en .+ a las 09:0[5-9] \\(on/`));
  });

  it('interpolate keeps the old variables and accepts the new ones with accents', () => {
    expect(interpolate('{{state}} {{zone}} {{habitación}} {{habitacion}}', { state: 'on', zone: 'Cocina', 'habitación': 'Cocina', habitacion: 'Cocina' })).toBe('on Cocina Cocina Cocina');
  });

  it('all rules carry {{regla}}, {{fecha}} and {{dia}}; the state one, {{entity_id}} and {{estado_anterior}}', async () => {
    const { ha, lights } = haSetup();
    const l = lights[0];
    ha.setState(l.id, 'off');
    const { deps, sent, tick } = await appWith(new Date(2026, 9, 19, 9, 5).getTime(), { ha });
    saveRule(deps.db, rule({
      id: 'glob',
      name: 'Mi regla',
      triggers: [{ domain: 'casa', event: 'state_changed', entityId: l.id, from: '*', to: '*' }],
      actions: [tg('{{regla}}|{{fecha}}|{{dia}}|{{entity_id}}|{{estado_anterior}}|{{estado}}')],
    }));
    await evaluateRules(deps);
    ha.setState(l.id, 'on');
    tick(5_000);
    await evaluateRules(deps);
    expect(sent[0].text).toBe(`Mi regla|19/10/2026|Monday|${l.id}|off|on`);
  });

  it('interpolate does not break with keys that carry regular-expression characters', () => {
    expect(interpolate('{{a.b}} {{a+b}} {{axb}}', { 'a.b': '1', 'a+b': '2' })).toBe('1 2 {{axb}}');
  });
});
