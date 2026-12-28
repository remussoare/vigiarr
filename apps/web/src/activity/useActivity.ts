import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import i18n from '../i18n';
import { useLive } from '../live/useLive';

export interface ActivityStep {
  label: string;
  at: number;
  ok: boolean | null;
}
export interface ActivityItem {
  id: string;
  source: 'panel' | 'scheduled';
  kind: string;
  target?: string | null;
  title: string;
  /** `neutral`: neither success nor failure (e.g. a test that never got to run). */
  status: 'running' | 'passed' | 'failed' | 'neutral';
  /** Text for the neutral state ("Could not be launched"). */
  statusLabel?: string | null;
  by: string | null;
  startedAt: number;
  finishedAt: number | null;
  steps?: ActivityStep[] | null;
  error?: string | null;
  details?: Record<string, unknown> | null;
}
export interface ScheduledJob {
  key: string;
  title: string;
  cadence: string;
  active: boolean;
  nextAt: number | null;
  lastAt: number | null;
  lastStatus: 'passed' | 'failed' | 'neutral' | 'running' | null;
  lastDurationMs: number | null;
}
export interface ActivityFeed {
  running: ActivityItem[];
  scheduled: ScheduledJob[];
  history: ActivityItem[];
  more: boolean;
  /** Server time zone, used to show the times in "Scheduled". */
  tz?: string;
}

/** "<1 s", "12 s", "2 min 10 s", "2 h 14 min". */
export function fmtDur(ms: number | null | undefined): string {
  if (ms == null || !(ms >= 0)) return '—';
  if (ms < 1000) return '<1 s';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) {
    const r = s % 60;
    return r ? `${m} min ${r} s` : `${m} min`;
  }
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}

/** Duration of each step (the next step marks when the previous one finished). */
export function stepDurs(steps: ActivityStep[], finishedAt: number | null): (number | null)[] {
  return steps.map((s, i) => {
    const end = i + 1 < steps.length ? steps[i + 1].at : finishedAt;
    return end != null && end >= s.at ? end - s.at : null;
  });
}

/** "5 min ago", "3 h ago", "2 days ago". Never "0 min ago". */
export function agoRel(t: number, now: number = Date.now()): string {
  const s = Math.max(0, (now - t) / 1000);
  if (s < 3600) return i18n.t('activity:ago.minutes', { n: Math.max(1, Math.round(s / 60)) });
  if (s < 86400) return i18n.t('activity:ago.hours', { n: Math.round(s / 3600) });
  const d = Math.round(s / 86400);
  return i18n.t('activity:ago.days', { count: d });
}

/** Self-updating clock (for the durations in "Running" while the drawer is open). */
export function useNow(everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

export const byLabel = (by: string | null, me: string) =>
  by === null || by === 'programado' ? i18n.t('activity:by.scheduled') : by === me ? i18n.t('activity:by.you') : i18n.t('activity:by.other', { name: by });

const KIND_ICON: Record<string, string> = {
  update: 'upgrade',
  rollback: 'history',
  delete: 'delete',
  clean: 'cleaning_services',
  smart_short: 'hard_drive',
  smart_long: 'hard_drive',
  smart_read: 'monitor_heart',
  raid_check: 'storage',
  updates: 'sync',
  casa: 'home',
  media: 'play_circle',
  project_build: 'deployed_code',
  project_deploy: 'deployed_code',
  project_operation: 'deployed_code',
  recover: 'build_circle',
};
export const kindIcon = (kind: string) => KIND_ICON[kind] ?? 'bolt';

/** History order: most recent first; for equal times, by the letter and number of the id (like the server). */
function newerFirst(a: ActivityItem, b: ActivityItem): number {
  if (a.startedAt !== b.startedAt) return b.startedAt - a.startedAt;
  if (a.id[0] !== b.id[0]) return a.id[0] < b.id[0] ? 1 : -1;
  return Number(b.id.slice(1)) - Number(a.id.slice(1));
}

/**
 * Activity center: one shared query (also used by the menu dot) + live updates over WebSocket.
 * The first page arrives through the query; "Show more" adds older pages. Whatever is already loaded is kept
 * when new activity arrives: it is merged by id and never emptied.
 */
export type HistFilter = 'all' | 'passed' | 'failed' | 'scheduled';
const matches = (h: ActivityItem, f: HistFilter) => (f === 'all' ? true : f === 'scheduled' ? h.source === 'scheduled' : h.status === f);

export function useActivityFeed(filter: HistFilter = 'all') {
  const q = useQuery({ queryKey: ['server', 'activity'], queryFn: () => api<ActivityFeed>('/server/activity'), refetchInterval: 120_000 });
  const live = useLive<ActivityFeed>('activity.now', q.data);
  // Older pages already loaded (for any filter) and, per filter, whether the server has more.
  const [extra, setExtra] = useState<ActivityItem[]>([]);
  const [moreBy, setMoreBy] = useState<Partial<Record<HistFilter, boolean>>>({});
  const [loadingMore, setLoadingMore] = useState(false);
  const busy = useRef(false);
  const base = live ?? q.data;
  // Everything seen in the history, by id: what drops off the first page when new activity arrives is not lost.
  const seen = useRef(new Map<string, ActivityItem>());
  const all = useMemo(() => {
    for (const e of extra) if (!seen.current.has(e.id)) seen.current.set(e.id, e);
    for (const h of base?.history ?? []) seen.current.set(h.id, h);
    const sorted = [...seen.current.values()].sort(newerFirst);
    if (sorted.length > 500) {
      seen.current = new Map(sorted.slice(0, 500).map((item) => [item.id, item]));
      return sorted.slice(0, 500);
    }
    return sorted;
  }, [base, extra]);
  const history = useMemo(() => all.filter((h) => matches(h, filter)), [all, filter]);

  // The server paginates WITHIN the filter: each "Show more" brings the next page of what is being viewed.
  async function fetchPage(f: HistFilter, after?: ActivityItem) {
    if (busy.current) return;
    busy.current = true;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams();
      if (f !== 'all') params.set('filter', f);
      if (after) {
        params.set('before', String(after.startedAt));
        params.set('beforeId', after.id);
      }
      const r = await api<ActivityFeed | undefined>(`/server/activity${params.size ? `?${params}` : ''}`);
      const page = r?.history ?? [];
      setExtra((x) => {
        const ids = new Set(x.map((h) => h.id));
        return [...x, ...page.filter((h) => !ids.has(h.id))];
      });
      setMoreBy((m) => ({ ...m, [f]: !!r?.more }));
    } catch {
      // No network or server error: "Show more" can be pressed again.
    } finally {
      busy.current = false;
      setLoadingMore(false);
    }
  }
  // When a filter is chosen for the first time its first page is requested (the general one may not include any).
  useEffect(() => {
    if (filter !== 'all' && moreBy[filter] === undefined) void fetchPage(filter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter]);
  function loadMore() {
    const oldest = history[history.length - 1];
    if (oldest) void fetchPage(filter, oldest);
  }
  return {
    running: base?.running ?? [],
    scheduled: base?.scheduled ?? [],
    history,
    /** The whole loaded history, unfiltered (for the counters). */
    allHistory: all,
    more: moreBy[filter] ?? (filter === 'all' ? (base?.more ?? false) : false),
    tz: base?.tz,
    loadMore,
    loadingMore,
    loading: q.isLoading,
  };
}

/** Is anything running? (the blue dot on the Activity button). Shares the query with the drawer. */
export function useActivityRunning(): boolean {
  const q = useQuery({ queryKey: ['server', 'activity'], queryFn: () => api<ActivityFeed>('/server/activity'), refetchInterval: 120_000 });
  const live = useLive<ActivityFeed>('activity.now', q.data);
  return (live ?? q.data)?.running.length ? true : false;
}
