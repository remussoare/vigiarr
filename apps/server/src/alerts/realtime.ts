import type { AppDeps } from '../app.js';
import { evaluateAlerts } from './engine.js';
import { forgetDismissedAlerts, getDismissedAlerts } from './store.js';
import { listRules } from '../rules/store.js';
import type { HaState } from '../casa/ha-types.js';
import { dispatchAlerts, getNotifiedChannels, RESOLVE_AFTER_MS } from '../notifications/dispatcher.js';

import type { AlertsSummary } from '@vigiarr/shared';

export interface AlertsRealtimeHandle {
  trigger(immediate?: boolean): void;
  /** Evaluates now (or joins the evaluation in progress) and returns the summary without the dismissed alerts. */
  evaluateNow(): Promise<AlertsSummary>;
  /** Last full summary, including dismissed ones (whoever uses it must filter them). */
  getLatest(): AlertsSummary | undefined;
  stop(): void;
}

/** Attaches external channels (Telegram / ntfy) that have already notified each alert. */
function withNotifiedChannels(summary: AlertsSummary): AlertsSummary {
  return {
    ...summary,
    alerts: summary.alerts.map((a) => {
      const ch = getNotifiedChannels(a.id);
      return ch.length > 0 ? { ...a, notifiedChannels: ch } : a;
    }),
  };
}

/** Removes dismissed alerts from the summary and recomputes the counters. */
export function withoutDismissed(summary: AlertsSummary, dismissed: Set<string>): AlertsSummary {
  const enriched = withNotifiedChannels(summary);
  if (dismissed.size === 0) return enriched;
  const alerts = enriched.alerts.filter((a) => !dismissed.has(a.id));
  const count = (l: string) => alerts.filter((a) => a.level === l).length;
  return { total: alerts.length, criticos: count('critico'), graves: count('grave'), avisos: count('aviso'), info: count('info'), alerts };
}

/**
 * Publishes alert updates in real time over the WebSocket channel ('alerts' topic)
 * and dispatches external push notifications (ntfy, Telegram) to the configured channels.
 * Evaluations run one at a time: evaluating also runs the rules' actions.
 */
export function startAlertsRealtime(
  deps: AppDeps,
  opts: { intervalMs?: number; debounceMs?: number } = {},
): AlertsRealtimeHandle {
  const { intervalMs = 5_000, debounceMs = 300 } = opts;

  let timer: NodeJS.Timeout | undefined;
  let latestSummary: AlertsSummary | undefined;
  let running: Promise<AlertsSummary> | undefined;
  let again = false;
  let lastPublished = '';
  // Since when each dismissed alert has been missing (after a while it is considered resolved and the dismissal is forgotten).
  const missingSince = new Map<string, number>();

  const evaluateOnce = async (): Promise<AlertsSummary> => {
    const dismissed = getDismissedAlerts(deps.db);
    // Everything is evaluated; dismissed ones stay active for dispatch (they neither notify nor are considered resolved).
    const full = await evaluateAlerts(deps);
    latestSummary = full;
    const now = (deps.clock ?? Date.now)();
    const present = new Set(full.alerts.map((a) => a.id));
    const resolved: string[] = [];
    for (const id of dismissed) {
      if (present.has(id)) missingSince.delete(id);
      else if (!missingSince.has(id)) missingSince.set(id, now);
      else if (now - missingSince.get(id)! >= RESOLVE_AFTER_MS) resolved.push(id);
    }
    if (resolved.length) {
      forgetDismissedAlerts(deps.db, resolved);
      for (const id of resolved) missingSince.delete(id);
    }
    const publishAlerts = (visible: AlertsSummary) => {
      if (!deps.hub?.hasSubscribers('alerts')) return;
      const json = JSON.stringify(visible);
      if (json === lastPublished) return;
      lastPublished = json;
      const hasQuickActions = visible.alerts.some((a) => a.quickAction !== undefined);
      if (!hasQuickActions) {
        deps.hub.publish('alerts', visible);
        return;
      }
      if (deps.hub.hasSubscribers('alerts', 'admin')) {
        deps.hub.publish('alerts', visible, 'admin');
      }
      if (deps.hub.hasSubscribers('alerts', 'family')) {
        const sanitized: AlertsSummary = {
          ...visible,
          alerts: visible.alerts.map(({ quickAction: _q, ...a }) => a),
        };
        deps.hub.publish('alerts', sanitized, 'family');
      }
    };

    const visible = withoutDismissed(full, dismissed);
    // Only if something changes: the full summary every 5 s forced the page to repaint for no reason.
    publishAlerts(visible);
    await dispatchAlerts(deps, full.alerts, { silenced: dismissed }).catch(() => undefined);
    const enrichedFull = withNotifiedChannels(full);
    latestSummary = enrichedFull;
    const afterVisible = withoutDismissed(enrichedFull, dismissed);
    publishAlerts(afterVisible);
    return visible;
  };

  const evaluateNow = (): Promise<AlertsSummary> => {
    if (running) {
      // One is already in progress: repeated once when it finishes, to pick up whatever changed in the meantime.
      again = true;
      return running;
    }
    running = (async () => {
      try {
        let r = await evaluateOnce();
        while (again) {
          again = false;
          r = await evaluateOnce();
        }
        return r;
      } finally {
        running = undefined;
      }
    })();
    return running;
  };

  const run = () => {
    evaluateNow().catch(() => undefined);
  };

  const trigger = (immediate = false) => {
    if (immediate) {
      if (timer) clearTimeout(timer);
      timer = undefined;
      run();
      return;
    }
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      run();
    }, debounceMs);
  };

  // React to Home Assistant changes (e.g. water leak detected instantly)
  let offHaChange: (() => void) | undefined;
  let offHaStatus: (() => void) | undefined;
  // Ids used by "when it changes" rules (refreshed every so often: rules rarely change).
  let ruleIds = { at: 0, ids: new Set<string>() };
  const ruleEntities = () => {
    const now = Date.now();
    if (now - ruleIds.at > 5_000) {
      ruleIds = { at: now, ids: new Set(listRules(deps.db).filter((r) => r.enabled).flatMap((r) => [...r.triggers.map((t) => t.entityId ?? ''), ...r.conditions.map((c) => (c.type === 'device_state' ? (c.target ?? '') : '')), ...r.actions.map((a) => a.casa?.entityId ?? '')]).filter(Boolean)) };
    }
    return ruleIds.ids;
  };
  /** Numeric sensors (power, energy, temperature…) change every second and do not create alerts by themselves. */
  const relevant = (s: HaState) => {
    const domain = s.entity_id.split('.')[0];
    if (!['sensor', 'weather', 'sun', 'update', 'number', 'input_number', 'zone'].includes(domain)) return true;
    return ruleEntities().has(s.entity_id);
  };
  if (deps.ha) {
    offHaChange = deps.ha.onChange((s) => {
      if (relevant(s)) trigger(false);
    });
    offHaStatus = deps.ha.onStatus(() => trigger(true));
  }

  // Immediate initial evaluation in the background (in production)
  if (process.env.NODE_ENV !== 'test') setImmediate(run);

  // Background polling for server / Docker events and dispatch of external notifications
  const intervalTimer = setInterval(run, intervalMs);
  intervalTimer.unref?.();

  return {
    trigger,
    evaluateNow,
    getLatest: () => latestSummary,
    stop: () => {
      if (timer) clearTimeout(timer);
      clearInterval(intervalTimer);
      offHaChange?.();
      offHaStatus?.();
    },
  };
}
