import { describe, it, expect, beforeEach } from 'vitest';
import { makeApp } from './helpers.js';
import { evaluateAlerts } from '../src/alerts/engine.js';
import { evaluateRules } from '../src/rules/evaluator.js';
import { dispatchAlerts, resetSentHistory } from '../src/notifications/dispatcher.js';
import { saveNotificationSettings } from '../src/notifications/store.js';
import { saveRule } from '../src/rules/store.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, ADMIN_PASS } from './auth-helpers.js';
import { createFakeHa } from '../src/casa/fake-ha.js';
import { buildCatalog } from '../src/casa/catalog.js';
import { FakeDocker } from '../src/server/docker/fake.js';
import { adminRoutes } from '../src/app.js';
import fixture from './fixtures/ha-2026-10-16.json' with { type: 'json' };

const quietMonitor = { latest: () => ({ raid: [], disks: [] }), tick: async () => undefined } as never;

describe('Alerts: medium bugs', () => {
  beforeEach(() => resetSentHistory());

  it('quick actions point to routes that exist', async () => {
    const ha = createFakeHa(fixture);
    ha.status = () => 'down';
    const docker = new FakeDocker([{ id: 'c2', name: 'vigiarr', image: 'vigiarr', state: 'running' }]);
    docker.self = 'c2';
    const { app, deps } = await makeApp({ ha, docker, monitor: quietMonitor });
    deps.alertsRealtime?.stop();
    const alerts = (await evaluateAlerts(deps)).alerts;
    const routes = adminRoutes(app).map((r) => `${r.method} ${r.url}`);
    const match = (endpoint: string, method: string) =>
      routes.some((r) => {
        const [m, u] = r.split(' ');
        if (m !== method) return false;
        const re = new RegExp(`^${u.replace(/:[^/]+/g, '[^/]+')}$`);
        return re.test(`/api${endpoint}`);
      });
    const quick = alerts.filter((a) => a.quickAction && a.quickAction.endpoint.startsWith('/admin'));
    expect(quick.length).toBeGreaterThan(0);
    for (const a of quick) expect(match(a.quickAction!.endpoint, a.quickAction!.method ?? 'POST'), `${a.id} → ${a.quickAction!.endpoint}`).toBe(true);
  });

  it('family users do not get administrator quick actions', async () => {
    const ha = createFakeHa(fixture);
    ha.status = () => 'down';
    const { app, deps } = await makeApp({ ha, monitor: quietMonitor, docker: new FakeDocker([]) });
    deps.alertsRealtime?.stop();
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    await createUser(deps.db, { username: 'familia', password: 'clave-familia-1', role: 'familia' });
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'familia', password: 'clave-familia-1' } });
    const cookie = String(login.headers['set-cookie']).split(';')[0];
    const r = await app.inject({ method: 'GET', url: '/api/avisos', headers: { cookie } });
    expect(r.statusCode).toBe(200);
    expect(r.json().alerts.length).toBeGreaterThan(0);
    expect(r.json().alerts.some((a: { quickAction?: unknown }) => a.quickAction)).toBe(false);
  });

  it('Home Assistant "connecting" is not an outage, and the outage has a grace period', async () => {
    let now = 1_000_000;
    const ha = createFakeHa(fixture);
    let st: 'connecting' | 'down' = 'connecting';
    ha.status = () => st;
    const sent: string[] = [];
    const notificationsFetch = (async (_u: string, i: { body: string }) => (sent.push(JSON.parse(i.body).text), new Response('{}'))) as unknown as typeof fetch;
    const { deps } = await makeApp({ ha, clock: () => now, monitor: quietMonitor, docker: new FakeDocker([]), notificationsFetch });
    deps.alertsRealtime?.stop();
    saveNotificationSettings(deps.db, { telegram: { enabled: true, botToken: 't', chatId: '1', minLevel: 'grave' } } as never);
    expect((await evaluateAlerts(deps)).alerts.some((a) => a.id === 'casa:ha:down')).toBe(false);
    st = 'down';
    const down = (await evaluateAlerts(deps)).alerts.filter((a) => a.id === 'casa:ha:down');
    expect(down).toHaveLength(1);
    await dispatchAlerts(deps, down);
    expect(sent.filter((t) => t.includes('Home Assistant'))).toHaveLength(0);
    now += 3 * 60_000;
    await dispatchAlerts(deps, down);
    expect(sent.filter((t) => t.includes('Home Assistant'))).toHaveLength(1);
  });

  it('each alert carries the time it appeared, not that of each evaluation', async () => {
    let now = 1_000_000;
    const monitor = { latest: () => ({ raid: [{ state: 'degradado', device: 'md0', pattern: '[_U]' }], disks: [] }), tick: async () => undefined } as never;
    const { deps } = await makeApp({ clock: () => now, monitor, docker: new FakeDocker([]) });
    deps.alertsRealtime?.stop();
    await evaluateAlerts(deps);
    now += 60_000;
    const raid = (await evaluateAlerts(deps)).alerts.find((a) => a.id === 'servidor:raid:degradado:md0')!;
    expect(raid.timestamp).toBe(1_000_000);
  });

  it('"intrusion with empty house" does not fire for a window that was already open when leaving', async () => {
    let now = 1_000_000;
    const ha = createFakeHa(fixture);
    const cat = buildCatalog(ha.snapshot(), { entities: {}, zones: {} });
    const sensors = Object.values(cat.devices).filter((d) => ['door', 'window', 'motion', 'opening'].includes(d.attrs.deviceClass ?? ''));
    expect(sensors.length).toBeGreaterThan(1);
    const [win, motion] = sensors;
    const people = Object.keys(ha.snapshot().states).filter((id) => id.startsWith('person.'));
    for (const s of sensors) ha.setState(s.id, 'off');
    for (const p of people) ha.setState(p, 'home');
    const { deps } = await makeApp({ ha, clock: () => now, docker: new FakeDocker([]) });
    deps.alertsRealtime?.stop();
    saveRule(deps.db, { id: 'intr', name: 'Intrusión', description: '', category: 'seguridad', enabled: true, cooldownMinutes: 0, trigger: { domain: 'casa', event: 'everyone_away' }, conditions: [], actions: [{ type: 'alert', alert: { level: 'critico', title: 'Intrusión', detail: 'd' } }], triggerCount: 0, createdAt: 0, updatedAt: 0 });
    await evaluateRules(deps);
    ha.setState(win.id, 'on'); // stays open
    for (const p of people) ha.setState(p, 'not_home');
    now += 5_000;
    expect((await evaluateRules(deps)).some((a) => a.id.startsWith('rule:intr'))).toBe(false);
    ha.setState(motion.id, 'on'); // motion with the house empty
    now += 5_000;
    expect((await evaluateRules(deps)).some((a) => a.id.startsWith('rule:intr'))).toBe(true);
  });
});

describe('Alerts: permissions', () => {
  it('only the administrator dismisses or restores alerts (family users see them the same)', async () => {
    const { app, deps } = await makeApp({ monitor: quietMonitor, docker: new FakeDocker([]) });
    deps.alertsRealtime?.stop();
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    await createUser(deps.db, { username: 'familia', password: 'clave-familia-1', role: 'familia' });
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'familia', password: 'clave-familia-1' } });
    const fam = String(login.headers['set-cookie']).split(';')[0];
    expect((await app.inject({ method: 'POST', url: '/api/avisos/dismiss', headers: { cookie: fam }, payload: { id: 'x' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/avisos/reset', headers: { cookie: fam } })).statusCode).toBe(403);
    const adm = await adminCookie(app);
    expect((await app.inject({ method: 'POST', url: '/api/avisos/dismiss', headers: { cookie: adm }, payload: { id: 'x' } })).statusCode).toBe(200);
  });
});
