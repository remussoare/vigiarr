import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { demoHa } from '../src/server/demo.js';
import { demoDocker } from './docker-fixtures.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, ADMIN_PASS } from './auth-helpers.js';
import type { AlertsSummary } from '@vigiarr/shared';

async function setup(opts: { haSnap?: any; haStatus?: any } = {}) {
  const dHa = demoHa();
  const docker = demoDocker();
  const ha = {
    ...dHa.ha,
    status: () => opts.haStatus ?? 'connected',
    snapshot: () => opts.haSnap ?? dHa.ha.snapshot(),
  };

  const { app, deps } = await makeApp({
    docker,
    ha: ha as any,
  });

  await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
  const cookie = await adminCookie(app);
  const req = (method: string, url: string, payload?: unknown) =>
    app.inject({
      method: method as any,
      url,
      headers: { cookie },
      payload: payload as any,
    });

  return { app, deps, req, ha };
}

describe('Alerts Center (/api/avisos)', () => {
  it('no problems: returns an empty or clean list with total 0 or info', async () => {
    const s = await setup();
    const res = await s.req('GET', '/api/avisos');
    expect(res.statusCode).toBe(200);
    const body: AlertsSummary = res.json();
    expect(body.criticos).toBe(0);
    expect(body.graves).toBe(0);
  });

  it('detects a water leak (moisture) as critical in a generic way', async () => {
    const dHa = demoHa();
    const snap = dHa.ha.snapshot();
    // We add a generic flood sensor of any brand
    snap.states['binary_sensor.fuga_cocina'] = {
      entity_id: 'binary_sensor.fuga_cocina',
      state: 'on',
      attributes: {
        friendly_name: 'Sensor Agua Cocina',
        device_class: 'moisture',
      },
    };
    snap.entities.push({
      entity_id: 'binary_sensor.fuga_cocina',
      area_id: 'cocina',
      device_id: 'dev_water_1',
      disabled_by: null,
      hidden_by: null,
      entity_category: null,
      name: 'Sensor Agua Cocina',
    });

    const s = await setup({ haSnap: snap });
    const res = await s.req('GET', '/api/avisos');
    expect(res.statusCode).toBe(200);
    const body: AlertsSummary = res.json();
    expect(body.criticos).toBeGreaterThanOrEqual(1);

    const alert = body.alerts.find((a) => a.id === 'casa:moisture:binary_sensor.fuga_cocina');
    expect(alert).toBeDefined();
    expect(alert?.level).toBe('critico');
    expect(alert?.source).toBe('casa');
    expect(alert?.icon).toBe('water_damage');
    expect(alert?.title).toContain('Water leak');
    expect(alert?.href).toBe('/casa/seguridad');
  });

  it('detects smoke as critical', async () => {
    const dHa = demoHa();
    const snap = dHa.ha.snapshot();
    snap.states['binary_sensor.detector_humo'] = {
      entity_id: 'binary_sensor.detector_humo',
      state: 'on',
      attributes: {
        friendly_name: 'Detector Humo Salón',
        device_class: 'smoke',
      },
    };
    snap.entities.push({
      entity_id: 'binary_sensor.detector_humo',
      area_id: 'salon',
      device_id: 'dev_smoke_1',
      disabled_by: null,
      hidden_by: null,
      entity_category: null,
      name: 'Detector Humo Salón',
    });

    const s = await setup({ haSnap: snap });
    const res = await s.req('GET', '/api/avisos');
    const body: AlertsSummary = res.json();
    const alert = body.alerts.find((a) => a.id === 'casa:smoke:binary_sensor.detector_humo');
    expect(alert).toBeDefined();
    expect(alert?.level).toBe('critico');
    expect(alert?.icon).toBe('detector_smoke');
  });

  it('detects low battery (< 15%) on devices as a warning', async () => {
    const dHa = demoHa();
    const snap = dHa.ha.snapshot();
    // We modify a real classified device (cover.cocina) so that it has 10% battery
    if (snap.states['cover.cocina']) {
      snap.states['cover.cocina'].attributes.battery_level = 10;
    }

    const s = await setup({ haSnap: snap });
    const res = await s.req('GET', '/api/avisos');
    const body: AlertsSummary = res.json();
    const batAlert = body.alerts.find((a) => a.id.startsWith('casa:battery:'));
    expect(batAlert).toBeDefined();
    expect(batAlert?.level).toBe('aviso');
    expect(batAlert?.icon).toBe('battery_alert');
    expect(batAlert?.title).toContain('10%');
  });

  it('detects a Home Assistant outage as serious', async () => {
    const s = await setup({ haStatus: 'down' });
    const res = await s.req('GET', '/api/avisos');
    const body: AlertsSummary = res.json();
    const alert = body.alerts.find((a) => a.id === 'casa:ha:down');
    expect(alert).toBeDefined();
    expect(alert?.level).toBe('grave');
    expect(alert?.icon).toBe('cloud_off');
  });

  it('/api/avisos/count returns the correct count', async () => {
    const s = await setup({ haStatus: 'down' });
    const res = await s.req('GET', '/api/avisos/count');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.graves).toBeGreaterThanOrEqual(1);
    expect(body.total).toBeGreaterThanOrEqual(1);
  });

  it('allows dismissing alerts with /api/avisos/dismiss and restoring with reset', async () => {
    const s = await setup({ haStatus: 'down' });
    const r1 = await s.req('GET', '/api/avisos');
    expect(r1.json().alerts.some((a: any) => a.id === 'casa:ha:down')).toBe(true);

    const dRes = await s.req('POST', '/api/avisos/dismiss', { id: 'casa:ha:down' });
    expect(dRes.statusCode).toBe(200);

    const r2 = await s.req('GET', '/api/avisos');
    expect(r2.json().alerts.some((a: any) => a.id === 'casa:ha:down')).toBe(false);

    const resetRes = await s.req('POST', '/api/avisos/reset');
    expect(resetRes.statusCode).toBe(200);

    const r3 = await s.req('GET', '/api/avisos');
    expect(r3.json().alerts.some((a: any) => a.id === 'casa:ha:down')).toBe(true);
  });
});
