import { t } from '../../i18n/index.js';
import type { CleanuparrHealthItem, CleanuparrJob, CleanuparrNotice } from '@vigiarr/shared';
import { breakdown, jobLabel } from '../cleanuparr-watch.js';
import { cleanUrl, safeFetch, type ConnectionConfig } from './types.js';

/** What Cleanuparr's `GET /api/v2/stats` returns (counters only, no titles). Everything is optional: it is read carefully. */
interface CleanuparrStats {
  removals?: { total?: number; byReason?: Record<string, number> };
  cleaned?: { total?: number; byReason?: Record<string, number> };
  strikes?: { total?: number; byType?: Record<string, number>; recovered?: number };
  jobs?: { byType?: Record<string, { total?: number; completed?: number; failed?: number; lastRunAt?: string | null; nextRunAt?: string | null }> };
  health?: {
    downloadClients?: HealthRow[];
    arrInstances?: HealthRow[];
  };
  timeframeHours?: number;
  generatedAt?: string;
}
interface HealthRow {
  id?: string;
  name?: string;
  type?: string;
  isHealthy?: boolean;
  lastChecked?: string | null;
  errorMessage?: string | null;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** No real Cleanuparr reading: with the reason (for the panel) if it was configured. */
function unavailable(error?: string): CleanuparrNotice {
  return { orphanCount: 0, lastMessage: error ?? t('media.cleanuparr.notConfigured'), live: false, ...(error ? { error } : {}) };
}

function healthOf(rows: HealthRow[] | undefined, kind: CleanuparrHealthItem['kind']): CleanuparrHealthItem[] {
  return (Array.isArray(rows) ? rows : []).map((r, i) => ({
    id: r.id ?? `${kind}-${i}`,
    name: r.name ?? r.type ?? t('media.unknown.name'),
    type: r.type ?? '',
    kind,
    isHealthy: r.isHealthy !== false,
    errorMessage: r.errorMessage ?? null,
    lastChecked: r.lastChecked ?? null,
  }));
}

/** Reads Cleanuparr's real counters (`/api/v2/stats`, key in `X-Api-Key`). Never throws: if it fails, it says why. */
export async function fetchCleanuparrNotice(
  conn?: ConnectionConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<CleanuparrNotice> {
  if (!conn || !conn.url) return unavailable();
  if (!conn.apiKey) return unavailable(t('media.cleanuparr.missingKey'));

  const res = await safeFetch(`${cleanUrl(conn.url)}/api/v2/stats`, { headers: { 'X-Api-Key': conn.apiKey } }, fetchImpl);
  if (!res) return unavailable(t('media.cleanuparr.noResponse'));
  if (res.status === 401 || res.status === 403) return unavailable(t('media.cleanuparr.rejectedKey', { status: res.status }));
  if (!res.ok) return unavailable(t('media.cleanuparr.httpError', { status: res.status }));
  let s: CleanuparrStats;
  try {
    s = (await res.json()) as CleanuparrStats;
  } catch {
    return unavailable(t('media.cleanuparr.badResponse'));
  }
  if (!s || typeof s !== 'object') return unavailable(t('media.cleanuparr.badResponse'));

  const removals = breakdown(s.removals?.total, s.removals?.byReason, 'reason');
  const cleaned = breakdown(s.cleaned?.total, s.cleaned?.byReason, 'reason');
  const strikes = { ...breakdown(s.strikes?.total, s.strikes?.byType, 'strike'), recovered: num(s.strikes?.recovered) };
  const jobs: CleanuparrJob[] = Object.entries(s.jobs?.byType ?? {}).map(([id, j]) => ({
    id,
    label: jobLabel(id),
    total: num(j.total),
    completed: num(j.completed),
    failed: num(j.failed),
    lastRunAt: j.lastRunAt ?? null,
    nextRunAt: j.nextRunAt ?? null,
  }));
  const health = [...healthOf(s.health?.downloadClients, 'download'), ...healthOf(s.health?.arrInstances, 'arr')];

  const lastRun = jobs.map((j) => (j.lastRunAt ? Date.parse(j.lastRunAt) : NaN)).filter(Number.isFinite);
  const generated = s.generatedAt ? Date.parse(s.generatedAt) : NaN;
  const hours = typeof s.timeframeHours === 'number' ? s.timeframeHours : undefined;
  const bits = [t('media.cleanuparr.summary.removed', { n: removals.total }), t('media.cleanuparr.summary.cleaned', { n: cleaned.total }), ...(strikes.total ? [t('media.cleanuparr.summary.strikes', { n: strikes.total })] : [])].join(', ');
  return {
    // Cleanuparr no longer counts "orphaned" items: the figure is not made up.
    orphanCount: 0,
    lastMessage: hours ? t('media.cleanuparr.summaryHours', { bits, hours }) : t('media.cleanuparr.summary', { bits }),
    lastRunAt: lastRun.length ? Math.max(...lastRun) : Number.isFinite(generated) ? generated : undefined,
    live: true,
    ...(hours !== undefined ? { timeframeHours: hours } : {}),
    removals,
    cleaned,
    strikes,
    jobs,
    health,
  };
}
