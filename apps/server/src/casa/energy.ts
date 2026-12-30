import { t } from '../i18n/index.js';
import type { HaPort, HaSnapshot } from './ha-types.js';

/** Energy fields filled from Home Assistant sensors (detected or chosen in Settings › Home). */
export const ENERGY_FIELDS = ['pv1W', 'pv2W', 'pv1Day', 'pv2Day', 'prodDay', 'batSoc', 'batW', 'batTemp', 'batInDay', 'batOutDay', 'gridW', 'boughtDay', 'soldDay', 'loadW', 'loadDay', 'invTempAc', 'invTempDc', 'evW', 'evDay', 'evConnected'] as const;
export type EnergyField = (typeof ENERGY_FIELDS)[number];
export type EnergyMap = Partial<Record<EnergyField, string>>;

/**
 * Detects energy sensors by their type (device_class / unit) and by generic inverter words
 * (pv1, battery, grid, load, daily…), with no id hardcoded. What is chosen in Settings › Home takes precedence.
 * Expected signs: negative battery = charging; positive grid = buying.
 */
export function detectEnergyMap(snap: Pick<HaSnapshot, 'states' | 'entities'>): EnergyMap {
  const ent = new Map(snap.entities.map((e) => [e.entity_id, e]));
  type C = { id: string; words: Set<string>; text: string; cls: string; unit: string };
  const cands: C[] = [];
  for (const st of Object.values(snap.states)) {
    if (!st.entity_id.startsWith('sensor.')) continue;
    const e = ent.get(st.entity_id);
    if (e?.disabled_by) continue;
    const text = `${st.entity_id} ${String(st.attributes.friendly_name ?? '')}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    cands.push({ id: st.entity_id, words: new Set(text.split(/[^a-z0-9]+/).filter(Boolean)), text, cls: String(st.attributes.device_class ?? ''), unit: String(st.attributes.unit_of_measurement ?? '') });
  }
  cands.sort((a, b) => a.id.localeCompare(b.id));
  const has = (c: C, ...w: string[]) => w.some((x) => c.words.has(x));
  const power = (c: C) => c.cls === 'power' || /^k?W$/.test(c.unit);
  const energy = (c: C) => c.cls === 'energy' || /^[kMW]?Wh$/.test(c.unit);
  const temperature = (c: C) => c.cls === 'temperature' || /°C|°F/.test(c.unit);
  const daily = (c: C) => has(c, 'daily', 'today', 'hoy', 'dia', 'day');
  const pv = (c: C, n: string) => has(c, `pv${n}`) || /pv[ _-]?\d/.test(c.text) && c.text.includes(`pv${n}`) || c.text.includes(`pv ${n}`);
  const ev = (c: C) => has(c, 'ev', 'car', 'coche', 'wallbox', 'charger', 'cargador');
  /** First matching candidate; if there are several, the one containing "total". */
  const pick = (f: (c: C) => boolean): string | undefined => {
    const all = cands.filter((c) => f(c) && !ev(c));
    return (all.find((c) => has(c, 'total')) ?? all[0])?.id;
  };
  const m: EnergyMap = {
    pv1W: pick((c) => power(c) && pv(c, '1')),
    pv2W: pick((c) => power(c) && pv(c, '2')),
    pv1Day: pick((c) => energy(c) && pv(c, '1') && daily(c)),
    pv2Day: pick((c) => energy(c) && pv(c, '2') && daily(c)),
    prodDay: pick((c) => energy(c) && daily(c) && has(c, 'production', 'produccion', 'generation', 'solar', 'yield') && !pv(c, '1') && !pv(c, '2')),
    batSoc: pick((c) => (c.cls === 'battery' || c.unit === '%') && has(c, 'soc') ) ?? pick((c) => c.cls === 'battery' && c.unit === '%' && has(c, 'battery', 'bateria')),
    batW: pick((c) => power(c) && has(c, 'battery', 'bateria')),
    batTemp: pick((c) => temperature(c) && has(c, 'battery', 'bateria')),
    batInDay: pick((c) => energy(c) && daily(c) && has(c, 'battery', 'bateria') && has(c, 'charge', 'carga') && !has(c, 'discharge', 'descarga')),
    batOutDay: pick((c) => energy(c) && daily(c) && has(c, 'battery', 'bateria') && has(c, 'discharge', 'descarga')),
    gridW: pick((c) => power(c) && has(c, 'grid', 'red')),
    boughtDay: pick((c) => energy(c) && daily(c) && has(c, 'bought', 'import', 'imported', 'compra', 'comprada')),
    soldDay: pick((c) => energy(c) && daily(c) && has(c, 'sold', 'export', 'exported', 'venta', 'vendida')),
    loadW: pick((c) => power(c) && has(c, 'load', 'consumo', 'house', 'home', 'casa') && !has(c, 'battery', 'grid')),
    loadDay: pick((c) => energy(c) && daily(c) && has(c, 'load', 'consumption', 'consumo')),
  };
  // Inverter temperatures: only among the sensors of its own device (the panels' or the battery's).
  const inverter = [m.pv1W, m.batW, m.gridW].map((id) => (id ? ent.get(id)?.device_id : undefined)).find(Boolean);
  const sameDevice = (c: C) => !inverter || ent.get(c.id)?.device_id === inverter;
  m.invTempAc = pick((c) => temperature(c) && has(c, 'ac') && !has(c, 'battery') && sameDevice(c));
  m.invTempDc = pick((c) => temperature(c) && has(c, 'dc') && !has(c, 'battery') && sameDevice(c));
  for (const k of Object.keys(m) as EnergyField[]) if (!m[k]) delete m[k];
  return m;
}
export const DEFAULT_KWH_PRICE = 0.4;
/** A flow is active if more than this many watts go through it. */
export const ACTIVE_W = 20;

/** What is chosen in Settings takes precedence over what is detected; an empty value in Settings removes it. */
export const energyMap = (custom: Partial<Record<string, string>> | undefined, detected: EnergyMap): EnergyMap => {
  const m: EnergyMap = { ...detected };
  for (const [k, v] of Object.entries(custom ?? {})) {
    if (!(ENERGY_FIELDS as readonly string[]).includes(k)) continue;
    if (v) m[k as EnergyField] = v;
    else delete m[k as EnergyField];
  }
  return m;
};

/** Number from a sensor; `unavailable`, `unknown` or text → null (never NaN or a false 0). */
export function readNum(snap: HaSnapshot, id: string | undefined): number | null {
  if (!id) return null;
  const s = snap.states[id]?.state;
  if (s === undefined || s === '' || s === 'unavailable' || s === 'unknown') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function kwhPrice(setting: number | undefined, prefs: { energy_sources?: { type: string; number_energy_price?: number | null }[] } | undefined): number {
  if (typeof setting === 'number' && setting > 0) return setting;
  const g = prefs?.energy_sources?.find((s) => s.type === 'grid')?.number_energy_price;
  return typeof g === 'number' && g > 0 ? g : DEFAULT_KWH_PRICE;
}

export interface DynamicTariffConfig {
  kwhPrice?: number;
  kwhSellPrice?: number;
  priceBuyEntity?: string;
  priceSellEntity?: string;
}

/** Resolves effective buy price (€/kWh): dynamic HA sensor (e.g. PVPC) > fixed kwhPrice setting > HA energy prefs > default. */
export function resolveBuyPrice(
  snap: HaSnapshot,
  cfg: DynamicTariffConfig,
  prefs?: { energy_sources?: { type: string; number_energy_price?: number | null }[] },
): { price: number; dynamic: boolean } {
  const dyn = readNum(snap, cfg.priceBuyEntity?.trim() || undefined);
  if (dyn != null && dyn >= 0) {
    return { price: dyn, dynamic: true };
  }
  return { price: kwhPrice(cfg.kwhPrice, prefs), dynamic: false };
}

/** Resolves effective surplus sell price (€/kWh): dynamic HA sensor > fixed kwhSellPrice setting > 0. */
export function resolveSellPrice(snap: HaSnapshot, cfg: DynamicTariffConfig): { price: number; dynamic: boolean } {
  const dyn = readNum(snap, cfg.priceSellEntity?.trim() || undefined);
  if (dyn != null && dyn >= 0) {
    return { price: dyn, dynamic: true };
  }
  if (typeof cfg.kwhSellPrice === 'number' && Number.isFinite(cfg.kwhSellPrice) && cfg.kwhSellPrice >= 0) {
    return { price: cfg.kwhSellPrice, dynamic: false };
  }
  return { price: 0, dynamic: false };
}

export interface Flows { pvToInv: number; batToInv: number; invToBat: number; gridToInv: number; invToGrid: number; invToHome: number; invToEv: number }
export interface EnergyNow {
  pv1W: number | null; pv2W: number | null; pvW: number | null;
  batSoc: number | null; batW: number | null; gridW: number | null; loadW: number | null; evW: number | null;
  invW: number | null; estimated: true;
  flows: Flows;
  active: Record<keyof Flows, boolean>;
  consumers: { id: string; name: string; zone: string | null; w: number }[];
  restW: number | null;
  at: number;
}

const pos = (n: number | null) => (n != null && n > 0 ? n : 0);
/** What is lost in the inverter: what comes in (panels + discharge + buying) minus what goes out (charge, selling, car, house). Never negative. */
const invEstimate = (pv: number, bat: number, grid: number, ev: number, load: number) =>
  Math.max(0, pv + Math.max(0, bat) + Math.max(0, grid) - Math.max(0, -bat) - Math.max(0, -grid) - ev - load);

/** Power values at this instant and where the energy goes. Non-numeric values give null and no flow. */
export function computeNow(snap: HaSnapshot, map: EnergyMap, consumers: EnergyNow['consumers'], now: number): EnergyNow {
  const pv1W = readNum(snap, map.pv1W);
  const pv2W = readNum(snap, map.pv2W);
  const pvW = pv1W == null && pv2W == null ? null : (pv1W ?? 0) + (pv2W ?? 0);
  const batW = readNum(snap, map.batW);
  const gridW = readNum(snap, map.gridW);
  const loadW = readNum(snap, map.loadW);
  const evW = readNum(snap, map.evW);
  const flows: Flows = {
    pvToInv: pos(pvW),
    batToInv: pos(batW),
    invToBat: batW != null && batW < 0 ? -batW : 0,
    gridToInv: pos(gridW),
    invToGrid: gridW != null && gridW < 0 ? -gridW : 0,
    invToHome: pos(loadW),
    invToEv: pos(evW),
  };
  const known = pvW != null || batW != null || gridW != null;
  const invW = known && loadW != null ? invEstimate(pvW ?? 0, batW ?? 0, gridW ?? 0, evW ?? 0, loadW) : null;
  const active = Object.fromEntries((Object.keys(flows) as (keyof Flows)[]).map((k) => [k, flows[k] > ACTIVE_W])) as Record<keyof Flows, boolean>;
  const used = consumers.reduce((a, c) => a + c.w, 0);
  const inverterIds = [map.pv1W, map.pv2W, map.batW, map.batSoc, map.gridW, map.loadW].filter((id): id is string => Boolean(id));
  const timestamps = inverterIds
    .map((id) => snap.states[id]?.last_updated)
    .filter((s): s is string => Boolean(s))
    .map((s) => new Date(s).getTime())
    .filter((t) => Number.isFinite(t) && t > 0);
  const inverterAt = timestamps.length > 0 ? Math.max(...timestamps) : null;
  return {
    pv1W, pv2W, pvW,
    batSoc: readNum(snap, map.batSoc), batW, gridW, loadW, evW,
    invW, estimated: true, flows, active, consumers,
    restW: loadW == null ? null : Math.max(0, loadW - used),
    at: inverterAt ?? now,
  };
}

export const startOfDay = (ms: number): number => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
const DAY = 86_400_000;
const num = (v: number | null | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

type Series = [number, number | null][];

/** Integrates a power series (W) into kWh, filling gaps forward (max. 15 min). */
function integrateKwh(series: Series, from: number, to: number): number {
  let kwh = 0;
  for (let i = 0; i < series.length; i++) {
    const [t, v] = series[i];
    const next = i + 1 < series.length ? series[i + 1][0] : to;
    const dt = Math.min(Math.max(0, Math.min(next, to) - Math.max(t, from)), 15 * 60_000);
    if (v != null && v > 0) kwh += (v * dt) / 3_600_000 / 1000;
  }
  return kwh;
}

/** Value of a series at instant t (last known). */
function at(series: Series, t: number): number | null {
  let v: number | null = null;
  for (const [ts, x] of series) {
    if (ts > t) break;
    v = x;
  }
  return v;
}

export async function computeDay(
  ha: HaPort,
  map: EnergyMap,
  price: number,
  now: number,
  opts: { sellPrice?: number; buyPriceDynamic?: boolean } = {},
) {
  const snap = ha.snapshot();
  const r = (f: EnergyField) => readNum(snap, map[f]);
  const pv1 = r('pv1Day');
  const pv2 = r('pv2Day');
  const prod = r('prodDay') ?? (pv1 != null || pv2 != null ? (pv1 ?? 0) + (pv2 ?? 0) : null);
  const load = r('loadDay');
  const bought = r('boughtDay');
  const sold = r('soldDay');
  const batIn = r('batInDay');
  const batOut = r('batOutDay');
  const sellPrice = typeof opts.sellPrice === 'number' && Number.isFinite(opts.sellPrice) && opts.sellPrice >= 0 ? opts.sellPrice : 0;
  const cost = bought != null ? round(bought * price) : null;
  const surplusIncome = sold != null ? round(sold * sellPrice) : null;
  const netCost = cost != null ? round(cost - (surplusIncome ?? 0)) : null;
  const saving = load != null && bought != null ? round(Math.max(0, load - bought) * price + (surplusIncome ?? 0)) : null;
  const self = load != null && load > 0 && bought != null ? Math.max(0, Math.min(1, 1 - bought / load)) : null;

  // Energy that went through the inverter today (estimated): integral of the power computed from the history.
  let invKwh: number | null = null;
  const from = startOfDay(now);
  const ids = (['pv1W', 'pv2W', 'batW', 'gridW', 'loadW', 'evW'] as const).map((f) => map[f]).filter((x): x is string => !!x && !!snap.states[x]);
  if (ids.length) {
    try {
      const h = await ha.history(ids, from, now);
      const get = (f: EnergyField): Series => (map[f] && h[map[f]!]) || [];
      const times = [...new Set(ids.flatMap((i) => (h[i] ?? []).map(([t]) => t)))].sort((a, b) => a - b);
      const series: Series = times.map((t) => {
        const pvv = (at(get('pv1W'), t) ?? 0) + (at(get('pv2W'), t) ?? 0);
        const b = at(get('batW'), t) ?? 0;
        const g = at(get('gridW'), t) ?? 0;
        const l = at(get('loadW'), t);
        const e = at(get('evW'), t) ?? 0;
        if (l == null) return [t, null];
        return [t, invEstimate(pvv, b, g, e, l)];
      });
      invKwh = round(integrateKwh(series, from, now), 1);
    } catch {
      invKwh = null;
    }
  }
  const origin =
    load != null
      ? { loadKwh: load, sun: round(Math.max(0, load - (bought ?? 0) - (batOut ?? 0))), battery: batOut ?? 0, grid: bought ?? 0 }
      : null;
  return {
    price,
    sellPrice,
    buyPriceDynamic: Boolean(opts.buyPriceDynamic),
    production: prod, pv1, pv2, consumption: load, bought, cost, netCost, sold, surplusIncome,
    saving, batteryIn: batIn, batteryOut: batOut,
    inverterKwh: invKwh, selfSufficiency: self,
    origin,
  };
}

export async function computeWeek(ha: HaPort, map: EnergyMap, now: number) {
  const today = startOfDay(now);
  const start = today - 6 * DAY;
  const ids = ([['pv1', map.pv1Day], ['pv2', map.pv2Day], ['load', map.loadDay]] as const).filter(([, id]) => !!id);
  let stats: Record<string, { start: number; change: number | null }[]> = {};
  try {
    stats = await ha.statistics(ids.map(([, id]) => id!), start, now + DAY, 'day');
  } catch {
    stats = {};
  }
  const key = (ms: number) => {
    const d = new Date(ms < 1e12 ? ms * 1000 : ms);
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  };
  const days = Array.from({ length: 7 }, (_, i) => {
    const t = start + i * DAY;
    const d = new Date(t);
    const value = (id?: string) => {
      if (!id) return null;
      const row = (stats[id] ?? []).find((x) => key(x.start) === key(t));
      return num(row?.change) == null ? null : round(row!.change!, 1);
    };
    return { date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, ts: t, pv1: value(map.pv1Day), pv2: value(map.pv2Day), load: value(map.loadDay) };
  });
  return { days };
}

export interface Segment { kind: 'charge' | 'discharge'; from: number; to: number; avgW: number }
const MIN_SEGMENT_MS = 10 * 60_000;

/** Battery charge and discharge stretches (sign of batW: negative = charging) of at least 10 minutes. */
export function batterySegments(series: Series, endMs: number): Segment[] {
  const out: Segment[] = [];
  let cur: { kind: Segment['kind']; from: number; sum: number; n: number } | null = null;
  const close = (to: number) => {
    if (cur && to - cur.from >= MIN_SEGMENT_MS) out.push({ kind: cur.kind, from: cur.from, to, avgW: Math.round(cur.sum / cur.n) });
    cur = null;
  };
  for (const [t, v] of series) {
    const kind: Segment['kind'] | null = v == null || Math.abs(v) <= ACTIVE_W ? null : v < 0 ? 'charge' : 'discharge';
    if (cur && kind !== cur.kind) close(t);
    if (kind) {
      if (!cur) cur = { kind, from: t, sum: 0, n: 0 };
      cur.sum += Math.abs(v!);
      cur.n++;
    }
  }
  close(endMs);
  return out;
}

export async function computeBattery(ha: HaPort, map: EnergyMap, now: number) {
  const from = startOfDay(now);
  const snap = ha.snapshot();
  const ids = [map.batSoc, map.batW].filter((x): x is string => !!x && !!snap.states[x]);
  let h: Record<string, Series> = {};
  try {
    h = ids.length ? await ha.history(ids, from, now) : {};
  } catch {
    h = {};
  }
  const soc = (map.batSoc && h[map.batSoc]) || [];
  const power = (map.batW && h[map.batW]) || [];
  return { from, to: now, soc, segments: batterySegments(power, now) };
}

export async function computeTemps(ha: HaPort, map: EnergyMap, now: number) {
  const snap = ha.snapshot();
  const defs = [
    { key: 'inverterAc', label: t('casa.energy.temp.inverterAc'), id: map.invTempAc },
    { key: 'inverterDc', label: t('casa.energy.temp.inverterDc'), id: map.invTempDc },
    { key: 'battery', label: t('casa.energy.temp.battery'), id: map.batTemp },
  ].filter((d) => !!d.id && !!snap.states[d.id!]);
  let h: Record<string, Series> = {};
  try {
    h = defs.length ? await ha.history(defs.map((d) => d.id!), now - DAY, now) : {};
  } catch {
    h = {};
  }
  return {
    from: now - DAY,
    to: now,
    series: defs.map((d) => {
      const points = h[d.id!] ?? [];
      const vals = points.map(([, v]) => v).filter((v): v is number => v != null);
      return { key: d.key, label: d.label, points, now: readNum(snap, d.id), max: vals.length ? Math.max(...vals) : null };
    }),
  };
}

export interface EvSession { from: number; to: number; kwh: number; solarPct: number; cost: number; saving: number }

/** Charging sessions: stretches above 100 W for at least 5 minutes. */
export function evSessions(ev: Series, pv: Series, price: number): EvSession[] {
  const out: EvSession[] = [];
  let cur: { from: number; to: number; kwh: number; solar: number } | null = null;
  const close = () => {
    if (cur && cur.to - cur.from >= 5 * 60_000 && cur.kwh > 0) {
      const pct = cur.kwh > 0 ? Math.round((cur.solar / cur.kwh) * 100) : 0;
      out.push({ from: cur.from, to: cur.to, kwh: round(cur.kwh, 1), solarPct: pct, cost: round(cur.kwh * price), saving: round(cur.solar * price) });
    }
    cur = null;
  };
  for (let i = 0; i < ev.length; i++) {
    const [t, v] = ev[i];
    const next = i + 1 < ev.length ? ev[i + 1][0] : t;
    if (v != null && v > 100) {
      if (!cur) cur = { from: t, to: t, kwh: 0, solar: 0 };
      const dt = Math.min(next - t, 15 * 60_000);
      const kwh = (v * dt) / 3_600_000 / 1000;
      const sun = at(pv, t) ?? 0;
      cur.kwh += kwh;
      cur.solar += kwh * Math.min(1, sun / v);
      cur.to = t + dt;
    } else close();
  }
  close();
  return out;
}

export async function computeEv(ha: HaPort, map: EnergyMap, price: number, range: 'month' | 'year', now: number) {
  if (!map.evW) return { configured: false as const };
  const from = now - (range === 'year' ? 365 : 30) * DAY;
  const ids = [map.evW, map.pv1W, map.pv2W].filter((x): x is string => !!x);
  let h: Record<string, Series> = {};
  try {
    h = await ha.history(ids, from, now);
  } catch {
    h = {};
  }
  const evS = h[map.evW] ?? [];
  const p1 = (map.pv1W && h[map.pv1W]) || [];
  const p2 = (map.pv2W && h[map.pv2W]) || [];
  const times = [...new Set([...p1, ...p2].map(([t]) => t))].sort((a, b) => a - b);
  const pv: Series = times.map((t) => [t, (at(p1, t) ?? 0) + (at(p2, t) ?? 0)]);
  const sessions = evSessions(evS, pv, price);
  const kwh = round(sessions.reduce((a, s) => a + s.kwh, 0), 1);
  return {
    configured: true as const,
    range,
    sessions,
    total: { kwh, cost: round(sessions.reduce((a, s) => a + s.cost, 0)), saving: round(sessions.reduce((a, s) => a + s.saving, 0)), solarPct: kwh > 0 ? Math.round((sessions.reduce((a, s) => a + s.kwh * s.solarPct, 0) / kwh)) : 0 },
  };
}
