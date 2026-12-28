import { t, type MessageKey } from '../../i18n/index.js';
import { eq } from 'drizzle-orm';
import type { Db } from '../../db/index.js';
import { smartState } from '../../db/schema.js';

export interface SmartReading {
  device: string;
  model: string | null;
  passed: boolean | null;
  tempC: number | null;
  powerOnHours: number | null;
  reallocated: number | null;
  pending: number | null;
  uncorrectable: number | null;
}
export type SmartLevel = 'ok' | 'vigilar' | 'fallo';
export interface DiskHealth extends SmartReading {
  level: SmartLevel;
  reasons: string[];
  /** Subset of `reasons`: counters that have risen compared with the previous reading. */
  increased?: string[];
}

export const TEMP_WARN_C = 55;
const ATTR: Record<string, keyof SmartReading> = {
  Reallocated_Sector_Ct: 'reallocated',
  Current_Pending_Sector: 'pending',
  Offline_Uncorrectable: 'uncorrectable',
  Power_On_Hours: 'powerOnHours',
  Temperature_Celsius: 'tempC',
  Airflow_Temperature_Cel: 'tempC',
};

/** Format of Glances' "smart" plugin: { sda: { DeviceName, "5": { name, raw }, ... } }. */
export function parseGlancesSmart(raw: unknown): SmartReading[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  return Object.entries(raw as Record<string, Record<string, unknown>>).map(([device, attrs]) => {
    const r: SmartReading = { device, model: typeof attrs?.DeviceName === 'string' ? attrs.DeviceName : null, passed: null, tempC: null, powerOnHours: null, reallocated: null, pending: null, uncorrectable: null };
    for (const v of Object.values(attrs ?? {})) {
      if (!v || typeof v !== 'object') continue;
      const a = v as { name?: string; raw?: unknown };
      const key = a.name ? ATTR[a.name] : undefined;
      const n = Number(a.raw);
      if (key && Number.isFinite(n) && (r[key] === null || key !== 'tempC')) (r as unknown as Record<string, unknown>)[key] = n;
    }
    return r;
  });
}

const COUNTERS = ['reallocated', 'pending', 'uncorrectable'] as const;

/** SMART traffic light and detection of counters that rise compared with the previous reading. */
export function evaluateSmart(db: Db, readings: SmartReading[], now: number): DiskHealth[] {
  return readings.map((r) => {
    const prev = db.select().from(smartState).where(eq(smartState.device, r.device)).get();
    const before = (prev?.counters ?? {}) as Partial<Record<(typeof COUNTERS)[number], number>>;
    const reasons: string[] = [];
    const increased: string[] = [];
    let level: SmartLevel = 'ok';
    const bump = (l: SmartLevel) => {
      if (l === 'fallo' || (l === 'vigilar' && level === 'ok')) level = l;
    };
    if (r.passed === false) {
      bump('fallo');
      reasons.push(t('server.smart.selfTestFailed'));
    }
    for (const c of COUNTERS) {
      const v = r[c];
      if (!v) continue;
      const was = before[c];
      if (was !== undefined && v > was) {
        const text = t(`server.smart.${c}Was` as MessageKey, { n: v, was });
        reasons.push(text);
        increased.push(text);
      } else {
        reasons.push(t(`server.smart.${c}` as MessageKey, { n: v }));
      }
      bump(c === 'reallocated' ? 'vigilar' : 'fallo');
    }
    if (r.tempC !== null && r.tempC >= TEMP_WARN_C) {
      bump('vigilar');
      reasons.push(t('server.smart.temperature', { temp: r.tempC }));
    }
    const counters = Object.fromEntries(COUNTERS.map((c) => [c, r[c] ?? 0]));
    db.insert(smartState)
      .values({ device: r.device, counters, level, at: now })
      .onConflictDoUpdate({ target: smartState.device, set: { counters, level, at: now } })
      .run();
    return { ...r, level, reasons, increased };
  });
}
