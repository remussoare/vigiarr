import { describe, it, expect } from 'vitest';
import type { AutomationRule } from '@vigiarr/shared';
import { makeApp } from './helpers.js';
import { evaluateRules } from '../src/rules/evaluator.js';
import { saveRule } from '../src/rules/store.js';
import { saveNotificationSettings } from '../src/notifications/store.js';
import { createFakeHa } from '../src/casa/fake-ha.js';
import { buildCatalog } from '../src/casa/catalog.js';
import { FakeDocker } from '../src/server/docker/fake.js';
import { auditLog } from '../src/db/schema.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, ADMIN_PASS } from './auth-helpers.js';
import fixture from './fixtures/ha-2026-10-16.json' with { type: 'json' };

const rule = (r: Partial<AutomationRule> & Pick<AutomationRule, 'id' | 'trigger' | 'actions'>): AutomationRule => ({
  name: r.id,
  description: '',
  category: 'hibrido',
  enabled: true,
  cooldownMinutes: 0,
  conditions: [],
  triggerCount: 0,
  createdAt: 0,
  updatedAt: 0,
  ...r,
});

function telegramRecorder() {
  const sent: string[] = [];
  const f = (async (_u: string, init: { body: string }) => {
    await new Promise((r) => setTimeout(r, 10));
    sent.push(JSON.parse(init.body).text);
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
  return { sent, f };
}

function haWithSpy() {
  const ha = createFakeHa(fixture);
  const calls: string[] = [];
  const orig = ha.callService.bind(ha);
  ha.callService = async (d, s, data, id) => {
    calls.push(`${d}.${s}:${id}`);
    return orig(d, s, data, id);
  };
  const cat = buildCatalog(ha.snapshot(), { entities: {}, zones: {} });
  const light = Object.values(cat.devices).find((d) => d.kind === 'light' && d.id.startsWith('light.'))!;
  const garage = Object.values(cat.devices).find((d) => d.kind === 'garage');
  return { ha, calls, light, garage };
}

async function appWith(over: Parameters<typeof makeApp>[0] = {}) {
  let now = 1_000_000;
  const tg = telegramRecorder();
  const { app, deps } = await makeApp({ clock: () => now, notificationsFetch: tg.f, ...over });
  deps.alertsRealtime?.stop();
  saveNotificationSettings(deps.db, { telegram: { enabled: true, botToken: 't', chatId: '1', minLevel: 'grave' } } as never);
  return { app, deps, sent: tg.sent, tick: (ms: number) => (now += ms) };
}

describe('Automations: firing on change', () => {
  it('premiere: does not announce what was already there, announces the new once and never repeats it', async () => {
    let recent = [{ id: 'jellyfin-1', title: 'Dune', type: 'movie', mediaSource: 'jellyfin' }];
    const mediaService = { getOverview: async () => ({ recentlyAdded: recent }) } as never;
    const { deps, sent, tick } = await appWith({ mediaService });
    saveRule(deps.db, rule({ id: 'estreno', category: 'media', trigger: { domain: 'media', event: 'jellyfin_item_added', mediaSource: 'jellyfin' }, actions: [{ type: 'telegram', telegram: { message: 'Nueva: {{title}}' } }, { type: 'alert', alert: { level: 'info', title: 'Estreno {{title}}', detail: 'ya está' } }] }));
    await evaluateRules(deps);
    expect(sent).toEqual([]);
    recent = [{ id: 'jellyfin-2', title: 'Tom & Jerry <2>', type: 'movie', mediaSource: 'jellyfin' }, ...recent];
    tick(5_000);
    const first = await evaluateRules(deps);
    for (let i = 0; i < 5; i++) {
      tick(6 * 60_000);
      await evaluateRules(deps);
    }
    expect(sent).toEqual(['Nueva: Tom &amp; Jerry &lt;2&gt;']);
    // The premiere alert is an event: it stays a day in the alerts center and then disappears.
    expect(first.map((a) => a.id)).toContain('rule:event:estreno:jellyfin-2');
    tick(25 * 60 * 60_000);
    expect((await evaluateRules(deps)).some((a) => a.id.startsWith('rule:event:estreno'))).toBe(false);
  });

  it('"when it turns on": acts on turning on, not while it stays on nor for what was already on at startup', async () => {
    const { ha, light } = haWithSpy();
    ha.setState(light.id, 'on');
    const { deps, sent, tick } = await appWith({ ha });
    saveRule(deps.db, rule({ id: 'luz', trigger: { domain: 'casa', event: 'state_changed', entityId: light.id }, actions: [{ type: 'telegram', telegram: { message: 'Luz encendida' } }, { type: 'alert', alert: { level: 'aviso', title: 'Luz', detail: 'encendida' } }] }));
    const boot = await evaluateRules(deps);
    expect(sent).toEqual([]);
    expect(boot.map((a) => a.id)).toContain(`rule:luz:${light.id}`); // the alert is shown while it is on
    ha.setState(light.id, 'off');
    tick(5_000);
    expect((await evaluateRules(deps)).some((a) => a.id.startsWith('rule:luz'))).toBe(false);
    ha.setState(light.id, 'on');
    for (let i = 0; i < 4; i++) {
      tick(6 * 60_000);
      await evaluateRules(deps);
    }
    expect(sent).toEqual(['Luz encendida']);
  });

  it('two simultaneous evaluations run the action only once', async () => {
    const { ha, light } = haWithSpy();
    ha.setState(light.id, 'off');
    const { deps, sent, tick } = await appWith({ ha });
    saveRule(deps.db, rule({ id: 'luz', trigger: { domain: 'casa', event: 'state_changed', entityId: light.id }, actions: [{ type: 'telegram', telegram: { message: 'Luz encendida' } }] }));
    await evaluateRules(deps);
    ha.setState(light.id, 'on');
    tick(5_000);
    await Promise.all([evaluateRules(deps), evaluateRules(deps)]);
    expect(sent).toEqual(['Luz encendida']);
  });

  it('a rule with a device id that does not exist does not pick another "similar" one', async () => {
    const { ha, calls, light } = haWithSpy();
    ha.setState(light.id, 'off');
    const { deps, tick } = await appWith({ ha });
    const fake = `${light.id}_no_existe`;
    saveRule(deps.db, rule({ id: 'x', trigger: { domain: 'casa', event: 'state_changed', entityId: light.id.split('.')[1].slice(0, 4) }, actions: [{ type: 'casa_action', casa: { entityId: fake, action: 'turn_off' } }] }));
    await evaluateRules(deps);
    ha.setState(light.id, 'on');
    tick(5_000);
    expect(await evaluateRules(deps)).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('"everyone out" fires once when the house becomes empty and closes the garage without asking for confirmation', async () => {
    const { ha, calls, garage } = haWithSpy();
    expect(garage).toBeDefined();
    const people = Object.keys(ha.snapshot().states).filter((id) => id.startsWith('person.'));
    for (const p of people) ha.setState(p, 'home');
    ha.setState(garage!.id, 'open');
    const { deps, tick } = await appWith({ ha });
    saveRule(deps.db, rule({ id: 'garaje', trigger: { domain: 'casa', event: 'everyone_left' }, actions: [{ type: 'casa_action', casa: { entityId: garage!.id, action: 'close' } }] }));
    await evaluateRules(deps);
    for (const p of people) ha.setState(p, 'not_home');
    for (let i = 0; i < 3; i++) {
      tick(20 * 60_000);
      await evaluateRules(deps);
    }
    expect(calls).toEqual([`cover.close_cover:${garage!.id}`]);
  });
});

describe('Automations: actions through the same paths as the panel', () => {
  it('restarts the container that went down (not another), with audit and without touching Vigiarr', async () => {
    const docker = new FakeDocker([
      { id: 'c1', name: 'redis', image: 'redis', state: 'running' },
      { id: 'c2', name: 'vigiarr', image: 'vigiarr', state: 'running' },
    ]);
    docker.self = 'c2';
    const { deps, tick } = await appWith({ docker });
    saveRule(deps.db, rule({ id: 'reanimar', category: 'docker', trigger: { domain: 'docker', event: 'container_down' }, actions: [{ type: 'docker_restart', docker: { containerName: '{{container}}', action: 'restart' } }] }));
    await evaluateRules(deps);
    docker.containers.get('c1')!.state = 'exited';
    docker.containers.get('c1')!.exitCode = 1;
    docker.containers.get('c2')!.state = 'exited';
    docker.containers.get('c2')!.exitCode = 1;
    tick(5_000);
    await evaluateRules(deps);
    const restarted = docker.calls.filter((c) => c.method === 'restart').map((c) => c.args[0]);
    expect(restarted).toEqual(['c1']);
    const audit = deps.db.select().from(auditLog).all().filter((r) => r.action === 'docker.restart');
    expect(audit.map((r) => [r.target, r.userId])).toEqual([['container:redis', null]]);
  });

  it('pausing downloads really does something and cleaning with Cleanuparr (which no longer exists) fails without pretending', async () => {
    const done: string[] = [];
    const mediaService = {
      getOverview: async () => ({ recentlyAdded: [] }),
      toggleAllDownloads: async (pause: boolean) => (done.push(pause ? 'pausa' : 'reanuda'), []),
    } as never;
    const monitor = { latest: () => ({ raid: [], disks: [], glances: { available: true, snapshot: { fs: [{ mount: '/data', percent: 50 }] } } }), tick: async () => undefined } as never;
    let pct = 50;
    const { deps, tick } = await appWith({ mediaService, monitor });
    saveRule(deps.db, rule({ id: 'disco', category: 'servidor', trigger: { domain: 'servidor', event: 'disk_threshold', threshold: 90 }, actions: [{ type: 'media_pause_torrents' }, { type: 'cleanup_run' }] }));
    await evaluateRules(deps, { fs: [{ mount: '/data', percent: pct }] });
    pct = 95;
    tick(5_000);
    await evaluateRules(deps, { fs: [{ mount: '/data', percent: pct }] });
    // "cleanup_run" fails with its message (it is kept in the log), but the other actions are done
    expect(done).toEqual(['pausa']);
  });

  it('on save, what the engine cannot do is rejected', async () => {
    const { app, deps } = await appWith();
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);
    const bad = rule({ id: 'mala', trigger: { domain: 'casa', event: 'cron' }, actions: [{ type: 'alert', alert: { level: 'aviso', title: 't', detail: 'd' } }] });
    const r = await app.inject({ method: 'POST', url: '/api/admin/rules', headers: { cookie }, payload: { rule: bad } });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toContain('cron');
  });
});

import { toggleRule, getRule } from '../src/rules/store.js';

describe('Automations: saving', () => {
  it('enabling with the switch also updates the rule YAML', async () => {
    const { deps } = await appWith();
    saveRule(deps.db, rule({ id: 'r', enabled: false, trigger: { domain: 'servidor', event: 'disk_threshold' }, actions: [{ type: 'alert', alert: { level: 'aviso', title: 't', detail: 'd' } }] }));
    toggleRule(deps.db, 'r', true);
    expect(getRule(deps.db, 'r')!.yaml).toMatch(/enabled: true/);
  });

  it('saving with JSON does not leave an old YAML', async () => {
    const { deps } = await appWith();
    const r = rule({ id: 'r', trigger: { domain: 'servidor', event: 'disk_threshold', threshold: 80 }, actions: [{ type: 'alert', alert: { level: 'aviso', title: 't', detail: 'd' } }] });
    saveRule(deps.db, { ...r, yaml: 'threshold: 50' });
    expect(getRule(deps.db, 'r')!.yaml).toMatch(/threshold: 80/);
  });

  it('does not allow enabling an incomplete rule (e.g. a template without a device)', async () => {
    const { app, deps } = await appWith();
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);
    saveRule(deps.db, rule({ id: 'inc', enabled: false, trigger: { domain: 'casa', event: 'state_changed' }, actions: [{ type: 'alert', alert: { level: 'aviso', title: 't', detail: 'd' } }] }));
    const r = await app.inject({ method: 'PATCH', url: '/api/admin/rules/inc/toggle', headers: { cookie }, payload: { enabled: true } });
    expect(r.statusCode).toBe(400);
    expect(getRule(deps.db, 'inc')!.enabled).toBe(false);
  });
});

import { getTemplatesWithYaml } from '../src/rules/templates.js';

describe('Templates', () => {
  it('templates carry no device or container names from a specific house', () => {
    const tpl = JSON.stringify(getTemplatesWithYaml().map((t) => [t.triggers, t.actions]));
    expect(tpl).not.toMatch(/cover\.garaje|"homeassistant"/);
  });
});

import { listRules } from '../src/rules/store.js';
import { settings as settingsTable } from '../src/db/schema.js';

describe('Templates', () => {
  it('a new installation starts with no rules: templates are only in "Templates"', async () => {
    const { deps } = await appWith();
    expect(listRules(deps.db)).toEqual([]);
  });

  it('templates seeded earlier and never touched are removed; the ones you touched stay', async () => {
    const { deps } = await appWith();
    const seeded = getTemplatesWithYaml().map((t) => ({ ...t, createdAt: 5, updatedAt: 5 }));
    seeded[1] = { ...seeded[1], enabled: true, updatedAt: 9 }; // you enabled it
    deps.db.insert(settingsTable).values({ key: 'automation.rules', value: seeded as never }).run();
    expect(listRules(deps.db).map((r) => r.id)).toEqual([seeded[1].id]);
  });
});

describe('"State changes" trigger in the Home Assistant style (from / to)', () => {
  it('"to: any" alerts on every change, turning on and off, with no wait by default', async () => {
    const { ha, light } = haWithSpy();
    ha.setState(light.id, 'off');
    const { deps, sent, tick } = await appWith({ ha });
    saveRule(deps.db, rule({ id: 'cambios', cooldownMinutes: 0, trigger: { domain: 'casa', event: 'state_changed', entityId: light.id, to: '*' }, actions: [{ type: 'telegram', telegram: { message: '{{device}}: {{state}}' } }] }));
    await evaluateRules(deps);
    for (const st of ['on', 'off', 'on']) {
      ha.setState(light.id, st);
      tick(20_000);
      await evaluateRules(deps);
    }
    tick(20_000);
    await evaluateRules(deps); // no changes: nothing
    expect(sent).toHaveLength(3);
    expect(sent[1]).toContain(': off');
  });

  it('"from: off, to: on" only fires on that transition', async () => {
    const { ha, light } = haWithSpy();
    ha.setState(light.id, 'off');
    const { deps, sent, tick } = await appWith({ ha });
    saveRule(deps.db, rule({ id: 'enc', cooldownMinutes: 0, trigger: { domain: 'casa', event: 'state_changed', entityId: light.id, from: 'off', to: 'on' }, actions: [{ type: 'telegram', telegram: { message: 'encendida' } }] }));
    await evaluateRules(deps);
    for (const st of ['on', 'off', 'unavailable', 'on']) {
      ha.setState(light.id, st);
      tick(20_000);
      await evaluateRules(deps);
    }
    expect(sent).toEqual(['encendida']);
  });
});
