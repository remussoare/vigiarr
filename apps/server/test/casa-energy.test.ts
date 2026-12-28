import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { loginCookie, FAMILY_PASS } from './auth-helpers.js';
import { createUser } from '../src/users/repo.js';
import { createFakeHa } from '../src/casa/fake-ha.js';
import { batterySegments, computeNow, detectEnergyMap, evSessions, kwhPrice, readNum } from '../src/casa/energy.js';
import fixture from './fixtures/ha-2026-10-16.json' with { type: 'json' };
import { applyDemoCasaSettings } from '../src/casa/demo-settings.js';

const fresh = () => createFakeHa(fixture);
const M = detectEnergyMap(fresh().snapshot());
const now = (ha: ReturnType<typeof fresh>) => computeNow(ha.snapshot(), M, [], 0);

describe('energy now', () => {
  it('batW = -3225 → the battery is charging: invToBat active and batToInv 0', () => {
    const ha = fresh();
    ha.setState('sensor.solarman_battery_power', '-3225');
    ha.setState('sensor.solarman_pv1_power', '2000');
    ha.setState('sensor.solarman_pv2_power', '2400');
    ha.setState('sensor.solarman_total_load_power', '800');
    ha.setState('sensor.solarman_total_grid_power', '0');
    const n = now(ha);
    expect(n.flows.invToBat).toBe(3225);
    expect(n.flows.batToInv).toBe(0);
    expect(n.active.invToBat).toBe(true);
    expect(n.active.batToInv).toBe(false);
    expect(n.pvW).toBe(4400);
    expect(n.flows.pvToInv).toBe(4400);
    expect(n.invW).toBe(375); // 4400 - 3225 - 800: estimated losses
    expect(n.estimated).toBe(true);
  });

  it('positive batW = discharging', () => {
    const ha = fresh();
    ha.setState('sensor.solarman_battery_power', '2770');
    ha.setState('sensor.solarman_total_load_power', '2590');
    ha.setState('sensor.solarman_total_grid_power', '0');
    const n = now(ha);
    expect(n.flows.batToInv).toBe(2770);
    expect(n.flows.invToBat).toBe(0);
    expect(n.flows.invToHome).toBe(2590);
  });

  it('unavailable / unknown → null and no flow; never NaN or a false 0', () => {
    const ha = fresh();
    for (const id of ['sensor.solarman_battery_power', 'sensor.solarman_pv1_power', 'sensor.solarman_pv2_power', 'sensor.solarman_total_grid_power', 'sensor.solarman_total_load_power']) ha.setState(id, 'unavailable');
    ha.setState('sensor.solarman_battery_soc', 'unknown');
    const n = now(ha);
    expect(n).toMatchObject({ pvW: null, batW: null, gridW: null, loadW: null, batSoc: null, invW: null });
    expect(Object.values(n.flows).every((v) => v === 0)).toBe(true);
    expect(Object.values(n.active).some(Boolean)).toBe(false);
    expect(JSON.stringify(n)).not.toContain('NaN');
    expect(readNum(ha.snapshot(), 'sensor.no_existe')).toBeNull();
  });

  it('invW is never negative and selling to the grid is a separate flow', () => {
    const ha = fresh();
    ha.setState('sensor.solarman_battery_power', '0');
    ha.setState('sensor.solarman_pv1_power', '100');
    ha.setState('sensor.solarman_pv2_power', '0');
    ha.setState('sensor.solarman_total_load_power', '900');
    ha.setState('sensor.solarman_total_grid_power', '-50');
    const n = now(ha);
    expect(n.invW).toBe(0);
    expect(n.flows.invToGrid).toBe(50);
    expect(n.flows.gridToInv).toBe(0);
  });

  it('at reflects the most recent last_updated of the inverter sensors', () => {
    const ha = fresh();
    const snap = ha.snapshot();
    const t1 = new Date('2026-10-17T08:00:10.000Z').getTime();
    const t2 = new Date('2026-10-17T08:00:30.000Z').getTime();
    snap.states['sensor.solarman_pv1_power'] = { entity_id: 'sensor.solarman_pv1_power', state: '1500', attributes: {}, last_updated: new Date(t1).toISOString() };
    snap.states['sensor.solarman_battery_power'] = { entity_id: 'sensor.solarman_battery_power', state: '200', attributes: {}, last_updated: new Date(t2).toISOString() };
    const n = computeNow(snap, M, [], 1000);
    expect(n.at).toBe(t2);
  });

  it('a flow is active only above 20 W', () => {
    const ha = fresh();
    ha.setState('sensor.solarman_pv1_power', '20');
    ha.setState('sensor.solarman_pv2_power', '0');
    expect(now(ha).active.pvToInv).toBe(false);
    ha.setState('sensor.solarman_pv1_power', '21');
    expect(now(ha).active.pvToInv).toBe(true);
  });

  it('kWh price: setting > Home Assistant (0.40) > 0.40', async () => {
    const prefs = await fresh().energyPrefs();
    expect(kwhPrice(undefined, prefs)).toBe(0.4);
    expect(kwhPrice(0.25, prefs)).toBe(0.25);
    expect(kwhPrice(undefined, undefined)).toBe(0.4);
  });
});

describe('battery segments and car sessions', () => {
  const min = 60_000;
  it('charge and discharge segments of at least 10 minutes', () => {
    const s: [number, number | null][] = [[0, -3000], [5 * min, -3000], [12 * min, 0], [20 * min, 500], [25 * min, 500], [27 * min, null], [40 * min, 800], [60 * min, 0]];
    const seg = batterySegments(s, 60 * min);
    expect(seg.map((x) => [x.kind, x.from / min, x.to / min])).toEqual([['charge', 0, 12], ['discharge', 40, 60]]);
  });
  it('sessions: more than 100 W for at least 5 min, with kWh, % solar, cost and savings', () => {
    const ev: [number, number | null][] = [[0, 0], [10 * min, 7000], [20 * min, 7000], [30 * min, 0], [40 * min, 3000], [42 * min, 0]];
    const pv: [number, number | null][] = [[0, 3500]];
    const r = evSessions(ev, pv, 0.4);
    expect(r).toHaveLength(1); // the 2-minute one does not count
    expect(r[0].kwh).toBeCloseTo(2.3, 1); // 7 kW × 20 min
    expect(r[0].solarPct).toBe(50);
    expect(r[0].cost).toBeCloseTo(0.93, 2);
    expect(r[0].saving).toBeCloseTo(0.47, 1);
  });
});

describe('energy API', () => {
  async function setup(over: (ha: ReturnType<typeof fresh>) => void = () => undefined) {
    const ha = fresh();
    over(ha);
    const { app, deps } = await makeApp({ ha });
    applyDemoCasaSettings(deps.db);
    await createUser(deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const cookie = await loginCookie(app, 'ana', FAMILY_PASS);
    const get = async (url: string) => (await app.inject({ method: 'GET', url, headers: { cookie } })).json();
    return { app, ha, get, cookie };
  }

  it('now: power, flows and consumers', async () => {
    const { get } = await setup((ha) => {
      ha.setState('sensor.luz_centro_salon_electric_consumption_w', '60');
      ha.setState('sensor.solarman_total_load_power', '465');
    });
    const n = await get('/api/casa/energy/now');
    expect(n.loadW).toBe(465);
    expect(n.consumers).toEqual([{ id: 'sensor.luz_centro_salon_electric_consumption_w', name: 'Luces Salón', zone: 'Salón', w: 60 }]);
    expect(n.restW).toBe(405);
  });

  it('day: today\'s table with cost, savings and where it came from', async () => {
    const { get } = await setup();
    const d = await get('/api/casa/energy/day');
    expect(d).toMatchObject({ price: 0.4, production: 14.2, pv1: 7.37, pv2: 6.81, consumption: 18.7, bought: 5.6, sold: 0, batteryIn: 6.6, batteryOut: 7.4 });
    expect(d.cost).toBe(2.24);
    expect(d.saving).toBe(5.24); // (18.7 - 5.6) × 0.40
    expect(d.selfSufficiency).toBeCloseTo(0.7005, 3);
    expect(d.origin).toEqual({ loadKwh: 18.7, sun: 5.7, battery: 7.4, grid: 5.6 });
    expect(typeof d.inverterKwh).toBe('number');
  });

  it('week: seven days; a day without statistics goes to null', async () => {
    const { ha, get } = await setup();
    const real = ha.statistics.bind(ha);
    ha.statistics = async (ids, s, e, p) => {
      const r = await real(ids, s, e, p);
      r['sensor.servicios_solarman_pv1_hoy'] = r['sensor.servicios_solarman_pv1_hoy'].filter((_, i) => i !== 3);
      return r;
    };
    const w = await get('/api/casa/energy/week');
    expect(w.days).toHaveLength(7);
    expect(w.days[3].pv1).toBeNull();
    expect(w.days[3].pv2).not.toBeNull();
    expect(w.days[2].pv1).toEqual(expect.any(Number));
  });

  it('battery and temps', async () => {
    const { get } = await setup();
    const b = await get('/api/casa/energy/battery');
    expect(b.soc.length).toBeGreaterThan(0);
    expect(Array.isArray(b.segments)).toBe(true);
    const t = await get('/api/casa/energy/temps');
    expect(t.series.map((s: any) => s.key)).toEqual(['inverterAc', 'inverterDc', 'battery']);
    expect(t.series[0].max).toEqual(expect.any(Number));
  });

  it('temps omits what is not mapped', async () => {
    const { get, ha } = await setup();
    delete (ha.snapshot().states as Record<string, unknown>)['sensor.solarman_dc_temperature'];
    expect((await get('/api/casa/energy/temps')).series.map((s: any) => s.key)).toEqual(['inverterAc', 'battery']);
  });

  it('ev without a configured charger → {configured:false}', async () => {
    const { get } = await setup();
    expect(await get('/api/casa/energy/ev?range=month')).toEqual({ configured: false });
  });

  it('without Home Assistant: 503', async () => {
    const { app, deps } = await makeApp();
    await createUser(deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const cookie = await loginCookie(app, 'ana', FAMILY_PASS);
    expect((await app.inject({ method: 'GET', url: '/api/casa/energy/now', headers: { cookie } })).statusCode).toBe(503);
  });
});

describe('detection of the energy sensors (no ids written in the code)', () => {
  it('with the real Home Assistant data it finds each sensor by its type and generic name', async () => {
    const { detectEnergyMap } = await import('../src/casa/energy.js');
    const fx = (await import('./fixtures/ha-2026-10-16.json', { with: { type: 'json' } })).default as any;
    const states = Object.fromEntries(fx.states.map((s: any) => [s.entity_id, s]));
    const m = detectEnergyMap({ states, entities: fx.entities } as any);
    expect(m).toEqual({
      pv1W: 'sensor.solarman_pv1_power',
      pv2W: 'sensor.solarman_pv2_power',
      pv1Day: 'sensor.servicios_solarman_pv1_hoy',
      pv2Day: 'sensor.servicios_solarman_pv2_hoy',
      prodDay: 'sensor.solarman_daily_production',
      batSoc: 'sensor.solarman_battery_soc',
      batW: 'sensor.solarman_battery_power',
      batTemp: 'sensor.solarman_battery_temperature',
      batInDay: 'sensor.solarman_daily_battery_charge',
      batOutDay: 'sensor.solarman_daily_battery_discharge',
      gridW: 'sensor.solarman_total_grid_power',
      boughtDay: 'sensor.solarman_daily_energy_bought',
      soldDay: 'sensor.solarman_daily_energy_sold',
      loadW: 'sensor.solarman_total_load_power',
      loadDay: 'sensor.solarman_daily_load_consumption',
      invTempAc: 'sensor.solarman_ac_temperature',
      invTempDc: 'sensor.solarman_dc_temperature',
    });
  });
  it('without energy sensors it makes nothing up', async () => {
    const { detectEnergyMap } = await import('../src/casa/energy.js');
    expect(detectEnergyMap({ states: {}, entities: [] } as any)).toEqual({});
  });
  it('what is chosen in Settings overrides what is detected; empty removes it', async () => {
    const { energyMap } = await import('../src/casa/energy.js');
    expect(energyMap({ pv1W: 'sensor.otro', pv2W: '' }, { pv1W: 'sensor.a', pv2W: 'sensor.b', batW: 'sensor.c' })).toEqual({ pv1W: 'sensor.otro', batW: 'sensor.c' });
  });
});
