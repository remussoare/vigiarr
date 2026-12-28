import { describe, it, expect, vi } from 'vitest';
import { makeApp } from './helpers.js';
import { generateRuleWithAi } from '../src/rules/ai.js';
import { saveConnection } from '../src/connections/store.js';
import { saveSettings } from '../src/settings/store.js';
import { saveRule } from '../src/rules/store.js';
import { createFakeHa } from '../src/casa/fake-ha.js';
import { buildCatalog } from '../src/casa/catalog.js';
import { FakeDocker } from '../src/server/docker/fake.js';
import fixture from './fixtures/ha-2026-10-16.json' with { type: 'json' };

/** Fake Claude: returns the `replies` rules in order and keeps what was sent to it. */
function claude(replies: object[]) {
  const sent: { system: string; user: string }[] = [];
  const f = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return new Response('{"data":[]}', { status: 200 });
    const b = JSON.parse(String(init.body));
    sent.push({ system: b.system, user: b.messages.at(-1).content });
    const r = replies[Math.min(sent.length - 1, replies.length - 1)];
    return new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(r) }] }), { status: 200 });
  });
  return { sent, f: f as unknown as typeof fetch };
}

async function setup() {
  const ha = createFakeHa(fixture);
  const docker = new FakeDocker([{ id: 'c1', name: 'jellyfin', image: 'jellyfin', state: 'running' }]);
  const monitor = { latest: () => ({ raid: [], disks: [], glances: { available: true, snapshot: { fs: [{ mount: '/srv/datos', percent: 71 }] } } }), tick: async () => undefined } as never;
  const { deps } = await makeApp({ ha, docker, monitor });
  deps.alertsRealtime?.stop();
  saveConnection(deps.db, deps.config.secretKey, 'claude', { url: 'https://api.anthropic.com', apiKey: 'sk-ant' });
  saveSettings(deps.db, { aiProvider: 'claude', aiModel: 'claude-haiku-5-5', aiModelFor: 'claude' } as never);
  const cat = buildCatalog(ha.snapshot(), { entities: {}, zones: {} });
  return { deps, cat };
}

const alertRule = (entityId: string) => ({
  name: 'Aviso',
  category: 'casa',
  trigger: { domain: 'casa', event: 'state_changed', entityId },
  actions: [{ type: 'alert', alert: { level: 'aviso', title: 't', detail: 'd' } }],
  explanation: 'ok',
});

describe('Automations AI: context of the whole app', () => {
  it('gives the AI zones, people, states, disks, containers, existing rules and channels', async () => {
    const { deps, cat } = await setup();
    saveRule(deps.db, { id: 'r-vieja', name: 'Regla que ya existía', description: '', category: 'casa', enabled: true, cooldownMinutes: 5, trigger: { domain: 'servidor', event: 'disk_threshold' }, conditions: [], actions: [{ type: 'alert', alert: { level: 'aviso', title: 't', detail: 'd' } }], triggerCount: 0, createdAt: 0, updatedAt: 0 });
    // A device that would not be among the first 40: if it is named, it must get through.
    const devices = Object.values(cat.devices);
    const far = devices[devices.length - 1];
    const c = claude([alertRule(far.id)]);
    await generateRuleWithAi(`avísame cuando cambie ${far.name}`, deps, c.f);
    const sys = c.sent[0].system;
    const zone = cat.floors.flatMap((f) => f.zones).find((z) => z.devices.length)!;
    expect(sys).toContain(zone.name);
    expect(sys).toContain(cat.people[0].name);
    expect(sys).toContain(far.id);
    expect(sys).toContain(`state: ${far.state}`);
    expect(sys).toContain('/srv/datos');
    expect(sys).toContain('jellyfin');
    expect(sys).toContain('Regla que ya existía');
    expect(sys).toMatch(/Telegram: (on|off)/);
  });

  it('if the AI makes up a device, the error is returned to it and it corrects itself', async () => {
    const { deps, cat } = await setup();
    const real = Object.values(cat.devices).find((d) => d.kind === 'light')!;
    const c = claude([alertRule('light.no_existe'), alertRule(real.id)]);
    const res = await generateRuleWithAi(`avísame cuando se encienda ${real.name}`, deps, c.f);
    expect(c.sent).toHaveLength(2);
    expect(c.sent[1].user).toContain('light.no_existe');
    expect(res.rule.triggers[0].entityId).toBe(real.id);
    expect(res.rule.enabled).toBe(true);
  });

  it('if it still does not exist, the rule is left disabled and explains why', async () => {
    const { deps } = await setup();
    const c = claude([alertRule('light.no_existe')]);
    const res = await generateRuleWithAi('avísame cuando se encienda la luz', deps, c.f);
    expect(res.rule.enabled).toBe(false);
    expect(res.explanation).toContain('light.no_existe');
  });

  it('a rule that moves things (garage, containers) is saved disabled so it can be reviewed', async () => {
    const { deps, cat } = await setup();
    const garage = Object.values(cat.devices).find((d) => d.kind === 'garage')!;
    const c = claude([{ name: 'Cerrar', category: 'seguridad', trigger: { domain: 'casa', event: 'everyone_left' }, actions: [{ type: 'casa_action', casa: { entityId: garage.id, action: 'close' } }], explanation: 'ok' }]);
    const res = await generateRuleWithAi('cierra el garaje al salir', deps, c.f);
    expect(res.rule.enabled).toBe(false);
    expect(res.explanation).toMatch(/Review it/i);
  });
});

describe('Automations AI: new triggers, conditions and actions', () => {
  it('generates a rule with several triggers, time, "for", conditions and new actions; if it moves things it is left disabled', async () => {
    const { deps, cat } = await setup();
    const all = Object.values(cat.devices);
    const light = all.find((d) => d.kind === 'light' && d.id.startsWith('light.') && d.caps.brightness)!;
    const climate = all.find((d) => d.kind === 'climate')!;
    const c = claude([
      {
        name: 'Luz y aire',
        category: 'casa',
        triggers: [
          { domain: 'casa', event: 'state_changed', entityId: light.id, from: '*', to: 'on', forMinutes: 10 },
          { domain: 'schedule', event: 'time', at: '23:00', weekdays: [1, 2, 3, 4, 5] },
        ],
        conditions: [{ type: 'device_state', target: climate.id, operator: '==', value: 'cool' }, { type: 'time_range', after: '22:00', before: '06:00' }],
        actions: [
          { type: 'casa_action', casa: { entityId: light.id, action: 'brightness', value: 30 } },
          { type: 'casa_action', casa: { entityId: climate.id, action: 'temperature', value: 24 } },
          { type: 'telegram', telegram: { message: '{{device}} {{estado}} a las {{hora}}', target: 'casa' } },
        ],
        explanation: 'ok',
      },
    ]);
    const res = await generateRuleWithAi('baja la luz y pon el aire a 24 a las 23:00 o si lleva 10 minutos encendida', deps, c.f);
    expect(c.sent).toHaveLength(1);
    expect(c.sent[0].system).toMatch(/forMinutes/);
    expect(c.sent[0].system).toMatch(/time_range/);
    expect(c.sent[0].system).toMatch(/\{\{habitación\}\}/);
    expect(res.rule.triggers.map((t) => t.event)).toEqual(['state_changed', 'time']);
    expect(res.rule.conditions.map((x) => x.type)).toEqual(['device_state', 'time_range']);
    expect(res.rule.actions[0].casa).toMatchObject({ action: 'brightness', value: 30 });
    expect(res.rule.enabled).toBe(false);
    expect(res.explanation).toMatch(/disabled/);
  });

  it('if the AI asks for a mode the appliance does not have, the error is returned to it and it corrects itself', async () => {
    const { deps, cat } = await setup();
    const climate = Object.values(cat.devices).find((d) => d.kind === 'climate')!;
    const rule = (value: string) => ({ name: 'Aire', category: 'casa', triggers: [{ domain: 'casa', event: 'someone_home' }], actions: [{ type: 'casa_action', casa: { entityId: climate.id, action: 'mode', value } }], explanation: 'ok' });
    const c = claude([rule('turbo'), rule('cool')]);
    const res = await generateRuleWithAi('pon el aire en frío cuando llegue alguien', deps, c.f);
    expect(c.sent).toHaveLength(2);
    expect(c.sent[1].user).toContain('turbo');
    expect(res.rule.actions[0].casa?.value).toBe('cool');
  });
});
