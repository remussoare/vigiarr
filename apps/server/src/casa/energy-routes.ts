import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../app.js';
import { getSettings } from '../settings/store.js';
import { casaState } from './service.js';
import { loadOverrides } from './overrides.js';
import { computeBattery, computeDay, computeEv, computeNow, computeTemps, computeWeek, detectEnergyMap, energyMap, readNum, resolveBuyPrice, resolveSellPrice, type EnergyNow } from './energy.js';

/** Power sensors (device_class power) of the visible zones + MQTT power meters, for "Consuming now". */
export function powerConsumers(deps: Pick<AppDeps, 'db' | 'ha' | 'mqtt'>): EnergyNow['consumers'] {
  const out: EnergyNow['consumers'] = [];
  if (deps.ha && deps.ha.status() !== 'unset') {
    const snap = deps.ha.snapshot();
    const cat = casaState(deps);
    const zoneName = new Map(cat.floors.flatMap((f) => f.zones).map((z) => [z.id, z.name]));
    const areaOf = new Map<string, string | null>();
    for (const e of snap.entities) {
      const dev = e.device_id ? snap.devices.find((d) => d.id === e.device_id) : undefined;
      areaOf.set(e.entity_id, e.area_id ?? dev?.area_id ?? null);
    }
    const ent = new Map(snap.entities.map((e) => [e.entity_id, e]));
    const ov = loadOverrides(deps.db);
    for (const s of Object.values(snap.states)) {
      if (!s.entity_id.startsWith('sensor.') || s.attributes.device_class !== 'power') continue;
      const e = ent.get(s.entity_id);
      if (!e || e.entity_category || e.disabled_by || e.hidden_by) continue;
      const area = areaOf.get(s.entity_id);
      const zone = area ? mergedZone(area, ov, snap) : null;
      if (!zone || !zoneName.has(zone)) continue;
      const raw = readNum(snap, s.entity_id);
      if (raw == null || raw <= 0) continue;
      const unit = String(s.attributes.unit_of_measurement ?? '').trim();
      const w = unit === 'kW' ? raw * 1000 : unit === 'mW' ? raw / 1000 : raw;
      // Ignore impossible / corrupted overflow readings from Zigbee/Tuya meters (e.g. 3,355,443 W)
      if (!Number.isFinite(w) || w <= 0 || w > 50_000) continue;
      out.push({ id: s.entity_id, name: String(s.attributes.friendly_name ?? s.entity_id).replace(/\s*(electric )?consumption.*$/i, '').trim(), zone: zoneName.get(zone) ?? null, w: Math.round(w) });
    }
  }
  if (deps.mqtt) {
    for (const mc of deps.mqtt.getPowerConsumers()) {
      if (!out.some((x) => x.id === mc.id)) out.push(mc);
    }
  }
  return out.sort((a, b) => b.w - a.w).slice(0, 8);
}
/** Vigiarr zone of a Home Assistant area (applies the admin's merges). */
function mergedZone(area: string, ov: ReturnType<typeof loadOverrides>, snap: { areas: { area_id: string }[] }): string {
  const z = ov.zones[area]?.zoneId;
  return z && snap.areas.some((a) => a.area_id === z) ? z : area;
}

export function energyNow(deps: Pick<AppDeps, 'db' | 'ha' | 'mqtt' | 'clock'>): EnergyNow | { status: string } {
  const haReady = Boolean(deps.ha && deps.ha.status() !== 'unset');
  const consumers = powerConsumers(deps);
  if (!haReady) {
    if (consumers.length === 0) return { status: 'unset' };
    const totalW = consumers.reduce((acc, c) => acc + c.w, 0);
    return {
      at: (deps.clock ?? Date.now)(),
      pv1W: null,
      pv2W: null,
      pvW: null,
      loadW: totalW,
      gridW: totalW,
      batW: null,
      batSoc: null,
      evW: null,
      invW: null,
      estimated: true,
      flows: { pvToInv: 0, batToInv: 0, invToBat: 0, gridToInv: totalW, invToGrid: 0, invToHome: totalW, invToEv: 0 },
      active: { pvToInv: false, batToInv: false, invToBat: false, gridToInv: totalW > 20, invToGrid: false, invToHome: totalW > 20, invToEv: false },
      consumers,
      restW: 0,
    };
  }
  const snap = deps.ha!.snapshot();
  const map = energyMap(getSettings(deps.db).casaEnergy, detectEnergyMap(snap));
  return computeNow(snap, map, consumers, (deps.clock ?? Date.now)());
}

export async function casaEnergyRoutes(app: FastifyInstance, deps: AppDeps) {
  const clock = deps.clock ?? Date.now;
  const ctx = async () => {
    const ha = deps.ha!;
    const s = getSettings(deps.db);
    const snap = ha.snapshot();
    const prefs = await ha.energyPrefs().catch(() => undefined);
    const buy = resolveBuyPrice(snap, s, prefs);
    const sell = resolveSellPrice(snap, s);
    return {
      ha,
      map: energyMap(s.casaEnergy, detectEnergyMap(snap)),
      price: buy.price,
      buyPriceDynamic: buy.dynamic,
      sellPrice: sell.price,
      now: clock(),
    };
  };
  app.addHook('preHandler', async (req, reply) => {
    const haReady = Boolean(deps.ha && deps.ha.status() !== 'unset');
    if (req.url.endsWith('/now') && !haReady && (deps.mqtt?.getPowerConsumers().length ?? 0) > 0) return;
    if (!haReady) return reply.code(503).send({ error: 'ha_unset' });
  });

  app.get('/now', async () => energyNow(deps));
  app.get('/day', async () => {
    const c = await ctx();
    return computeDay(c.ha, c.map, c.price, c.now, { sellPrice: c.sellPrice, buyPriceDynamic: c.buyPriceDynamic });
  });
  app.get('/week', async () => {
    const c = await ctx();
    return computeWeek(c.ha, c.map, c.now);
  });
  app.get('/battery', async () => {
    const c = await ctx();
    return computeBattery(c.ha, c.map, c.now);
  });
  app.get('/temps', async () => {
    const c = await ctx();
    return computeTemps(c.ha, c.map, c.now);
  });
  app.get('/ev', async (req) => {
    const c = await ctx();
    const range = (req.query as { range?: string }).range === 'year' ? 'year' : 'month';
    return computeEv(c.ha, c.map, c.price, range, c.now);
  });
}
