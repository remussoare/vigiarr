import type { CleanuparrBreakdown, CleanuparrHealthItem, CleanuparrNotice } from '@vigiarr/shared';

import { t, type MessageKey } from '../i18n/index.js';

/** Known Cleanuparr reasons / strike types / jobs (normalised key); their texts live in the `media` catalog. */
const REASONS = new Set(['atleastonefileblocked', 'allfilesblocked', 'allfilesskipped', 'maxseedtimereached', 'maxratioreached', 'stalled', 'slowspeed', 'slowtime', 'failedimport', 'importfailed', 'downloadingmetadata', 'malwarefilefound', 'malware', 'orphaned', 'replacement']);
const STRIKES = new Set(['stalled', 'slowspeed', 'slowtime', 'failedimport', 'importfailed', 'downloadingmetadata']);
const JOBS = new Set(['queuecleaner', 'malwareblocker', 'downloadcleaner', 'seeker', 'blacklistsynchronizer', 'customformatscoresyncer']);

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The reason as text in the panel language (singular by default); unknown ones come back as Cleanuparr's raw text. */
export function reasonLabel(raw: string, plural = false): string {
  const n = norm(raw);
  return REASONS.has(n) ? t(`media.cleanuparr.reason.${n}` as MessageKey, { count: plural ? 2 : 1 }) : raw;
}
export function strikeLabel(raw: string, plural = false): string {
  const n = norm(raw);
  return STRIKES.has(n) ? t(`media.cleanuparr.strike.${n}` as MessageKey, { count: plural ? 2 : 1 }) : raw;
}
export function jobLabel(raw: string): string {
  const n = norm(raw);
  return JOBS.has(n) ? t(`media.cleanuparr.job.${n}` as MessageKey) : raw;
}

type Item = { key: string; label: string; count: number };
const SPELL: Record<'reason' | 'strike', (k: string, plural: boolean) => string> = { reason: reasonLabel, strike: strikeLabel };

/** A counter's breakdowns as an ordered list (most to least) with their text in the panel language. */
export function breakdown(total: unknown, byKey: unknown, kind: 'reason' | 'strike'): CleanuparrBreakdown {
  const items: Item[] = Object.entries((byKey && typeof byKey === 'object' ? byKey : {}) as Record<string, unknown>)
    .filter(([, n]) => typeof n === 'number' && n > 0)
    .map(([key, n]) => ({ key, label: SPELL[kind](key, false), count: n as number }))
    .sort((a, b) => b.count - a.count);
  return { total: typeof total === 'number' ? total : items.reduce((s, i) => s + i.count, 0), items };
}

/** e.g. "contain blocked files" or, with several reasons, "3 contain blocked files, 1 stalled". */
export function describeReasons(items: Item[], kind: 'reason' | 'strike' = 'reason', total?: number): string {
  if (items.length === 0) return '';
  if (items.length === 1) return SPELL[kind](items[0].key, (total ?? items[0].count) !== 1);
  return items.map((i) => `${i.count} ${SPELL[kind](i.key, i.count !== 1)}`).join(', ');
}

/** What was remembered from the previous reading (counters come from a rolling window: they can go down). */
export interface CleanuparrBase {
  removals: { total: number; byKey: Record<string, number> };
  cleaned: { total: number; byKey: Record<string, number> };
  strikes: { total: number; byKey: Record<string, number> };
  jobsFailed: Record<string, number>;
  /** Ids of the clients and Arr apps that were not healthy. */
  unhealthy: Set<string>;
}

export interface CleanuparrChanges {
  removed?: { count: number; reasons: Item[] };
  cleaned?: { count: number; reasons: Item[] };
  strikes?: { count: number; types: Item[] };
  jobsFailed: { id: string; label: string; count: number }[];
  /** Those that have just become unhealthy (not the ones that already were). */
  unhealthy: CleanuparrHealthItem[];
}

const toMap = (b?: CleanuparrBreakdown) => ({ total: b?.total ?? 0, byKey: Object.fromEntries((b?.items ?? []).map((i) => [i.key, i.count])) });

/** Is there a real Cleanuparr reading? (without it nothing is compared and the baseline is left untouched). */
export const hasReading = (n: CleanuparrNotice | null | undefined): n is CleanuparrNotice => Boolean(n && n.live === true && n.removals);

export function baseOf(n: CleanuparrNotice): CleanuparrBase {
  return {
    removals: toMap(n.removals),
    cleaned: toMap(n.cleaned),
    strikes: toMap(n.strikes),
    jobsFailed: Object.fromEntries((n.jobs ?? []).map((j) => [j.id, j.failed])),
    unhealthy: new Set((n.health ?? []).filter((h) => !h.isHealthy).map((h) => h.id)),
  };
}

/** The reasons that have gone up since the previous reading. */
function risen(prev: Record<string, number>, cur?: CleanuparrBreakdown): Item[] {
  return (cur?.items ?? []).map((i) => ({ ...i, count: i.count - (prev[i.key] ?? 0) })).filter((i) => i.count > 0).sort((a, b) => b.count - a.count);
}

/**
 * Compares the current reading with the previous one. With no previous one (first reading after startup) there is nothing new:
 * only the baseline is set. A counter that goes up = N new; if it goes down or stays the same, only the baseline is readjusted.
 */
export function diffCleanuparr(prev: CleanuparrBase | undefined, cur: CleanuparrNotice): { changes: CleanuparrChanges; base: CleanuparrBase } {
  const base = baseOf(cur);
  const changes: CleanuparrChanges = { jobsFailed: [], unhealthy: [] };
  if (!prev) return { changes, base };
  const rose = (a: number, b: number) => (a > b ? a - b : 0);
  const removed = rose(base.removals.total, prev.removals.total);
  if (removed) changes.removed = { count: removed, reasons: risen(prev.removals.byKey, cur.removals) };
  const cleaned = rose(base.cleaned.total, prev.cleaned.total);
  if (cleaned) changes.cleaned = { count: cleaned, reasons: risen(prev.cleaned.byKey, cur.cleaned) };
  const strikes = rose(base.strikes.total, prev.strikes.total);
  if (strikes) changes.strikes = { count: strikes, types: risen(prev.strikes.byKey, cur.strikes) };
  for (const j of cur.jobs ?? []) {
    const n = rose(j.failed, prev.jobsFailed[j.id] ?? j.failed);
    if (n) changes.jobsFailed.push({ id: j.id, label: j.label, count: n });
  }
  changes.unhealthy = (cur.health ?? []).filter((h) => !h.isHealthy && !prev.unhealthy.has(h.id));
  return { changes, base };
}
