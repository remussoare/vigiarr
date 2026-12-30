import { describe, it, expect } from 'vitest';
import type { AutomationRule } from '@vigiarr/shared';
import { makeApp } from './helpers.js';
import { evaluateRules } from '../src/rules/evaluator.js';
import { saveRule } from '../src/rules/store.js';
import { ruleProblems } from '../src/rules/support.js';
import { saveNotificationSettings } from '../src/notifications/store.js';
import { saveSettings } from '../src/settings/store.js';
import { createFakeHa } from '../src/casa/fake-ha.js';
import { sunTimes } from '../src/rules/sun.js';
import fixture from './fixtures/ha-2026-10-16.json' with { type: 'json' };

const rule = (r: Partial<AutomationRule> & Pick<AutomationRule, 'id' | 'triggers' | 'actions'>): AutomationRule =>
  ({ name: r.id, description: '', category: 'casa', enabled: true, cooldownMinutes: 0, conditions: [], triggerCount: 0, createdAt: 0, updatedAt: 0, ...r }) as AutomationRule;
const LAT = 40.4168;
const LON = -3.7038;
const tg = { type: 'telegram' as const, telegram: { message: '{{device}} {{valor}} {{unidad}}' } };

async function setup(start: number) {
  let now = start;
  const ha = createFakeHa(fixture, { clock: () => now });
  const sent: string[] = [];
  const notificationsFetch = (async (_u: string, i: { body: string }) => (sent.push(JSON.parse(i.body).text), new Response('{}'))) as unknown as typeof fetch;
  const { deps } = await makeApp({ ha, clock: () => now, notificationsFetch });
  deps.alertsRealtime?.stop();
  saveNotificationSettings(deps.db, { telegram: { enabled: true, botToken: 't', chatId: '1', minLevel: 'grave' } } as never);
  return { deps, ha, sent, set: (t: number) => (now = t), tick: (ms: number) => (now += ms) };
}

describe('Sun', () => {
  it('computes sunrise and sunset like Home Assistant (±3 min)', () => {
    const { sunrise, sunset } = sunTimes(Date.UTC(2026, 9, 17, 12), LAT, LON);
    expect(Math.abs(sunrise - Date.parse('2026-10-17T06:27:00Z'))).toBeLessThan(3 * 60_000);
    expect(Math.abs(sunset - Date.parse('2026-10-17T17:30:52Z'))).toBeLessThan(3 * 60_000);
  });

  it('"30 min before sunset" fires once that day', async () => {
    const sunset = Date.parse('2026-10-17T17:30:52Z');
    const s = await setup(sunset - 60 * 60_000);
    saveRule(s.deps.db, rule({ id: 'sol', triggers: [{ domain: 'schedule', event: 'sun', sunEvent: 'sunset', offsetMinutes: -30 }], actions: [{ type: 'telegram', telegram: { message: 'atardece' } }] }));
    for (let i = 0; i < 60; i++) {
      await evaluateRules(s.deps);
      s.tick(60_000); // an hour of evaluations, minute by minute
    }
    expect(s.sent).toEqual(['atardece']);
  });

  it('"it is night" condition', async () => {
    const s = await setup(Date.parse('2026-10-17T22:00:00Z'));
    const r = rule({ id: 'noche', triggers: [{ domain: 'schedule', event: 'interval', intervalSeconds: 60 }], conditions: [{ type: 'sun', operator: '==', value: 'night' }], actions: [{ type: 'telegram', telegram: { message: 'noche' } }] });
    saveRule(s.deps.db, r);
    await evaluateRules(s.deps);
    s.set(Date.parse('2026-10-18T12:00:00Z'));
    await evaluateRules(s.deps);
    expect(s.sent).toEqual(['noche']);
  });

  it('falls back to settings.weatherLocation when Home Assistant is not connected', async () => {
    let now = Date.parse('2026-10-17T22:00:00Z');
    const sent: string[] = [];
    const notificationsFetch = (async (_u: string, i: { body: string }) => (sent.push(JSON.parse(i.body).text), new Response('{}'))) as unknown as typeof fetch;
    const { deps } = await makeApp({ clock: () => now, notificationsFetch });
    deps.alertsRealtime?.stop();
    saveNotificationSettings(deps.db, { telegram: { enabled: true, botToken: 't', chatId: '1', minLevel: 'grave' } } as never);
    saveSettings(deps.db, { weatherLocation: { name: 'Madrid', lat: LAT, lon: LON } });
    saveRule(deps.db, rule({ id: 'noche-openmeteo', triggers: [{ domain: 'schedule', event: 'interval', intervalSeconds: 60 }], conditions: [{ type: 'sun', operator: '==', value: 'night' }], actions: [{ type: 'telegram', telegram: { message: 'noche-om' } }] }));
    await evaluateRules(deps);
    now = Date.parse('2026-10-18T12:00:00Z');
    await evaluateRules(deps);
    expect(sent).toEqual(['noche-om']);
  });
});

describe('Numeric sensor', () => {
  const SENSOR = 'sensor.solarman_pv1_power';

  it('fires when crossing above the value, once, and can fire again after dropping and rising', async () => {
    const s = await setup(1_000_000);
    s.ha.setState(SENSOR, '100');
    saveRule(s.deps.db, rule({ id: 'num', triggers: [{ domain: 'casa', event: 'numeric_state', entityId: SENSOR, above: 2000 }], actions: [tg] }));
    await evaluateRules(s.deps);
    for (const v of ['2500', '2600', '1500', '2100']) {
      s.ha.setState(SENSOR, v);
      s.tick(5_000);
      await evaluateRules(s.deps);
    }
    expect(s.sent).toHaveLength(2);
    expect(s.sent[0]).toMatch(/ 2500 W$/);
  });

  it('"below" and "for at least"', async () => {
    const s = await setup(1_000_000);
    s.ha.setState(SENSOR, '500');
    saveRule(s.deps.db, rule({ id: 'bajo', triggers: [{ domain: 'casa', event: 'numeric_state', entityId: SENSOR, below: 100, forMinutes: 10 }], actions: [tg] }));
    await evaluateRules(s.deps);
    s.ha.setState(SENSOR, '50');
    for (let i = 0; i < 5; i++) {
      s.tick(60_000);
      await evaluateRules(s.deps);
    }
    expect(s.sent).toHaveLength(0);
    for (let i = 0; i < 7; i++) {
      s.tick(60_000);
      await evaluateRules(s.deps);
    }
    expect(s.sent).toHaveLength(1);
  });

  it('numeric sensor condition and validation (a limit is required)', async () => {
    const s = await setup(1_000_000);
    s.ha.setState(SENSOR, '3000');
    saveRule(s.deps.db, rule({ id: 'c', triggers: [{ domain: 'schedule', event: 'interval', intervalSeconds: 60 }], conditions: [{ type: 'numeric_state', operator: '==', target: SENSOR, above: 2000 }], actions: [{ type: 'telegram', telegram: { message: 'alto' } }] }));
    await evaluateRules(s.deps);
    expect(s.sent).toEqual(['alto']);
    expect(ruleProblems(rule({ id: 'x', triggers: [{ domain: 'casa', event: 'numeric_state', entityId: SENSOR }], actions: [tg] })).join(' ')).toMatch(/above.*below/);
  });
});
