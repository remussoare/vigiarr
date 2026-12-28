import type { AlertItem, MediaAlertRule, MediaAlerts } from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { describeReasons, diffCleanuparr, hasReading, type CleanuparrBase } from '../media/cleanuparr-watch.js';
import { EVENT_TTL_MS } from '../rules/support.js';
import { t } from '../i18n/index.js';

/** Media event alerts carry this prefix: dispatch sends them only once, with no reminders or "resolved". */
export const MEDIA_EVENT_PREFIX = 'media:event:';
/** "Client or Arr not responding" state alert: stable id while it lasts. */
export const UNHEALTHY_PREFIX = 'media:cleanuparr:unhealthy:';

interface State {
  /** What Cleanuparr had in the previous reading (memory only: after a restart the first reading is the baseline again and does not alert). */
  base?: CleanuparrBase;
  /** Ids of the discarded downloads already seen in the Radarr/Sonarr history (undefined = no reading yet: the first only notes). */
  seenFailures?: Set<string>;
  events: Map<string, { alert: AlertItem; expiresAt: number }>;
}
const states = new WeakMap<AppDeps, State>();

/** Applies the level chosen by the user: vital skips the wait and rises to critical; muted is not sent (but is visible in the panel). */
export function withPriority(alert: AlertItem, rule: MediaAlertRule): AlertItem {
  if (rule.level === 'vital') return { ...alert, level: 'critico', priorityOverride: 'vital' };
  if (rule.level === 'silenciado') return { ...alert, priorityOverride: 'silenciado' };
  return alert;
}

const base = (id: string, now: number): Pick<AlertItem, 'id' | 'source' | 'timestamp' | 'href' | 'actionLabel'> => ({
  id,
  source: 'media',
  timestamp: now,
  href: '/multimedia',
  actionLabel: t('alerts.action.media'),
});
const downloads = (count: number) => t('alerts.count.downloads', { count });
const times = (count: number) => t('alerts.count.times', { count });

/**
 * Media alerts that do not go through rules: what Cleanuparr reports and the downloads Radarr/Sonarr flag as problematic.
 * Event ones (removed, cleaned, strikes, failed job, failed download) are created once and last EVENT_TTL_MS;
 * state ones (client or Arr not responding) exist while it keeps failing. Several news in one reading = a single alert.
 */
export function mediaAlerts(deps: AppDeps, overview: any, now: number, cfg: MediaAlerts): AlertItem[] {
  let st = states.get(deps);
  if (!st) states.set(deps, (st = { events: new Map() }));
  for (const [id, e] of st.events) if (e.expiresAt <= now) st.events.delete(id);
  const emit = (alert: AlertItem, rule: MediaAlertRule) => {
    if (rule.enabled) st!.events.set(alert.id, { alert: withPriority(alert, rule), expiresAt: now + EVENT_TTL_MS });
  };
  const out: AlertItem[] = [];

  // New discards from the Radarr/Sonarr history (with title). The first reading only notes what was already there.
  let fresh: Array<{ id: string; title: string; reason: string }> = [];
  if (Array.isArray(overview?.failures)) {
    const list: Array<{ id: string; title: string; reason: string }> = overview.failures.filter((f: any) => f?.id);
    if (st.seenFailures) fresh = list.filter((f) => !st!.seenFailures!.has(f.id));
    st.seenFailures = new Set([...(st.seenFailures ?? []), ...list.map((f) => f.id)].slice(-500));
  }

  // Cleanuparr: real reading (without it nothing is compared or the baseline touched: an outage is not "everything new" on return).
  const cu = overview?.cleanuparr;
  let removedByCleanuparr = 0;
  let removedReasons: Array<{ key: string; label: string; count: number }> = [];
  if (hasReading(cu)) {
    const { changes, base: next } = diffCleanuparr(st.base, cu);
    st.base = next;
    if (changes.removed) {
      removedByCleanuparr = changes.removed.count;
      removedReasons = changes.removed.reasons.map((r) => ({ ...r }));
    }
    if (changes.cleaned) {
      const { count, reasons } = changes.cleaned;
      const why = describeReasons(reasons, 'reason', count);
      emit({ ...base(`${MEDIA_EVENT_PREFIX}cleanuparr:cleaned:${now}`, now), level: 'info', icon: 'cleaning_services', title: why ? t('alerts.cleaned.titleWhy', { what: downloads(count), why }) : t('alerts.cleaned.title', { what: downloads(count) }), detail: t('alerts.cleaned.detail') }, cfg.cleaned);
    }
    if (changes.strikes) {
      const { count, types } = changes.strikes;
      const why = describeReasons(types, 'strike', count);
      emit({ ...base(`${MEDIA_EVENT_PREFIX}cleanuparr:strikes:${now}`, now), level: 'info', icon: 'gavel', title: why ? t('alerts.strikes.titleWhy', { what: t('alerts.count.strikes', { count }), why }) : t('alerts.strikes.title', { what: t('alerts.count.strikes', { count }) }), detail: t('alerts.strikes.detail') }, cfg.strikes);
    }
    if (changes.jobsFailed.length) {
      const jobs = changes.jobsFailed;
      const one = jobs.length === 1;
      emit({
        ...base(`${MEDIA_EVENT_PREFIX}cleanuparr:jobs:${now}`, now),
        level: 'aviso',
        icon: 'work_history',
        title: one ? t('alerts.jobs.title', { label: jobs[0].label, times: times(jobs[0].count) }) : t('alerts.jobs.titleMany', { count: jobs.length }),
        detail: one ? t('alerts.jobs.detail') : jobs.map((j) => t('alerts.jobs.item', { label: j.label, times: times(j.count) })).join(' · '),
      }, cfg.job);
    }
    // Download clients and Arr: state alert with stable id (dispatch considers it resolved after 60 s of absence).
    if (cfg.unhealthy.enabled) {
      for (const h of cu.health ?? []) {
        if (h.isHealthy) continue;
        const error = h.errorMessage?.trim();
        out.push(withPriority({ ...base(`${UNHEALTHY_PREFIX}${h.id}`, now), level: 'grave', icon: 'monitor_heart', title: t('alerts.unhealthy.title', { name: h.name }), detail: error ? `${h.type ? `${h.type}: ` : ''}${error}` : t('alerts.unhealthy.detail', { type: h.type || t('alerts.service') }) }, cfg.unhealthy));
      }
    }
  }

  // Merge without duplicating: of the N removed by Cleanuparr, M have a title in the history (up to M ≤ N matched).
  const matched = cfg.failed.enabled ? Math.min(fresh.length, removedByCleanuparr) : 0;
  if (fresh.length && cfg.failed.enabled) {
    const one = fresh.length === 1;
    emit({
      ...base(`${MEDIA_EVENT_PREFIX}download-failed:${now}`, now),
      level: 'grave',
      icon: 'error',
      title: one ? t(matched > 0 ? 'alerts.failed.titleBy' : 'alerts.failed.title', { title: fresh[0].title }) : matched ? t('alerts.failed.manyBy', { count: fresh.length, matched }) : t('alerts.failed.many', { count: fresh.length }),
      detail: one ? fresh[0].reason : fresh.map((f, i) => t(i < matched ? 'alerts.failed.itemBy' : 'alerts.failed.item', { title: f.title, reason: f.reason })).join(' · '),
    }, cfg.failed);
  }
  // The generic Cleanuparr alert only covers the removed ones without a title.
  const rest = removedByCleanuparr - matched;
  if (rest > 0) {
    let left = matched;
    const reasons = removedReasons.map((r) => { const take = Math.min(left, r.count); left -= take; return { ...r, count: r.count - take }; }).filter((r) => r.count > 0);
    const why = describeReasons(reasons, 'reason', rest);
    emit({ ...base(`${MEDIA_EVENT_PREFIX}cleanuparr:removed:${now}`, now), level: 'aviso', icon: 'delete_sweep', title: why ? t('alerts.removed.titleWhy', { what: downloads(rest), why }) : t('alerts.removed.title', { what: downloads(rest) }), detail: t('alerts.removed.detail') }, cfg.removed);
  }

  return [...out, ...[...st.events.values()].map((e) => e.alert)];
}

/** Tests only: forgets what it remembered (as after a restart). */
export function resetMediaAlerts(deps: AppDeps): void {
  states.delete(deps);
}
