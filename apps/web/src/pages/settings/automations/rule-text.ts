import type { AutomationRule, RuleAction, RuleCondition, RuleTrigger } from '@vigiarr/shared';
import i18n from '../../../i18n';
import { ANY, climateModeLabel, hvacLabel, stateName, type DeviceLike } from './catalog';

const tr = (key: string, params?: Record<string, unknown>): string => i18n.t(`automations:ruleText.${key}`, params);
/** "text" between the language's quotation marks. */
const quote = (text: string) => tr('quote', { text });

const SOURCE: Record<string, string> = { jellyfin: 'Jellyfin', plex: 'Plex', radarr: 'Radarr', sonarr: 'Sonarr' };
const FALLEN = '{{container}}';

export function formatInterval(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600} h`;
  if (seconds % 60 === 0) return `${seconds / 60} min`;
  return `${seconds} s`;
}

const STATE_IDS = ['on', 'off', 'open', 'closed', 'opening', 'closing', 'home', 'not_home', 'unavailable', 'heat', 'cool', 'auto', 'playing', 'paused', 'idle'];
export const stateLabel = (s: string) => (STATE_IDS.includes(s) ? tr(`state.${s}`) : s);

/** What is known about the devices so that the texts say "Cool" and not "cool" (the raw state). */
export type DeviceLookup = Map<string, DeviceLike>;
type Name = (id?: string) => string;

/** "a, b and c" (with the last two joined by "and"). */
function andList(items: string[]): string {
  return items.length > 1 ? tr('list.and', { list: items.slice(0, -1).join(', '), last: items.at(-1) }) : (items[0] ?? '');
}

/** "Monday to Friday", "weekends", "Mondays and Wednesdays"; empty if it is every day. */
export function weekdaysText(days?: number[]): string {
  const d = [...new Set(days ?? [])].filter((x) => x >= 1 && x <= 7).sort((a, b) => a - b);
  if (d.length === 0 || d.length === 7) return '';
  if (d.length === 2 && d[0] === 6 && d[1] === 7) return tr('weekdays.weekend');
  const contiguous = d.length > 2 && d.every((x, i) => i === 0 || x === d[i - 1] + 1);
  if (contiguous) return tr('weekdays.range', { from: tr(`weekdays.day.${d[0]}`), to: tr(`weekdays.day.${d.at(-1)}`) });
  return tr('weekdays.list', { list: andList(d.map((x) => tr(`weekdays.plural.${x}`))) });
}

/** A trigger as a fragment ("Kitchen changes state"). `bare` = reads without a leading "When" (time, interval). */
export function describeTrigger(t: RuleTrigger, name: Name, dev?: DeviceLike): { text: string; bare: boolean } {
  const say = (text: string, bare = false) => ({ text, bare });
  switch (t.event) {
    case 'state_changed': {
      const who = t.entityId ? name(t.entityId) : tr('trigger.unknownDevice');
      const forText = t.forMinutes ? ` ${tr('trigger.forAtLeast', { minutes: t.forMinutes })}` : '';
      if (t.from !== undefined || t.to !== undefined || t.forMinutes) {
        const any = (v?: string) => !v || v === ANY;
        const to = t.to ?? t.state;
        if (any(t.from) && any(to)) return say(tr('trigger.state.any', { who, for: forText }));
        if (any(t.from)) return say(tr('trigger.state.to', { who, to: quote(stateName(dev, to!)), for: forText }));
        if (any(to)) return say(tr('trigger.state.leaves', { who, from: quote(stateName(dev, t.from!)), for: forText }));
        return say(tr('trigger.state.fromTo', { who, from: quote(stateName(dev, t.from!)), to: quote(stateName(dev, to!)), for: forText }));
      }
      const st = t.state?.trim();
      const verb = !st ? tr('trigger.verb.onOrOpen') : st === 'off' ? tr('trigger.verb.off') : st === 'closed' ? tr('trigger.verb.closed') : st === 'on' ? tr('trigger.verb.on') : st === 'open' ? tr('trigger.verb.open') : tr('trigger.verb.other', { state: quote(st) });
      return say(tr('trigger.verb.sentence', { who: t.entityId ? name(t.entityId) : tr('trigger.unknownDevice'), verb }));
    }
    case 'away':
    case 'everyone_away':
      return say(t.entityId ? tr('trigger.awayDevice', { who: name(t.entityId) }) : tr('trigger.awayAny'));
    case 'camera_detection': {
      const kind = i18n.t(`automations:trigger.cameraDetection.kinds.${t.detectionKind ?? 'any'}`);
      return say(t.entityId ? tr('trigger.cameraDetection', { who: name(t.entityId), kind }) : tr('trigger.cameraDetectionAny', { kind }));
    }
    case 'uptime_down':
      return say(tr('trigger.uptimeDown', { name: t.monitorId || tr('trigger.anyMonitor') }));
    case 'uptime_up':
      return say(tr('trigger.uptimeUp', { name: t.monitorId || tr('trigger.anyMonitor') }));
    case 'everyone_left':
      return say(tr('trigger.lastLeft'));
    case 'someone_home':
      return say(t.entityId ? tr('trigger.homeWho', { who: name(t.entityId) }) : tr('trigger.homeAny'));
    case 'someone_left':
      return say(t.entityId ? tr('trigger.leftWho', { who: name(t.entityId) }) : tr('trigger.leftAny'));
    case 'disk_threshold':
      return say(tr('trigger.disk', { mount: t.mount ?? tr('trigger.aDisk'), threshold: t.threshold ?? 90 }));
    case 'container_down':
      return say(tr('trigger.containerDown', { name: t.containerName ?? tr('trigger.aContainer') }));
    case 'interval': {
      const s = t.intervalSeconds ?? (t.intervalMinutes ? t.intervalMinutes * 60 : 0);
      return say(s ? tr('trigger.every', { interval: formatInterval(s) }) : tr('trigger.everyMissing'), true);
    }
    case 'time': {
      if (!t.at) return say(tr('trigger.atMissing'), true);
      const days = weekdaysText(t.weekdays);
      return say(tr('trigger.at', { at: t.at, days: days ? ` ${days}` : '' }), true);
    }
    case 'sun': {
      const what = tr(t.sunEvent === 'sunrise' ? 'trigger.sunrise' : 'trigger.sunset');
      const off = t.offsetMinutes ?? 0;
      if (!off) return say(tr('trigger.sunAt', { what }), true);
      return say(tr(off < 0 ? 'trigger.sunBefore' : 'trigger.sunAfter', { min: Math.abs(off), what }), true);
    }
    case 'numeric_state': {
      const who = t.entityId ? name(t.entityId) : tr('trigger.unknownSensor');
      const forTxt = t.forMinutes ? ` ${tr('trigger.numeric.for', { minutes: t.forMinutes })}` : '';
      if (t.above !== undefined && t.below !== undefined) return say(tr('trigger.numeric.between', { who, above: t.above, below: t.below, for: forTxt }));
      if (t.above !== undefined) return say(tr('trigger.numeric.above', { who, above: t.above, for: forTxt }));
      if (t.below !== undefined) return say(tr('trigger.numeric.below', { who, below: t.below, for: forTxt }));
      return say(tr('trigger.numeric.none', { who }));
    }
    default:
      if (t.domain === 'media' && t.event === 'download_failed') {
        return say(tr(t.mediaSource === 'radarr' ? 'trigger.media.failedRadarr' : t.mediaSource === 'sonarr' ? 'trigger.media.failedSonarr' : 'trigger.media.failedAny'));
      }
      if (t.domain === 'media' && t.event === 'cleanuparr_removed') return say(tr('trigger.media.cuRemoved'));
      if (t.domain === 'media' && t.event === 'cleanuparr_cleaned') return say(tr('trigger.media.cuCleaned'));
      if (t.domain === 'media' && t.event === 'cleanuparr_strikes') return say(tr('trigger.media.cuStrikes'));
      if (t.domain === 'media' && t.event === 'cleanuparr_unhealthy') return say(tr('trigger.media.cuUnhealthy'));
      if (t.domain === 'media' && t.event === 'cleanuparr_job_failed') return say(tr('trigger.media.cuJob'));
      if (t.domain === 'media') {
        const what = tr(t.mediaType === 'movie' ? 'trigger.media.movie' : t.mediaType === 'tv' ? 'trigger.media.series' : 'trigger.media.movieOrSeries');
        const where = t.mediaSource && SOURCE[t.mediaSource] ? ` ${tr('trigger.media.where', { source: SOURCE[t.mediaSource] })}` : '';
        return say(tr('trigger.media.new', { what, where }));
      }
      return say(`${t.domain} · ${t.event}`);
  }
}

/** A condition as a fragment after "and if" ("someone is home"). `style: 'title'` is the card one (without the leading "is" of the time range). */
export function describeCondition(c: RuleCondition, name: Name, dev?: DeviceLike, style: 'sentence' | 'title' = 'sentence'): string {
  switch (c.type) {
    case 'presence':
      return tr(c.operator === 'is_false' ? 'condition.someoneHome' : 'condition.nobodyHome');
    case 'disk_percent':
      return tr(c.operator === '<' ? 'condition.diskBelow' : 'condition.diskAtLeast', { value: c.value ?? 90 });
    case 'device_state': {
      const who = c.target ? name(c.target) : tr('trigger.unknownDevice');
      return tr(c.operator === '!=' ? 'condition.deviceIsNot' : 'condition.deviceIs', { who, state: quote(stateName(dev, String(c.value ?? ANY))) });
    }
    case 'sun':
      return tr(c.value === 'day' ? 'condition.day' : 'condition.night');
    case 'numeric_state': {
      const who = c.target ? name(c.target) : tr('trigger.unknownSensor');
      if (c.above !== undefined && c.below !== undefined) return tr('condition.numeric.between', { who, above: c.above, below: c.below });
      if (c.above !== undefined) return tr('condition.numeric.above', { who, above: c.above });
      if (c.below !== undefined) return tr('condition.numeric.below', { who, below: c.below });
      return tr('condition.numeric.none', { who });
    }
    case 'time_range': {
      const days = weekdaysText(c.weekdays);
      return tr(style === 'title' ? 'condition.timeRangeTitle' : 'condition.timeRange', { after: c.after ?? '--:--', before: c.before ?? '--:--', days: days ? ` ${days}` : '' });
    }
    default:
      return '';
  }
}

/** "with photo from Camera and the buttons "A" and "B"" (empty if the action carries neither photo nor buttons). */
function extrasText(x: { camera?: string; poster?: boolean; buttons?: { label: string }[] } | undefined, name: Name): string {
  if (!x) return '';
  const parts: string[] = [];
  if (x.poster) parts.push(tr('extras.poster'));
  if (x.camera?.trim()) parts.push(tr('extras.photo', { camera: name(x.camera.trim()) || tr('extras.aCamera') }));
  const labels = (x.buttons ?? []).map((b) => quote(b.label.trim() || '…'));
  if (labels.length === 1) parts.push(tr('extras.button', { label: labels[0] }));
  else if (labels.length > 1) parts.push(tr('extras.buttons', { list: labels.slice(0, -1).join(', '), last: labels.at(-1) }));
  return parts.length ? ` ${tr('extras.with', { parts: parts.join(tr('rule.and')) })}` : '';
}

/** An action in a sentence. `style: 'title'` uses the infinitive ("Turn on Kitchen") for the card title. */
export function describeAction(a: RuleAction, name: Name, style: 'sentence' | 'title' = 'sentence'): string {
  const title = style === 'title';
  const at = (key: string, params?: Record<string, unknown>) => tr(`action.${style}.${key}`, params);
  switch (a.type) {
    case 'alert':
      return a.alert ? at('alert', { title: quote(a.alert.title), extras: title ? '' : extrasText(a.alert, name) }) : at('alertPlain');
    case 'telegram':
      return at('telegram', { silent: a.telegram?.silent ? ` ${tr('action.silent')}` : '', extras: title ? '' : extrasText(a.telegram, name) });
    case 'ntfy':
      return at('ntfy', { extras: title ? '' : extrasText(a.ntfy, name) });
    case 'casa_action': {
      if (!a.casa) return at('casaIncomplete');
      const c = a.casa;
      if (c.action === 'lights_off') return at('lightsOff');
      const who = c.entityId ? name(c.entityId) : '';
      const miss = who ? '' : ` ${tr('action.missingDevice')}`;
      const v = typeof c.value === 'number' ? c.value : undefined;
      const mode = typeof c.value === 'string' ? hvacLabel(c.value) : '';
      if (c.action === 'brightness') return at('brightness', { who, value: v !== undefined ? ` ${tr('action.brightnessTo', { value: v })}` : '', miss });
      if (c.action === 'position') return at('put', { who, rest: v !== undefined ? ` ${tr('action.positionTo', { value: v })}` : '', miss });
      if (c.action === 'temperature') return at('put', { who, rest: v !== undefined ? ` ${tr('action.toTemp', { value: v })}` : '', miss });
      if (c.action === 'preset' || c.action === 'fan' || c.action === 'swing') {
        const what = tr(`action.what.${c.action}`);
        const val = typeof c.value === 'string' && c.value ? climateModeLabel(c.value) : '';
        return at('setting', { what, who: who || tr('action.aDevice'), value: val ? ` ${tr('action.toValue', { value: quote(val) })}` : '', miss });
      }
      if (c.action === 'mode') return at('put', { who, rest: `${mode ? ` ${tr('action.toValue', { value: quote(mode) })}` : ''}${c.temperature !== undefined ? ` ${tr('action.atTemp', { value: c.temperature })}` : ''}`, miss });
      const verbKey = `action.${style}.verb.${c.action}`;
      const verb = /^\w+$/.test(c.action) && i18n.exists(`automations:ruleText.${verbKey}`) ? tr(verbKey) : c.action;
      return `${verb}${who ? ` ${who}` : ''}${miss}`;
    }
    case 'camera_motion': {
      const cm = a.cameraMotion;
      if (!cm) return at('casaIncomplete');
      const target =
        cm.scope === 'camera'
          ? (cm.cameraId ? name(cm.cameraId) : tr('action.cameraMotionScope.missingCamera'))
          : tr(`action.cameraMotionScope.${cm.scope}`);
      return at(cm.enabled ? 'cameraMotionOn' : 'cameraMotionOff', { target });
    }
    case 'docker_restart':
    case 'docker_start':
    case 'docker_stop': {
      const n = a.docker?.containerName?.trim();
      return at(a.type === 'docker_restart' ? 'dockerRestart' : a.type === 'docker_start' ? 'dockerStart' : 'dockerStop', { target: !n || n === FALLEN ? tr('action.fallenContainer') : n });
    }
    case 'media_pause_torrents':
      return at('pauseDownloads');
    case 'media_resume_torrents':
      return at('resumeDownloads');
    case 'delay':
      return at('delay', { seconds: a.seconds ?? 1 });
    case 'webhook':
      return at('webhook', { url: a.url?.trim() || '…' });
    case 'cleanup_run':
      return at('cleanupRun');
    default:
      return a.type;
  }
}

/** When the rule fires: "When A or at 23:00", "At 23:00", "Trigger missing". */
function when(rule: AutomationRule, name: Name, devices?: DeviceLookup): string {
  if (!rule.triggers.length) return tr('rule.missingTrigger');
  const parts = rule.triggers.map((t) => describeTrigger(t, name, t.entityId ? devices?.get(t.entityId) : undefined));
  const text = parts.map((p) => p.text).join(tr('rule.or'));
  // Only time and interval: "At 23:00", "Every 1 h". With any of the others, "When … or at 23:00".
  if (parts.every((p) => p.bare)) return text.charAt(0).toUpperCase() + text.slice(1);
  return tr('rule.when', { text });
}

/** The rule in a sentence: "When X or at 23:00, and if Z → does Y". `names` translates Home Assistant ids to their names. */
export function describeRule(rule: AutomationRule, names: Map<string, string> = new Map(), devices?: DeviceLookup): string {
  const name: Name = (id) => (id ? (names.get(id) ?? id) : '');
  const conds = (rule.conditions ?? []).map((c) => describeCondition(c, name, c.target ? devices?.get(c.target) : undefined)).filter(Boolean);
  const acts = rule.actions.map((a) => describeAction(a, name));
  return `${when(rule, name, devices)}${conds.length ? tr('rule.ifConditions', { list: conds.join(tr('rule.and')) }) : ''} → ${acts.length ? acts.join(', ') : tr('rule.noActions')}`;
}
