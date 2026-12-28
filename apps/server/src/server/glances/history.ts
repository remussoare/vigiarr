import { and, eq, gte, lt, lte, asc } from 'drizzle-orm';
import type { Db } from '../../db/index.js';
import { metricsSamples } from '../../db/schema.js';
import type { ServerSnapshot } from './client.js';

export type Metric = 'cpu' | 'mem' | 'net' | 'diskio' | 'temp' | 'gpu';
export type Range = '1h' | '24h' | '7d' | '30d';
export const METRICS: Metric[] = ['cpu', 'mem', 'net', 'diskio', 'temp', 'gpu'];
export const RANGES: Range[] = ['1h', '24h', '7d', '30d'];

const MIN = 60_000;
const BUCKET = 5 * MIN;
const RAW_KEEP = 24 * 60 * MIN;
const KEEP = 30 * 24 * 60 * MIN;
const RANGE_MS: Record<Range, number> = { '1h': 60 * MIN, '24h': RAW_KEEP, '7d': 7 * 24 * 60 * MIN, '30d': KEEP };

type Flat = Record<string, number>;

/** A sample is stored "flattened": cpu, mem, swap, load1, rx, tx, read, write, temp.cpu, temp.<disk>, fs.<mount>. */
function flatten(s: ServerSnapshot): Flat {
  const f: Flat = { cpu: s.cpu.percent, mem: s.mem.percent, swap: s.swap.percent, load1: s.cpu.load[0], rx: s.net.rxBps, tx: s.net.txBps };
  f.read = Object.values(s.diskio).reduce((a, d) => a + d.readBps, 0);
  f.write = Object.values(s.diskio).reduce((a, d) => a + d.writeBps, 0);
  if (s.temps.cpu !== null) f['temp.cpu'] = s.temps.cpu;
  for (const [d, t] of Object.entries(s.temps.disks)) f[`temp.${d}`] = t;
  for (const v of s.fs) f[`fs.${v.mount}`] = v.percent;
  if (s.gpus?.length) f.gpu = Math.max(...s.gpus.map((g) => g.percent));
  return f;
}

export function saveSample(db: Db, s: ServerSnapshot, now: number): void {
  db.insert(metricsSamples).values({ at: now, res: 'raw', data: flatten(s) }).run();
}

/** Raw samples older than 24 h → 5-min averages; everything older than 30 days is deleted. */
export function compact(db: Db, now: number): void {
  db.$client.transaction(() => {
    db.delete(metricsSamples).where(lt(metricsSamples.at, now - KEEP)).run();
    const old = db.select().from(metricsSamples).where(and(eq(metricsSamples.res, 'raw'), lte(metricsSamples.at, now - RAW_KEEP))).orderBy(asc(metricsSamples.at)).all();
    const buckets = new Map<number, Flat[]>();
    for (const r of old) {
      const b = Math.floor(r.at / BUCKET) * BUCKET;
      buckets.set(b, [...(buckets.get(b) ?? []), r.data as Flat]);
    }
    for (const [at, rows] of buckets) {
      const keys = new Set(rows.flatMap((r) => Object.keys(r)));
      const avg: Flat = {};
      for (const k of keys) {
        const vals = rows.map((r) => r[k]).filter((v) => typeof v === 'number');
        avg[k] = vals.reduce((a, v) => a + v, 0) / vals.length;
      }
      db.insert(metricsSamples).values({ at, res: '5m', data: avg }).run();
    }
    db.delete(metricsSamples).where(and(eq(metricsSamples.res, 'raw'), lte(metricsSamples.at, now - RAW_KEEP))).run();
  })();
}

function pick(metric: Metric, f: Flat): Record<string, number> {
  switch (metric) {
    case 'cpu':
      return { cpu: f.cpu };
    case 'mem':
      return { mem: f.mem, swap: f.swap };
    case 'net':
      return { rx: f.rx, tx: f.tx };
    case 'diskio':
      return { read: f.read, write: f.write };
    case 'gpu':
      return f.gpu === undefined ? {} : { gpu: f.gpu };
    case 'temp':
      return Object.fromEntries(Object.entries(f).filter(([k]) => k.startsWith('temp.')).map(([k, v]) => [k.slice(5), v]));
  }
}

export function queryHistory(db: Db, metric: Metric, range: Range, now: number): { at: number; values: Record<string, number> }[] {
  const rows = db.select().from(metricsSamples).where(gte(metricsSamples.at, now - RANGE_MS[range])).orderBy(asc(metricsSamples.at)).all();
  return rows.map((r) => ({ at: r.at, values: pick(metric, r.data as Flat) }));
}

export interface FsGrowth {
  /** Bytes it grows per month (null if there is not at least 1 day of data). */
  bytesPerMonth: number | null;
  /** Days until full at the current rate (null if it is not growing or there is no data). */
  daysToFull: number | null;
}
const MIN_SPAN = 24 * 60 * MIN;

/** Growth of each file system: least-squares line over the % used in the last 30 days. */
export function fsGrowth(db: Db, fs: { mount: string; totalBytes: number; percent: number }[], now: number): Record<string, FsGrowth> {
  const rows = db.select().from(metricsSamples).where(gte(metricsSamples.at, now - KEEP)).orderBy(asc(metricsSamples.at)).all();
  const out: Record<string, FsGrowth> = {};
  for (const f of fs) {
    const pts = rows.map((r) => [r.at, (r.data as Flat)[`fs.${f.mount}`]] as const).filter(([, v]) => typeof v === 'number') as [number, number][];
    if (pts.length < 3 || pts[pts.length - 1][0] - pts[0][0] < MIN_SPAN) {
      out[f.mount] = { bytesPerMonth: null, daysToFull: null };
      continue;
    }
    const DAY = 24 * 60 * MIN;
    const xs = pts.map(([t]) => t / DAY);
    const ys = pts.map(([, v]) => v);
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
    const my = ys.reduce((a, b) => a + b, 0) / ys.length;
    const den = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
    const slope = den ? xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / den : 0; // // % per day
    out[f.mount] = {
      bytesPerMonth: (slope * 30 * f.totalBytes) / 100,
      daysToFull: slope > 0.001 ? (100 - f.percent) / slope : null,
    };
  }
  return out;
}
