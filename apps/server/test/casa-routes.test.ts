import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { adminCookie, loginCookie, ADMIN_PASS, FAMILY_PASS } from './auth-helpers.js';
import { createUser } from '../src/users/repo.js';
import { createFakeHa } from '../src/casa/fake-ha.js';
import { createHub } from '../src/realtime/hub.js';
import { listAudit } from '../src/audit/log.js';
import fixture from './fixtures/ha-2026-10-16.json' with { type: 'json' };
import { applyDemoCasaSettings } from '../src/casa/demo-settings.js';

async function setup() {
  const ha = createFakeHa(fixture);
  const hub = createHub();
  const { app, deps } = await makeApp({ ha, hub });
  applyDemoCasaSettings(deps.db);
  await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
  await createUser(deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
  const admin = await adminCookie(app);
  const family = await loginCookie(app, 'ana', FAMILY_PASS);
  const post = (url: string, cookie: string, payload?: unknown) => app.inject({ method: 'POST', url, headers: { cookie }, payload: payload as object });
  return { app, deps, ha, hub, admin, family, post };
}

describe('Home API', () => {
  it('GET /api/casa returns the catalog; no session 401', async () => {
    const { app, family } = await setup();
    expect((await app.inject({ method: 'GET', url: '/api/casa' })).statusCode).toBe(401);
    const r = await app.inject({ method: 'GET', url: '/api/casa', headers: { cookie: family } });
    expect(r.statusCode).toBe(200);
    expect(r.json().status).toBe('connected');
    expect(r.json().floors).toHaveLength(3);
  });

  it('without Home Assistant configured: {status: unset}', async () => {
    const { app, deps } = await makeApp();
    await createUser(deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const c = await loginCookie(app, 'ana', FAMILY_PASS);
    expect((await app.inject({ method: 'GET', url: '/api/casa', headers: { cookie: c } })).json()).toMatchObject({ status: 'unset', floors: [] });
  });

  it('family user turns on a visible light and it is recorded in audit and in Activity', async () => {
    const { deps, ha, family, post } = await setup();
    const r = await post('/api/casa/action', family, { entityId: 'switch.luz_centro_salon', action: 'on' });
    expect(r.statusCode).toBe(200);
    expect(ha.snapshot().states['switch.luz_centro_salon'].state).toBe('on');
    const a = listAudit(deps.db, { limit: 5 }).find((x) => x.action === 'casa.action')!;
    expect(a).toMatchObject({ target: 'switch.luz_centro_salon', details: { action: 'on', value: null } });
    const feed = await (await import('../src/server/activity/store.js')).activityFeed(deps, 'admin', { historyLimit: 5 });
    expect(feed.history.some((i) => i.kind === 'casa' && /Salón · Centro/.test(i.title))).toBe(true);
  });

  it('the Activity title does not repeat the zone if the device name already contains it', async () => {
    const { deps, family, post } = await setup();
    await post('/api/casa/action', family, { entityId: 'switch.luz_cocina', action: 'on' });
    const feed = (await import('../src/server/activity/store.js')).activityFeed(deps, 'admin', { historyLimit: 5 });
    const t = feed.history.find((i) => i.kind === 'casa')!.title;
    expect(t).toMatch(/^Cocina · Turn on$/);
  });

  it('403 on hidden, unknown or not-allowed-type entities', async () => {
    const { family, post } = await setup();
    for (const entityId of ['switch.puerta_garaje', 'camera.calle', 'switch.dormitorio_aire_acondicionado_dormitorio_beeper', 'sensor.solarman_battery_soc', 'light.no_existe']) {
      const r = await post('/api/casa/action', family, { entityId, action: 'on' });
      expect(r.statusCode, entityId).toBe(403);
      expect(r.json().error).toBe('not_allowed');
    }
    // action that does not exist for that type
    expect((await post('/api/casa/action', family, { entityId: 'cover.tv_salon', action: 'on' })).statusCode).toBe(403);
    // brightness on a light that does not support it
    expect((await post('/api/casa/action', family, { entityId: 'switch.luz_centro_salon', action: 'brightness', value: 50 })).statusCode).toBe(403);
  });

  it('the garage without confirm gives 400 and with confirm opens', async () => {
    const { ha, family, post } = await setup();
    const r = await post('/api/casa/action', family, { entityId: 'cover.puerta_garaje', action: 'open' });
    expect(r.statusCode).toBe(400);
    expect(ha.snapshot().states['cover.puerta_garaje'].state).toBe('closed');
    const ok = await post('/api/casa/action', family, { entityId: 'cover.puerta_garaje', action: 'open', confirm: true });
    expect(ok.statusCode).toBe(200);
    expect(ha.snapshot().states['cover.puerta_garaje'].state).toBe('opening');
    ha.stop();
  });

  it('temperature out of range → 400; within range, rounded to the step', async () => {
    const { ha, family, post } = await setup();
    const id = 'climate.netatmo_smart_thermostat';
    expect((await post('/api/casa/action', family, { entityId: id, action: 'temperature', value: 50 })).statusCode).toBe(400);
    expect((await post('/api/casa/action', family, { entityId: id, action: 'temperature', value: 21.3 })).statusCode).toBe(200);
    expect(ha.snapshot().states[id].attributes.temperature).toBe(21.5);
    expect((await post('/api/casa/action', family, { entityId: id, action: 'mode', value: 'cool' })).statusCode).toBe(400);
  });

  it('blind: position and order; turn off lights by zone, floor and all', async () => {
    const { ha, family, post } = await setup();
    expect((await post('/api/casa/action', family, { entityId: 'cover.tv_salon', action: 'position', value: 30 })).statusCode).toBe(200);
    expect(ha.snapshot().states['cover.tv_salon'].attributes.current_position).toBe(30);
    for (const id of ['switch.luz_centro_salon', 'switch.luz_cocina', 'switch.luz_valla']) ha.setState(id, 'on');
    const z = await post('/api/casa/zone/salon/off', family);
    expect(z.json()).toMatchObject({ count: 2 }); // Terrace (also part of the living room) was on
    expect(ha.snapshot().states['switch.luz_centro_salon'].state).toBe('off');
    expect(ha.snapshot().states['switch.luz_cocina'].state).toBe('on');
    expect((await post('/api/casa/floor/planta_baja/off', family)).json().count).toBe(1);
    expect((await post('/api/casa/lights/off', family)).json().count).toBe(1); // the fence (outdoor)
    expect((await post('/api/casa/zone/nada/off', family)).statusCode).toBe(404);
  });

  it('turning off lights (zone, floor and whole house) is recorded in Activity with the number of lights turned off', async () => {
    const { deps, ha, family, post } = await setup();
    for (const id of ['switch.luz_centro_salon', 'switch.luz_cocina', 'switch.luz_valla']) ha.setState(id, 'on');
    await post('/api/casa/zone/salon/off', family);
    await post('/api/casa/floor/planta_baja/off', family);
    await post('/api/casa/lights/off', family);
    const { activityFeed } = await import('../src/server/activity/store.js');
    const titles = activityFeed(deps, 'family', { historyLimit: 10 }).history.filter((i) => i.kind === 'casa').map((i) => i.title).reverse();
    expect(titles).toEqual(['Turn off lights · Salón · 2 off', expect.stringMatching(/^Turn off lights · .+ · 1 off$/), 'Turn off lights · Whole house · 1 off']);
  });

  it('quick access: any marked device (the garage asks for confirm, the scene is activated, a light is turned on/off)', async () => {
    const { app, ha, admin, family, post } = await setup();
    await app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { cookie: admin }, payload: { casaQuick: ['lights-off', 'cover.puerta_garaje', 'scene.activa_ver_pelicula', 'switch.termo'] } });
    const g = encodeURIComponent('cover.puerta_garaje');
    expect((await post(`/api/casa/quick/${g}`, family, {})).statusCode).toBe(400);
    expect((await post(`/api/casa/quick/${g}`, family, { confirm: true })).statusCode).toBe(200);
    expect(ha.snapshot().states['cover.puerta_garaje'].state).toBe('opening');
    ha.setState('switch.luz_tv_salon', 'on');
    expect((await post(`/api/casa/quick/${encodeURIComponent('scene.activa_ver_pelicula')}`, family)).statusCode).toBe(200);
    expect(ha.snapshot().states['switch.luz_tv_salon'].state).toBe('off');
    expect((await post(`/api/casa/quick/${encodeURIComponent('switch.termo')}`, family)).statusCode).toBe(200);
    expect(ha.snapshot().states['switch.termo'].state).toBe('on');
    // Not marked → 403
    expect((await post(`/api/casa/quick/${encodeURIComponent('switch.depuradora')}`, family)).statusCode).toBe(403);
    const quick = (await app.inject({ method: 'GET', url: '/api/casa', headers: { cookie: family } })).json().quick;
    expect(quick.map((q: any) => [q.id, q.kind])).toEqual([['lights-off', 'lights-off'], ['cover.puerta_garaje', 'garage'], ['scene.activa_ver_pelicula', 'scene'], ['switch.termo', 'toggle']]);
    ha.stop();
  });

  it('camera: image without cache; hidden or unknown → 404', async () => {
    const { app, family } = await setup();
    const r = await app.inject({ method: 'GET', url: '/api/casa/camera/camera.calle.jpg', headers: { cookie: family } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(String(r.headers['content-type'])).toMatch(/image\//);
    expect((await app.inject({ method: 'GET', url: '/api/casa/camera/camera.camara_jardin_2_sd.jpg', headers: { cookie: family } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/casa/camera/light.lampara_derecha.jpg', headers: { cookie: family } })).statusCode).toBe(404);
  });

  it('Home Assistant down: the action responds 502 and does not break', async () => {
    const { ha, family, post } = await setup();
    ha.callService = async () => { throw new Error('ha_down'); };
    expect((await post('/api/casa/action', family, { entityId: 'switch.luz_centro_salon', action: 'on' })).statusCode).toBe(502);
  });

  it('publishes casa.state after a simulator change', async () => {
    const { ha, hub } = await setup();
    const got: any[] = [];
    const ws = { readyState: 1, OPEN: 1, send: (m: string) => got.push(JSON.parse(m)) } as any;
    const c = hub.add(ws, 'family');
    c.topics.add('casa.state');
    ha.setState('switch.luz_centro_salon', 'on');
    ha.setState('switch.luz_cocina', 'on');
    await new Promise((r) => setTimeout(r, 450));
    expect(got).toHaveLength(1); // the two signals are merged into one
    expect(got[0].topic).toBe('casa.state');
    expect(got[0].payload.devices['switch.luz_centro_salon'].state).toBe('on');
  });
});

describe('Home API (admin)', () => {
  it('admin routes give 403 to family users', async () => {
    const { app, family } = await setup();
    for (const [method, url] of [['GET', '/api/admin/casa/devices'], ['GET', '/api/admin/casa/zones'], ['GET', '/api/admin/casa/sensors'], ['PATCH', '/api/admin/casa/entity/switch.luz_cocina'], ['PATCH', '/api/admin/casa/zone/salon'], ['POST', '/api/admin/casa/entity/add-all-new']] as const) {
      const r = await app.inject({ method, url, headers: { cookie: family }, payload: method === 'PATCH' ? {} : undefined });
      expect(r.statusCode, url).toBe(403);
    }
  });

  it('Devices: classification, settings, "new" and orphans', async () => {
    const { app, admin } = await setup();
    const call = (method: 'GET' | 'PATCH' | 'POST', url: string, payload?: object) => app.inject({ method, url, headers: { cookie: admin }, payload });
    let list = (await call('GET', '/api/admin/casa/devices')).json();
    const luz = list.devices.find((d: any) => d.id === 'switch.luz_centro_salon');
    expect(luz).toMatchObject({ kind: 'light', zoneName: 'Salón', visible: true, isNew: true, found: true });
    expect(list.devices.find((d: any) => d.id === 'camera.camara_jardin_2_sd')).toMatchObject({ visible: false });
    expect((await call('PATCH', '/api/admin/casa/entity/switch.luz_centro_salon', { name: 'Techo', hidden: 1 })).statusCode).toBe(200);
    expect((await call('PATCH', '/api/admin/casa/entity/x', { kind: 'nada' })).statusCode).toBe(400);
    list = (await call('GET', '/api/admin/casa/devices')).json();
    expect(list.devices.find((d: any) => d.id === 'switch.luz_centro_salon')).toMatchObject({ name: 'Techo', visible: false });
    // an appliance with settings whose entity no longer exists in Home Assistant is left as "not found"
    await call('PATCH', '/api/admin/casa/entity/light.borrada', { name: 'Vieja' });
    list = (await call('GET', '/api/admin/casa/devices')).json();
    expect(list.devices.find((d: any) => d.id === 'light.borrada')).toMatchObject({ found: false, state: 'not found' });
    expect((await call('POST', '/api/admin/casa/entity/add-all-new')).json().added).toBeGreaterThan(10);
    expect(((await app.inject({ method: 'GET', url: '/api/casa', headers: { cookie: admin } })).json() as any).devices['switch.luz_cocina'].isNew).toBe(false);
  });

  it('Devices includes those without an automatic type (so they can be added) and not the technical ones', async () => {
    const { app, admin } = await setup();
    const call = (method: 'GET' | 'PATCH', url: string, payload?: object) => app.inject({ method, url, headers: { cookie: admin }, payload });
    let list = (await call('GET', '/api/admin/casa/devices')).json().devices;
    expect(list.find((d: any) => d.id === 'media_player.safari_iphone')).toMatchObject({ kind: null, visible: false });
    expect(list.some((d: any) => d.id.startsWith('update.') || d.id.startsWith('button.'))).toBe(false);
    // Adding it: type + zone → it shows up in the house
    await call('PATCH', '/api/admin/casa/entity/media_player.safari_iphone', { kind: 'media', zone: 'salon' });
    list = (await call('GET', '/api/admin/casa/devices')).json().devices;
    expect(list.find((d: any) => d.id === 'media_player.safari_iphone')).toMatchObject({ kind: 'media', visible: true, zoneName: 'Salón' });
  });

  it('sensors for choosing the energy ones', async () => {
    const { app, admin } = await setup();
    const r = (await app.inject({ method: 'GET', url: '/api/admin/casa/sensors', headers: { cookie: admin } })).json();
    expect(r.sensors.find((s: any) => s.id === 'sensor.solarman_battery_soc')).toMatchObject({ unit: '%', deviceClass: 'battery' });
    expect(r.defaults.batW).toBe('sensor.solarman_battery_power');
    expect(r.fields).toContain('evW');
  });

  it('Zones: renaming and moving to another floor shows in /api/casa', async () => {
    const { app, admin } = await setup();
    await app.inject({ method: 'PATCH', url: '/api/admin/casa/zone/calle', headers: { cookie: admin }, payload: { name: 'Acera', floor: 'planta_baja' } });
    const cat = (await app.inject({ method: 'GET', url: '/api/casa', headers: { cookie: admin } })).json();
    expect(cat.floors.find((f: any) => f.id === 'planta_baja').zones.map((z: any) => z.name)).toContain('Acera');
    const zs = (await app.inject({ method: 'GET', url: '/api/admin/casa/zones', headers: { cookie: admin } })).json().zones;
    expect(zs.find((z: any) => z.id === 'bano')).toMatchObject({ mergedInto: 'dormitorio' });
  });

  it('Settings receives the Home Assistant floors and marks which are outdoor; it is changed with casaOutdoor', async () => {
    const { app, admin } = await setup();
    const get = async () => (await app.inject({ method: 'GET', url: '/api/admin/casa/zones', headers: { cookie: admin } })).json().floors;
    expect(await get()).toEqual([{ id: 'planta_baja', name: 'Planta Baja', outdoor: false }, { id: 'planta_alta', name: 'Planta Alta', outdoor: false }, { id: 'exterior', name: 'Exterior', outdoor: true }]);
    const put = await app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { cookie: admin }, payload: { casaOutdoor: [] } });
    expect(put.statusCode).toBe(200);
    expect((await get()).every((f: any) => !f.outdoor)).toBe(true);
    const cat = (await app.inject({ method: 'GET', url: '/api/casa', headers: { cookie: admin } })).json();
    expect(cat.floors.every((f: any) => f.outdoor === false)).toBe(true);
  });

  it('quick access configurable from the settings', async () => {
    const { app, admin, post } = await setup();
    const put = await app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { cookie: admin }, payload: { casaQuick: ['lights-off'] } });
    expect(put.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/casa', headers: { cookie: admin } })).json().quick.map((q: any) => q.id)).toEqual(['lights-off']);
    expect((await post(`/api/casa/quick/${encodeURIComponent('cover.puerta_garaje')}`, admin, { confirm: true })).statusCode).toBe(403);
  });
});
