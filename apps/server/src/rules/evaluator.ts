import type { AlertItem, AlertSource, AutomationRule, RuleAction, RuleCondition, RuleTrigger } from '@vigiarr/shared';
import { decorateAlerts } from '../botones/press.js';
import type { AppDeps } from '../app.js';
import { getTimeFired, listRules, markTimeFired, recordRuleRun, recordRuleTrigger } from './store.js';
import { casaState } from '../casa/service.js';
import { getDockerService } from '../server/docker/service.js';
import { isCrashed } from '../server/docker/manual-stops.js';
import { listUptimeMonitorStates } from '../server/uptime/monitor.js';
import { globalVars, mediaExtraVars, hhmmOf, isoWeekday, stateLabelEs } from './labels.js';
import { homeLocation, sunTimes } from './sun.js';
import { getSettings } from '../settings/store.js';
import { CLEANUPARR_EVENTS, EVENT_TTL_MS, intervalSecondsOf, isEventTrigger, isTime, minutesOf, ruleProblems, usesTransition } from './support.js';
import { describeReasons, diffCleanuparr, hasReading, type CleanuparrBase, type CleanuparrChanges } from '../media/cleanuparr-watch.js';
import { interpolate, runRuleAction } from './actions.js';
import { t } from '../i18n/index.js';

/** Data the alerts engine already has and shares with the rules (so it is not requested twice). */
export interface RulesContext {
  overview?: any;
  containers?: Array<{ name: string; state: string; lastExit?: { code?: number | null; oom?: boolean } | null }>;
  fs?: Array<{ mount: string; percent: number }>;
}

interface MediaLike {
  id: string;
  title: string;
  year?: number;
  type: 'movie' | 'tv';
  mediaSource?: string;
  jellyfinUrl?: string;
  plexUrl?: string;
  poster?: string;
  overview?: string;
  rating?: number;
  webUrl?: string;
}

/** Movie/Series label in the panel language. */
const mediaTypeLabel = (type: 'movie' | 'tv'): string => t(type === 'movie' ? 'rules.media.movie' : 'rules.media.series');

/** Something that meets the trigger right now (a device, a disk, a container, a release…). */
interface Match {
  key: string;
  detail: string;
  vars: Record<string, string>;
  media?: MediaLike;
}

/** Memory of each rule between evaluations: what was active, when it acted and which releases it has already seen. */
interface Runtime {
  version: number;
  primed: boolean;
  active: Set<string>;
  lastFired: Map<string, number>;
  seenMedia: Set<string>;
  /** Last seen state of each device (for "from / to" triggers). Key: "trigger|device". */
  lastState: Map<string, string>;
  /** "For at least": changes waiting for the state to hold. Key: "trigger|device". */
  pending: Map<string, { since: number; state: string; from: string }>;
  /** Last time each interval trigger fired. */
  lastInterval: Map<number, number>;
  /** Sensors that were already active when the home became empty (an open window is not an intrusion). Per trigger. */
  awayBaseline: Map<number, Set<string>>;
  /** What Cleanuparr had in the previous reading (without it, the first reading only sets the baseline and does not alert). */
  cleanuparrBase?: CleanuparrBase;
  /** "Failed download": a real reading of the queue has been seen (what was already failing at startup does not fire). */
  failedPrimed: boolean;
}

const SEEN_MEDIA_MAX = 500;

const runtimes = new WeakMap<AppDeps, Map<string, Runtime>>();
const events = new WeakMap<AppDeps, Map<string, { alert: AlertItem; ruleId: string; expiresAt: number }>>();
// Rules act: two simultaneous evaluations must not run the same action twice.
let chain: Promise<unknown> = Promise.resolve();

function runtimeOf(deps: AppDeps, rule: AutomationRule): Runtime {
  let all = runtimes.get(deps);
  if (!all) runtimes.set(deps, (all = new Map()));
  let rt = all.get(rule.id);
  // When a rule is edited it starts from scratch (what is already active does not count as a change).
  if (!rt || rt.version !== rule.updatedAt) {
    rt = { version: rule.updatedAt, primed: false, active: new Set(), lastFired: new Map(), seenMedia: new Set(), lastState: new Map(), pending: new Map(), lastInterval: new Map(), awayBaseline: new Map(), failedPrimed: false };
    all.set(rule.id, rt);
  }
  return rt;
}

const isOnLike = (s: string) => s === 'on' || s === 'open' || s === 'active';

function sourceOf(rule: AutomationRule): AlertSource {
  switch (rule.category) {
    case 'docker':
      return 'docker';
    case 'servidor':
      return 'servidor';
    case 'media':
      return 'media';
    default:
      return 'casa';
  }
}

function mediaMatches(trigger: RuleTrigger, item: MediaLike): boolean {
  const { mediaSource, mediaType } = trigger;
  const from = (s: string) => item.mediaSource === s || item.id?.startsWith(`${s}-`);
  const sourceOk =
    !mediaSource ||
    mediaSource === 'any' ||
    (mediaSource === 'jellyfin' && (from('jellyfin') || !item.mediaSource)) ||
    (mediaSource !== 'jellyfin' && from(mediaSource));
  const typeOk = !mediaType || mediaType === 'all' || item.type === mediaType;
  return sourceOk && typeOk;
}

/**
 * Evaluates the active rules: runs their actions only when the trigger becomes true
 * (a light turns on, a disk exceeds the threshold, a new release…), never while it stays the same.
 * Returns the rules' alerts: state alerts while they last; event alerts, for a day.
 */
export function evaluateRules(deps: AppDeps, ctx: RulesContext = {}): Promise<AlertItem[]> {
  const run = chain.then(() => evaluateNow(deps, ctx));
  chain = run.catch(() => undefined);
  return run;
}

async function evaluateNow(deps: AppDeps, ctx: RulesContext): Promise<AlertItem[]> {
  const now = (deps.clock ?? Date.now)();
  const evs = events.get(deps) ?? new Map();
  events.set(deps, evs);

  const rules = listRules(deps.db).filter((r) => r.enabled && ruleProblems(r).length === 0);
  const enabledIds = new Set(rules.map((r) => r.id));
  for (const [id, e] of evs) if (e.expiresAt <= now || !enabledIds.has(e.ruleId)) evs.delete(id);
  if (rules.length === 0) return [];

  // Home state (Home Assistant + native ONVIF cameras), only once
  let casa: ReturnType<typeof casaState> | null = null;
  try {
    const st = casaState(deps);
    if (st.status !== 'unset') casa = st;
  } catch {
    casa = null;
  }
  const people = casa?.people ?? [];
  const everyoneAway = people.length > 0 && people.every((p) => p.home === false);
  const zoneNames = new Map((casa?.floors ?? []).flatMap((f) => f.zones.map((z) => [z.id, z.name] as const)));
  const hora = hhmmOf(now);
  const rawStates = deps.ha?.snapshot().states;
  const home = homeLocation(rawStates, getSettings(deps.db).weatherLocation);
  /** Time (ms) of today's sunrise or sunset (server day) at home; null if it is unknown where home is. */
  const sunToday = (ev: 'sunrise' | 'sunset'): number | null => {
    if (!home) return null;
    const noon = new Date(now);
    noon.setHours(12, 0, 0, 0);
    const t = sunTimes(noon.getTime(), home.lat, home.lon)[ev];
    return Number.isFinite(t) ? t : null;
  };

  /** Variables of a device for the texts: the usual ones (state, zone) and the new ones in Spanish. */
  const deviceVars = (dev: NonNullable<typeof casa>['devices'][string], from?: string): Record<string, string> => {
    const habitacion = dev.zone ? (zoneNames.get(dev.zone) ?? '') : '';
    return {
      device: dev.name,
      zone: dev.zone ?? '',
      state: dev.state,
      estado: stateLabelEs(dev, dev.state),
      habitación: habitacion,
      habitacion,
      entity_id: dev.id,
      ...(from !== undefined ? { from, estado_anterior: stateLabelEs(dev, from) } : {}),
    };
  };

  // Disks: those of the alerts engine or, if it does not provide them, those of the monitor
  let fs = ctx.fs;
  if (!fs) {
    const srv = deps.monitor?.latest();
    fs = srv?.glances?.available ? (srv.glances.snapshot.fs ?? []) : [];
  }

  // Containers: those of the alerts engine or, if there are Docker rules, requested once
  let containers = ctx.containers;
  if (!containers && deps.docker && rules.some((r) => r.triggers.some((t) => t.domain === 'docker'))) {
    const r = await getDockerService(deps, deps.docker).list({ lanHost: '', refreshStats: false }).catch(() => null);
    containers = r?.available ? r.containers : [];
  }

  let overview = ctx.overview;
  if (overview === undefined && deps.mediaService && rules.some((r) => r.triggers.some((t) => t.domain === 'media'))) {
    overview = await deps.mediaService.getOverview().catch(() => null);
  }

  const monitors = rules.some((r) => r.triggers.some((t) => t.domain === 'servidor' && (t.event === 'uptime_down' || t.event === 'uptime_up')))
    ? listUptimeMonitorStates(deps.db).filter((m) => m.enabled)
    : [];

  let timeFired: Record<string, number> | undefined;

  /** Is the condition met right now? Those that cannot be checked (unknown device…) are not met. */
  const holds = (cond: RuleCondition): boolean => {
    if (cond.type === 'presence') return everyoneAway === (cond.operator !== 'is_false');
    if (cond.type === 'disk_percent') {
      const target = Number(cond.value) || 90;
      const relevant = cond.target ? fs!.filter((f) => f.mount === cond.target) : fs!;
      if (cond.target && relevant.length === 0) return false;
      const maxDisk = Math.max(0, ...relevant.map((f) => f.percent));
      if (cond.operator === '>=') return maxDisk >= target;
      if (cond.operator === '<') return maxDisk < target;
      return true;
    }
    if (cond.type === 'device_state') {
      const dev = cond.target ? casa?.devices[cond.target] : undefined;
      if (!dev) return false;
      if (cond.value === '*') return true; // "Any": it is enough for the device to exist
      const is = dev.state === String(cond.value);
      return cond.operator === '!=' ? !is : is;
    }
    if (cond.type === 'sun') {
      const rise = sunToday('sunrise');
      const set = sunToday('sunset');
      if (rise === null || set === null) return false;
      const day = now >= rise && now < set;
      return cond.value === 'day' ? day : !day;
    }
    if (cond.type === 'numeric_state') {
      const v = Number(rawStates?.[cond.target ?? '']?.state);
      return Number.isFinite(v) && (cond.above === undefined || v > cond.above) && (cond.below === undefined || v < cond.below);
    }
    if (cond.type === 'time_range') {
      if (!isTime(cond.after) || !isTime(cond.before)) return false;
      const start = minutesOf(cond.after);
      const end = minutesOf(cond.before);
      const cur = minutesOf(hora);
      const crosses = start > end;
      const inside = start === end ? true : crosses ? cur >= start || cur < end : cur >= start && cur < end;
      if (!inside) return false;
      if (!cond.weekdays?.length) return true;
      // A time window that crosses midnight belongs to the day it starts: at 03:00 on Saturday, Friday counts.
      const day = crosses && cur < end ? ((isoWeekday(now) + 5) % 7) + 1 : isoWeekday(now);
      return cond.weekdays.includes(day);
    }
    return true;
  };

  /** What a trigger meets right now (and the rule memory it needs for "from / to", "for"…). */
  const collect = (rule: AutomationRule, rt: Runtime, trigger: RuleTrigger, ti: number, cu: CleanuparrChanges | undefined): Match[] => {
    const matches: Match[] = [];
    if (!everyoneAway) rt.awayBaseline.delete(ti);
    if (trigger.domain === 'casa' && casa) {
      if (trigger.event === 'state_changed' && usesTransition(trigger)) {
        // Like Home Assistant: fires when the state CHANGES from "from" to "to" ("*" or empty = any).
        const dev = casa.devices[trigger.entityId!];
        if (dev) {
          const lk = `${ti}|${dev.id}`;
          const prev = rt.lastState.get(lk);
          rt.lastState.set(lk, dev.state);
          const any = (v?: string) => !v || v === '*';
          const to = trigger.to ?? trigger.state;
          const forMs = (trigger.forMinutes ?? 0) * 60_000;
          const changed = prev !== undefined && prev !== dev.state;
          if (changed && (any(trigger.from) || prev === trigger.from) && (any(to) || dev.state === to)) {
            if (forMs > 0) rt.pending.set(lk, { since: now, state: dev.state, from: prev });
            else matches.push({ key: `${dev.id}@${now}`, detail: `${dev.name}: ${prev} → ${dev.state}`, vars: deviceVars(dev, prev) });
          } else if (changed) {
            rt.pending.delete(lk);
          }
          // "For at least": only fires if the new state has held for all that time.
          const p = rt.pending.get(lk);
          if (p) {
            if (dev.state !== p.state) rt.pending.delete(lk);
            else if (now - p.since >= forMs) {
              rt.pending.delete(lk);
              matches.push({ key: `${dev.id}@${p.since}`, detail: t('rules.match.forAtLeast', { name: dev.name, from: p.from, state: dev.state, minutes: trigger.forMinutes ?? 0 }), vars: deviceVars(dev, p.from) });
            }
          }
        }
      } else if (trigger.event === 'numeric_state') {
        // Like Home Assistant: fires when ENTERING the range (above / below), not while it stays inside.
        const st = rawStates?.[trigger.entityId!];
        const v = st ? Number(st.state) : NaN;
        const inRange = Number.isFinite(v) && (trigger.above === undefined || v > trigger.above) && (trigger.below === undefined || v < trigger.below);
        const lk = `${ti}|num|${trigger.entityId}`;
        if (!inRange) rt.pending.delete(lk);
        else {
          if (!rt.pending.has(lk)) rt.pending.set(lk, { since: now, state: 'dentro', from: '' });
          if (now - rt.pending.get(lk)!.since >= (trigger.forMinutes ?? 0) * 60_000) {
            const unidad = String(st!.attributes?.unit_of_measurement ?? '');
            const name = String(st!.attributes?.friendly_name ?? trigger.entityId);
            matches.push({ key: trigger.entityId!, detail: t('rules.match.numeric', { name, value: st!.state, unit: unidad ? ` ${unidad}` : '' }), vars: { device: name, valor: st!.state, unidad, entity_id: trigger.entityId! } });
          }
        }
      } else if (trigger.event === 'state_changed') {
        // Only the exact device: never a "similar" one by name.
        const dev = casa.devices[trigger.entityId!];
        const wanted = trigger.state?.trim();
        if (dev && (wanted ? dev.state === wanted : isOnLike(dev.state))) {
          matches.push({ key: dev.id, detail: t('rules.match.stateIs', { name: dev.name, state: dev.state }), vars: deviceVars(dev) });
        }
      } else if (trigger.event === 'everyone_away' && everyoneAway) {
        if (trigger.entityId) {
          const dev = casa.devices[trigger.entityId];
          if (dev && isOnLike(dev.state)) matches.push({ key: dev.id, detail: t('rules.match.activeWhileAway', { name: dev.name }), vars: deviceVars(dev) });
        } else {
          const securityOn = Object.values(casa.devices).filter(
            (d) => ['motion', 'door', 'window', 'garage_door', 'opening', 'occupancy'].includes(d.attrs.deviceClass ?? '') && isOnLike(d.state),
          );
          let baseline = rt.awayBaseline.get(ti);
          if (!baseline) rt.awayBaseline.set(ti, (baseline = new Set(securityOn.map((d) => d.id))));
          // What was already active on leaving does not count while it stays that way; if it closes and opens again, it does.
          for (const id of baseline) if (!securityOn.some((d) => d.id === id)) baseline.delete(id);
          const active = securityOn.filter((d) => !baseline!.has(d.id));
          if (active.length) {
            const names = active.map((s) => s.name).join(', ');
            matches.push({ key: 'actividad', detail: t('rules.match.detectedIn', { names }), vars: { device: names } });
          }
        }
      } else if (trigger.event === 'everyone_left' && everyoneAway) {
        matches.push({ key: 'fuera', detail: t('rules.match.nobodyHome'), vars: {} });
      } else if (trigger.event === 'someone_home' || trigger.event === 'someone_left') {
        // One entry per person: fires when each one arrives (or leaves); with entityId, only that person.
        const arriving = trigger.event === 'someone_home';
        for (const p of people) {
          if (trigger.entityId && p.id !== trigger.entityId) continue;
          if (arriving ? p.home === true : p.home === false) {
            matches.push({ key: `${arriving ? 'llega' : 'sale'}:${p.id}`, detail: arriving ? t('rules.match.arrived', { name: p.name }) : t('rules.match.left', { name: p.name }), vars: { device: p.name } });
          }
        }
      } else if (trigger.event === 'camera_detection') {
        for (const dev of Object.values(casa.devices)) {
          if (dev.kind !== 'camera' || !dev.attrs.motion) continue;
          if (trigger.entityId && dev.id !== trigger.entityId) continue;
          const kind = dev.attrs.motionKind ?? 'motion';
          if (trigger.detectionKind && trigger.detectionKind !== 'any' && kind !== trigger.detectionKind) continue;
          matches.push({
            key: `cam:${dev.id}:${kind}`,
            detail: t('rules.match.cameraDetection', { name: dev.name, kind }),
            vars: { ...deviceVars(dev), camera: dev.name, kind, tipo: kind },
          });
        }
      }
    } else if (trigger.domain === 'servidor' && trigger.event === 'disk_threshold') {
      const threshold = trigger.threshold ?? 90;
      for (const f of fs!) {
        if ((trigger.mount && f.mount !== trigger.mount) || f.percent < threshold) continue;
        matches.push({ key: f.mount, detail: t('rules.match.disk', { mount: f.mount, percent: f.percent, threshold }), vars: { mount: f.mount, percent: String(f.percent), threshold: String(threshold) } });
      }
    } else if (trigger.domain === 'servidor' && (trigger.event === 'uptime_down' || trigger.event === 'uptime_up')) {
      const wanted = trigger.event === 'uptime_down' ? 'down' : 'up';
      for (const mon of monitors) {
        if (trigger.monitorId && mon.id !== trigger.monitorId) continue;
        if (mon.lastStatus !== wanted) continue;
        const err = mon.lastError ?? '';
        matches.push({
          key: `uptime:${mon.id}:${wanted}`,
          detail: wanted === 'down'
            ? t('rules.match.uptimeDown', { name: mon.name, error: err || 'down' })
            : t('rules.match.uptimeUp', { name: mon.name }),
          vars: { monitor: mon.name, device: mon.name, url: mon.url, error: err, status: mon.lastStatus },
        });
      }
    } else if (trigger.domain === 'docker' && trigger.event === 'container_down') {
      for (const c of containers ?? []) {
        if (trigger.containerName && c.name !== trigger.containerName) continue;
        if (!isCrashed(deps, c, now)) continue;
        matches.push({ key: c.name, detail: t('rules.match.containerDown', { name: c.name, state: c.state }), vars: { container: c.name, state: c.state } });
      }
    } else if (trigger.domain === 'media' && trigger.event === 'download_failed') {
      // Downloads that Radarr or Sonarr discarded (history), with title; the queue with alerts no longer counts.
      const failures: Array<{ id: string; title: string; reason: string; source: string }> = Array.isArray(overview?.failures) ? overview.failures : [];
      for (const f of failures) {
        if (!f?.id) continue;
        if (trigger.mediaSource && trigger.mediaSource !== 'any' && f.source.toLowerCase() !== trigger.mediaSource) continue;
        matches.push({ key: `failed:${f.id}`, detail: t('rules.match.downloadFailed', { title: f.title, reason: f.reason, source: f.source }), vars: { title: f.title, motivo: f.reason, origen: f.source, por: '' } });
      }
    } else if (trigger.domain === 'media' && (CLEANUPARR_EVENTS as readonly string[]).includes(trigger.event)) {
      // Cleanuparr gives counters, without titles: amount and reason. `cu` is already what changed since the previous reading.
      if (trigger.event === 'cleanuparr_removed' && cu?.removed) {
        const { count, reasons } = cu.removed;
        const motivo = describeReasons(reasons, 'reason', count);
        matches.push({ key: `removed@${now}`, detail: motivo ? t('rules.match.cleanuparr.removedReason', { count, reason: motivo }) : t('rules.match.cleanuparr.removed', { count }), vars: { cantidad: String(count), motivo } });
      } else if (trigger.event === 'cleanuparr_cleaned' && cu?.cleaned) {
        const { count, reasons } = cu.cleaned;
        const motivo = describeReasons(reasons, 'reason', count);
        matches.push({ key: `cleaned@${now}`, detail: motivo ? t('rules.match.cleanuparr.cleanedReason', { count, reason: motivo }) : t('rules.match.cleanuparr.cleaned', { count }), vars: { cantidad: String(count), motivo } });
      } else if (trigger.event === 'cleanuparr_strikes' && cu?.strikes) {
        const { count, types } = cu.strikes;
        const tipo = describeReasons(types, 'strike', count);
        matches.push({ key: `strikes@${now}`, detail: tipo ? t('rules.match.cleanuparr.strikesType', { count, type: tipo }) : t('rules.match.cleanuparr.strikes', { count }), vars: { cantidad: String(count), tipo } });
      } else if (trigger.event === 'cleanuparr_unhealthy') {
        for (const h of cu?.unhealthy ?? []) {
          const error = h.errorMessage?.trim() || t('rules.match.cleanuparr.noResponse');
          matches.push({ key: `unhealthy:${h.id}@${now}`, detail: t('rules.match.cleanuparr.unhealthy', { name: h.name, error }), vars: { device: h.name, tipo: h.type, error } });
        }
      } else if (trigger.event === 'cleanuparr_job_failed') {
        for (const j of cu?.jobsFailed ?? []) {
          matches.push({ key: `job:${j.id}@${now}`, detail: t('rules.match.cleanuparr.jobFailed', { job: j.label, count: j.count }), vars: { trabajo: j.label, cantidad: String(j.count) } });
        }
      }
    } else if (trigger.domain === 'media') {
      const recent: MediaLike[] = Array.isArray(overview?.recentlyAdded) ? overview.recentlyAdded : [];
      for (const item of recent) {
        if (!item?.id || !mediaMatches(trigger, item)) continue;
        const typeLabel = mediaTypeLabel(item.type);
        matches.push({
          key: item.id,
          detail: t('rules.match.newMedia', { type: typeLabel, title: item.title, year: item.year || t('rules.media.premiere') }),
          vars: { title: item.title, year: String(item.year || ''), type: typeLabel, source: item.mediaSource || t('rules.media.sourceDefault'), ...mediaExtraVars(item) },
          media: item,
        });
      }
    } else if (trigger.domain === 'schedule' && trigger.event === 'time') {
      // Once per target minute: the minute it fired is stored, so neither the evaluation every 5 s nor a restart repeats it.
      const minute = Math.floor(now / 60_000);
      const dayOk = !trigger.weekdays?.length || trigger.weekdays.includes(isoWeekday(now));
      if (isTime(trigger.at) && trigger.at === hora && dayOk) {
        timeFired ??= getTimeFired(deps.db);
        if ((timeFired[`${rule.id}#${ti}`] ?? -1) < minute) matches.push({ key: `hora-${minute}`, detail: t('rules.match.atTime', { time: trigger.at }), vars: { interval: '' } });
      }
    } else if (trigger.domain === 'schedule' && trigger.event === 'sun') {
      // Today's sunrise or sunset (+ offset); once a day, even if the server restarts.
      const ts = sunToday(trigger.sunEvent!);
      if (ts !== null) {
        const target = ts + (trigger.offsetMinutes ?? 0) * 60_000;
        const minute = Math.floor(target / 60_000);
        timeFired ??= getTimeFired(deps.db);
        if (now >= target && now < target + 15 * 60_000 && (timeFired[`${rule.id}#${ti}`] ?? -1) < minute) {
          matches.push({ key: `sol-${minute}`, detail: trigger.sunEvent === 'sunset' ? t('rules.match.sunset') : t('rules.match.sunrise'), vars: {} });
        }
      }
    } else if (trigger.domain === 'schedule') {
      const every = (intervalSecondsOf(trigger) ?? 0) * 1000;
      const last = rt.lastInterval.get(ti) ?? rule.lastTriggeredAt;
      if (!last || now - last >= every) {
        matches.push({ key: `intervalo-${now}`, detail: t('rules.match.interval', { seconds: every / 1000 }), vars: { interval: String(every / 1000) } });
      }
    }
    return matches;
  };

  const stateAlerts = new Map<string, AlertItem>();

  for (const rule of rules) {
    const rt = runtimeOf(deps, rule);
    // ALL conditions must be met.
    const conditionsMet = (rule.conditions ?? []).every(holds);
    let fired = false;

    // Cleanuparr: compared only once per rule against its previous reading (the first only sets the baseline).
    let cu: CleanuparrChanges | undefined;
    if (rule.triggers.some((t) => t.domain === 'media' && ((CLEANUPARR_EVENTS as readonly string[]).includes(t.event) || t.event === 'download_failed')) && hasReading(overview?.cleanuparr)) {
      const r = diffCleanuparr(rt.cleanuparrBase, overview.cleanuparr);
      rt.cleanuparrBase = r.base;
      cu = r.changes;
    }
    const haveFailures = Array.isArray(overview?.failures);

    for (const [ti, trigger] of rule.triggers.entries()) {
      const matches = collect(rule, rt, trigger, ti, cu);
      const pk = (k: string) => `${ti}|${k}`;

      // What has just started to be met? What was already met at startup (or when the rule was edited) does not count.
      let fresh: Match[];
      if (trigger.domain === 'media' && trigger.event === 'download_failed') {
        // Without a history reading nothing is known. The first reading only notes what was seen; afterwards, only new ids (rule memory).
        if (haveFailures) {
          const seen = rt.seenMedia;
          fresh = rt.failedPrimed ? matches.filter((m) => !seen.has(pk(m.key))) : [];
          for (const m of matches) seen.add(pk(m.key));
          if (seen.size > SEEN_MEDIA_MAX) rt.seenMedia = new Set([...seen].slice(-SEEN_MEDIA_MAX));
          rt.failedPrimed = true;
          // Those matching what Cleanuparr removed in this same reading carry "by Cleanuparr" (up to N matched).
          const n = cu?.removed?.count ?? 0;
          fresh = fresh.map((m, i) => ({ ...m, key: `${m.key}@${now}`, vars: { ...m.vars, por: i < n ? 'Cleanuparr' : '' } }));
        } else fresh = [];
      } else if (trigger.domain === 'media' && (CLEANUPARR_EVENTS as readonly string[]).includes(trigger.event)) {
        fresh = matches;
      } else if (trigger.domain === 'media') {
        fresh = rt.primed ? matches.filter((m) => !rt.seenMedia.has(pk(m.key))) : [];
        for (const m of matches) rt.seenMedia.add(pk(m.key));
        if (rt.seenMedia.size > SEEN_MEDIA_MAX) rt.seenMedia = new Set([...rt.seenMedia].slice(-SEEN_MEDIA_MAX));
      } else if (trigger.domain === 'schedule' || usesTransition(trigger)) {
        fresh = matches;
      } else {
        fresh = rt.primed ? matches.filter((m) => !rt.active.has(pk(m.key))) : [];
        // Only this trigger's memory is renewed: the others keep theirs.
        for (const k of [...rt.active]) if (k.startsWith(`${ti}|`)) rt.active.delete(k);
        for (const m of matches) rt.active.add(pk(m.key));
      }

      if (!conditionsMet) continue;

      // Actions: once for each thing that has just been met, respecting the rule's cooldown
      const cooldownMs = trigger.domain === 'schedule' ? 0 : (rule.cooldownMinutes ?? 5) * 60_000;
      for (const m of fresh) {
        // The wait is per device ("from / to" changes carry the time in the key to be unique).
        const ck = m.key.split('@')[0];
        const last = rt.lastFired.get(ck);
        if (last !== undefined && now - last < cooldownMs) continue;
        rt.lastFired.set(ck, now);
        fired = true;
        if (trigger.event === 'interval') rt.lastInterval.set(ti, now);
        if (trigger.event === 'time' || trigger.event === 'sun') {
          timeFired = { ...(timeFired ?? getTimeFired(deps.db)), [`${rule.id}#${ti}`]: Math.floor(now / 60_000) };
          markTimeFired(deps.db, `${rule.id}#${ti}`, Math.floor(now / 60_000)); // before acting: if something fails it is not repeated
        }
        const vars = { ...globalVars(rule.name, now), ...m.vars };
        const baseId = isEventTrigger(trigger) ? `rule:event:${rule.id}:${m.key}` : `rule:${rule.id}:${m.key}`;
        const entries = buildAlertEntries(rule, { ...m, vars }, now, baseId);
        const runStarted = Date.now();
        const actionErrors: string[] = [];
        for (const action of rule.actions) {
          try {
            // Alerts with photo or buttons are prepared when the rule fires; they are read when the alert is drawn.
            const alertId = action.type === 'alert' ? entries.find((e) => e.action === action)?.alert.id : undefined;
            await runRuleAction(deps, action, { ruleId: rule.id, ruleName: rule.name, vars, casa, alertId, ...(m.media?.poster ? { media: { poster: m.media.poster } } : {}) });
          } catch (err) {
            const msg = (err as Error).message || 'error';
            actionErrors.push(`${action.type}: ${msg}`);
            console.error(`Error running rule action ${rule.name}:`, msg);
          }
        }
        recordRuleRun(deps.db, {
          ruleId: rule.id,
          ruleName: rule.name,
          triggerInfo: m.detail || `${trigger.domain}/${trigger.event}`,
          status: actionErrors.length > 0 ? 'error' : 'ok',
          durationMs: Date.now() - runStarted,
          detail: actionErrors.length > 0 ? actionErrors.join('; ') : `${rule.actions.length} action(s)`,
          at: now,
        });
        if (isEventTrigger(trigger)) {
          // For interval and time triggers only the last one is kept (otherwise one every 20 s would flood the alerts center).
          if (trigger.domain === 'schedule') for (const [id, e] of evs) if (e.ruleId === rule.id) evs.delete(id);
          for (const { alert: a } of entries) {
            evs.set(a.id, { alert: a, ruleId: rule.id, expiresAt: now + EVENT_TTL_MS });
          }
        }
      }

      // State alerts: visible while the trigger is met
      if (!isEventTrigger(trigger)) {
        for (const m of matches) for (const a of buildAlerts(rule, { ...m, vars: { ...globalVars(rule.name, now), ...m.vars } }, now, `rule:${rule.id}:${m.key}`)) stateAlerts.set(a.id, a);
      }
    }
    rt.primed = true;
    if (fired) recordRuleTrigger(deps.db, rule.id, now);
  }

  const alerts: AlertItem[] = [...stateAlerts.values()];
  for (const e of evs.values()) alerts.push(e.alert);
  return decorateAlerts(deps, alerts);
}

/** Alerts generated by a rule's "alert"-type actions (and a note if only Telegram is sent). */
function buildAlerts(rule: AutomationRule, m: Match, now: number, baseId: string): AlertItem[] {
  return buildAlertEntries(rule, m, now, baseId).map((e) => e.alert);
}

/** The same, but with the action each alert comes from (to give it its photo and buttons). */
function buildAlertEntries(rule: AutomationRule, m: Match, now: number, baseId: string): Array<{ alert: AlertItem; action: RuleAction }> {
  const out: Array<{ alert: AlertItem; action: RuleAction }> = [];
  const alertActions = rule.actions.filter((a) => a.alert || a.type === 'alert');
  const onlyTelegram = alertActions.length === 0 && rule.actions.some((a) => a.type === 'telegram');
  const list = onlyTelegram ? [rule.actions.find((a) => a.type === 'telegram')!] : alertActions;
  list.forEach((action, i) => {
    const payload =
      action.alert ??
      (action.type === 'telegram'
        ? { level: 'info' as const, title: t('rules.alert.telegramTitle', { rule: rule.name }), detail: action.telegram?.message || m.detail, icon: 'send' }
        : { level: 'aviso' as const, title: rule.name, detail: m.detail || rule.description, icon: 'bolt' });
    let title = interpolate(payload.title, m.vars);
    let detail = interpolate(payload.detail, m.vars);
    if (m.media && !payload.title.includes('{{') && !payload.title.includes(m.media.title)) {
      title = t('rules.alert.mediaTitle', { type: mediaTypeLabel(m.media.type), title: m.media.title, year: m.media.year ? ` (${m.media.year})` : '' });
      if (!payload.detail.includes(m.media.title)) detail = t('rules.alert.mediaDetail', { title: m.media.title });
    }
    // An alert that only reflects an already sent Telegram message carries the ":telegram" suffix (dispatch does not resend it).
    const id = `${baseId}${list.length > 1 ? `:${i}` : ''}${onlyTelegram ? ':telegram' : ''}`;
    out.push({ action, alert: {
      id,
      level: payload.level,
      source: sourceOf(rule),
      title,
      detail,
      timestamp: now,
      icon: payload.icon || (rule.category === 'media' ? 'movie' : 'bolt'),
      href: rule.category === 'media' ? '/multimedia' : '/ajustes/automatizaciones',
      actionLabel: rule.category === 'media' ? t('rules.alert.viewMedia') : t('rules.alert.viewRule'),
      entityId: m.key,
    } });
  });
  return out;
}
