import type { YamlRuleError, AutomationRule, ButtonDo, CasaAction, NotificationButton, RuleAction, RuleTrigger, RuleTriggerDomain } from '@vigiarr/shared';
import { resolveAction, type ActionInput } from '../casa/actions.js';
import type { CasaState, Device } from '../casa/catalog.js';
import { t } from '../i18n/index.js';

/**
 * What the automation engine can actually do. Saving validation, what is offered to the AI
 * and what the evaluator runs all come from here: if something is not here, it is not accepted.
 */
/** Triggers that need Cleanuparr connected (their data comes from its API). */
export const CLEANUPARR_EVENTS = ['cleanuparr_removed', 'cleanuparr_cleaned', 'cleanuparr_strikes', 'cleanuparr_unhealthy', 'cleanuparr_job_failed'] as const;

/** How long an event alert (release, failed download, what Cleanuparr removes…) lasts in the alerts center. */
export const EVENT_TTL_MS = 24 * 60 * 60 * 1000;

/** What is connected and determines which rules are valid (Cleanuparr). Without data, it is not checked. */
export interface RuleCapabilities {
  cleanuparr?: boolean;
}

export const RULE_EVENTS: Record<RuleTriggerDomain, string[]> = {
  casa: ['state_changed', 'numeric_state', 'everyone_away', 'everyone_left', 'someone_home', 'someone_left', 'camera_detection'],
  servidor: ['disk_threshold', 'uptime_down', 'uptime_up'],
  docker: ['container_down'],
  media: ['jellyfin_item_added', 'media_imported', 'radarr_imported', 'sonarr_imported', 'download_failed', ...CLEANUPARR_EVENTS],
  schedule: ['interval', 'time', 'sun'],
};

/** state_changed with "from / to" (like Home Assistant) or with "for at least": fires on the change, not while a state lasts. */
export function usesTransition(t: Pick<RuleTrigger, 'event' | 'from' | 'to' | 'forMinutes'>): boolean {
  return t.event === 'state_changed' && (t.from !== undefined || t.to !== undefined || (t.forMinutes ?? 0) > 0);
}

/** Triggers that are an instant (not a lasting state): their alert is an event sent once. */
export function isEventTrigger(trigger: RuleTrigger): boolean {
  const { domain, event } = trigger;
  return (
    domain === 'media' ||
    domain === 'schedule' ||
    event === 'everyone_left' ||
    event === 'someone_home' ||
    event === 'someone_left' ||
    event === 'camera_detection' ||
    event === 'uptime_up' ||
    usesTransition(trigger)
  );
}

export const RULE_CONDITIONS = ['presence', 'disk_percent', 'device_state', 'time_range', 'sun', 'numeric_state'] as const;

/** Device actions that carry a value (brightness, position, mode, temperature, preset, fan, oscillation). */
export const CASA_VALUE_ACTIONS = ['brightness', 'position', 'mode', 'temperature', 'preset', 'fan', 'swing'] as const;

/** Minimum interval of a scheduled rule (alerts are evaluated every 5 s). */
export const MIN_INTERVAL_SECONDS = 10;

export function intervalSecondsOf(trigger: Pick<RuleTrigger, 'intervalSeconds' | 'intervalMinutes'>): number | undefined {
  return trigger.intervalSeconds ?? (trigger.intervalMinutes ? trigger.intervalMinutes * 60 : undefined);
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const isTime = (v: unknown): v is string => typeof v === 'string' && TIME_RE.test(v);
export const validWeekdays = (w: unknown): boolean => w === undefined || (Array.isArray(w) && w.every((d) => Number.isInteger(d) && d >= 1 && d <= 7));
/** "HH:MM" → minutes since midnight. */
export const minutesOf = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** A Home rule's action translated to the `resolveAction` input (the panel's closed list). */
export function casaInput(dev: Pick<Device, 'kind'>, casa: CasaAction): ActionInput {
  const a = casa.action;
  const action =
    a === 'turn_on' ? (dev.kind === 'scene' ? 'activate' : 'on')
    : a === 'turn_off' ? 'off'
    : a;
  return { action, value: casa.value, confirm: true };
}

/** Special name for "the container that went down" in Docker actions. */
export const FALLEN_CONTAINER = '{{container}}';

/** Valid as a URL? Empty is valid; with {{variables}} (if `vars`) it cannot be checked until they are filled in. */
const urlOk = (u: string | undefined, vars: boolean): boolean => !u?.trim() || (vars && u.includes('{{')) || /^https?:\/\/\S+$/i.test(u.trim());

/** Text (panel language) for a YAML error returned by `yamlToRule`. */
export function yamlErrorText(e: YamlRuleError): string {
  if (e.code === 'not_object') return t('rules.yaml.notObject');
  if (e.code === 'invalid_field') return t('rules.yaml.invalidField', { path: e.params.path || t('rules.yaml.rule'), message: e.params.message });
  return t('rules.yaml.syntax', { message: e.params.message || t('rules.yaml.syntaxHint') });
}

/** Problems of a trigger, in the panel language. */
function triggerProblems(trigger: RuleTrigger, caps?: RuleCapabilities): string[] {
  const out: string[] = [];
  const events = RULE_EVENTS[trigger.domain] ?? [];
  if (!events.includes(trigger.event)) {
    out.push(t('rules.problems.trigger.unknownEvent', { event: trigger.event, domain: trigger.domain, options: events.join(', ') }));
    return out;
  }
  if (trigger.domain === 'media' && (CLEANUPARR_EVENTS as readonly string[]).includes(trigger.event) && caps?.cleanuparr === false) {
    out.push(t('rules.problems.trigger.needsCleanuparr', { event: trigger.event }));
  }
  if (trigger.event === 'state_changed' && !trigger.entityId?.trim()) out.push(t('rules.problems.trigger.missingDevice'));
  if (trigger.forMinutes !== undefined && trigger.event !== 'state_changed' && trigger.event !== 'numeric_state') out.push(t('rules.problems.trigger.forMinutesMisuse'));
  if (trigger.event === 'numeric_state') {
    if (!trigger.entityId?.trim()) out.push(t('rules.problems.trigger.missingSensor'));
    if (trigger.above === undefined && trigger.below === undefined) out.push(t('rules.problems.trigger.missingThreshold'));
    if (trigger.above !== undefined && trigger.below !== undefined && trigger.above >= trigger.below) out.push(t('rules.problems.trigger.aboveBelowOrder'));
  }
  if (trigger.event === 'sun' && !trigger.sunEvent) out.push(t('rules.problems.trigger.missingSunEvent'));
  if (trigger.event === 'interval') {
    const s = intervalSecondsOf(trigger);
    if (!s) out.push(t('rules.problems.trigger.missingInterval'));
    else if (s < MIN_INTERVAL_SECONDS) out.push(t('rules.problems.trigger.intervalTooShort', { seconds: MIN_INTERVAL_SECONDS }));
  }
  if (trigger.event === 'time') {
    if (!isTime(trigger.at)) out.push(t('rules.problems.trigger.missingTime'));
    if (!validWeekdays(trigger.weekdays)) out.push(t('rules.problems.trigger.badWeekdays'));
  }
  return out;
}

/** Problems of a device action: its value and, if the device is known, what that device supports. */
function casaActionProblems(a: { casa?: CasaAction }, casa?: CasaState | null): string[] {
  if (!a.casa) return [t('rules.problems.casa.noAction')];
  const { action, value } = a.casa;
  if (action === 'lights_off') return [];
  if (!a.casa.entityId?.trim()) return [t('rules.problems.casa.noDevice')];
  const num = typeof value === 'number' && Number.isFinite(value);
  if (action === 'brightness' && (!num || (value as number) < 0 || (value as number) > 100)) return [t('rules.problems.casa.brightnessRange')];
  if (action === 'position' && (!num || (value as number) < 0 || (value as number) > 100)) return [t('rules.problems.casa.positionRange')];
  if (action === 'mode' && (typeof value !== 'string' || !value.trim())) return [t('rules.problems.casa.missingMode')];
  if (action === 'preset' && (typeof value !== 'string' || !value.trim())) return [t('rules.problems.casa.missingPreset')];
  if (action === 'fan' && (typeof value !== 'string' || !value.trim())) return [t('rules.problems.casa.missingFan')];
  if (action === 'swing' && (typeof value !== 'string' || !value.trim())) return [t('rules.problems.casa.missingSwing')];
  if (action === 'temperature' && !num) return [t('rules.problems.casa.missingTemperature')];
  const dev = casa?.devices[a.casa.entityId];
  if (action === 'mode' && a.casa.temperature !== undefined) {
    if (!Number.isFinite(a.casa.temperature)) return [t('rules.problems.casa.temperatureNaN')];
    if (dev) {
      const tr = resolveAction(dev, { action: 'temperature', value: a.casa.temperature, confirm: true });
      if (!tr.ok) return [t('rules.problems.casa.temperatureUnsupported', { name: dev.name, temperature: a.casa.temperature })];
    }
  }
  if (dev) {
    const r = resolveAction(dev, casaInput(dev, a.casa));
    if (!r.ok) return [t('rules.problems.casa.unsupported', { name: dev.name, withValue: value !== undefined ? t('rules.problems.casa.withValue', { value: String(value) }) : '', reason: r.error === 'bad_request' ? t('rules.problems.casa.valueOutOfRange') : t('rules.problems.casa.wrongKind') })];
  }
  return [];
}

/** Camera and buttons of Telegram, ntfy and Alert: each button's text, the camera and what each one does. */
function notifyExtrasProblems(x: { camera?: string; poster?: boolean; buttons?: NotificationButton[]; buttonTtlMinutes?: number }, where: string, casa?: CasaState | null): string[] {
  const out: string[] = [];
  if (x.camera?.trim() && !/^(camera\.\S+|onvif:\S+)$/.test(x.camera.trim())) out.push(t('rules.problems.notify.badCamera', { where }));
  if (x.poster && x.camera?.trim()) out.push(t('rules.problems.notify.cameraAndPoster', { where }));
  if ((x.buttons?.length ?? 0) > 3) out.push(t('rules.problems.notify.tooManyButtons', { where }));
  if (x.buttonTtlMinutes !== undefined && !(Number.isInteger(x.buttonTtlMinutes) && x.buttonTtlMinutes >= 1 && x.buttonTtlMinutes <= 1440)) out.push(t('rules.problems.notify.buttonTtl'));
  const hacer = (d: ButtonDo): string[] => {
    if (d.kind === 'dismiss' || d.kind === 'media_torrents') return [];
    if (d.kind === 'link') return urlOk(d.url, true) ? [] : [t('rules.problems.notify.badLink', { where })];
    if (d.kind === 'docker') return d.container?.trim() ? [] : [t('rules.problems.action.dockerNoContainer')];
    if (d.kind === 'camera_motion') return d.scope === 'camera' && !d.cameraId?.trim() ? [t('rules.problems.action.cameraMotionNoCamera')] : [];
    return casaActionProblems({ casa: d }, casa).map((p) => t('rules.problems.notify.buttonPrefix', { where, problem: p }));
  };
  for (const b of x.buttons ?? []) {
    if (!b.label?.trim()) out.push(t('rules.problems.notify.buttonNeedsLabel', { where }));
    out.push(...hacer(b.do));
    if (b.then && b.do.kind === 'link') out.push(t('rules.problems.notify.linkNoThen', { where }));
    else if (b.then) {
      if (!b.then.label?.trim()) out.push(t('rules.problems.notify.thenNeedsLabel', { label: b.label, where }));
      if (b.then.do.kind === 'link') out.push(t('rules.problems.notify.thenNoLink', { where }));
      else out.push(...hacer(b.then.do));
    }
  }
  return out;
}

/**
 * Problems that prevent running the rule, in the panel language. Empty = the rule is runnable.
 * With the Home catalog it also checks each device's ranges and modes.
 */
export function ruleProblems(rule: AutomationRule, casa?: CasaState | null, caps?: RuleCapabilities): string[] {
  const out: string[] = [];
  const triggers = rule.triggers ?? [];
  if (!triggers.length) out.push(t('rules.problems.rule.noTrigger'));
  triggers.forEach((trg, i) => {
    for (const p of triggerProblems(trg, caps)) out.push(triggers.length > 1 ? t('rules.problems.rule.triggerN', { n: i + 1, problem: p }) : p);
  });
  for (const c of rule.conditions ?? []) {
    if (!(RULE_CONDITIONS as readonly string[]).includes(c.type)) out.push(t('rules.problems.cond.unavailable', { type: c.type, options: RULE_CONDITIONS.join(', ') }));
    else if (c.type === 'presence' && (c.target !== 'everyone_away' || !['is_true', 'is_false'].includes(c.operator))) out.push(t('rules.problems.cond.presence'));
    else if (c.type === 'disk_percent' && !['>=', '<'].includes(c.operator)) out.push(t('rules.problems.cond.diskOperator'));
    else if (c.type === 'device_state') {
      if (!c.target?.trim()) out.push(t('rules.problems.cond.missingDevice'));
      if (c.value === undefined || c.value === '') out.push(t('rules.problems.cond.missingState'));
      if (!['==', '!='].includes(c.operator)) out.push(t('rules.problems.cond.stateOperator'));
    } else if (c.type === 'sun') {
      if (c.value !== 'day' && c.value !== 'night') out.push(t('rules.problems.cond.sunValue'));
    } else if (c.type === 'numeric_state') {
      if (!c.target?.trim()) out.push(t('rules.problems.cond.missingSensor'));
      if (c.above === undefined && c.below === undefined) out.push(t('rules.problems.cond.missingThreshold'));
    } else if (c.type === 'time_range') {
      if (!isTime(c.after) || !isTime(c.before)) out.push(t('rules.problems.cond.timeRange'));
      if (!validWeekdays(c.weekdays)) out.push(t('rules.problems.cond.weekdays'));
    }
  }
  if (!rule.actions?.length) out.push(t('rules.problems.rule.noAction'));
  for (const a of rule.actions ?? []) {
    if (a.type === 'alert' && !a.alert) out.push(t('rules.problems.action.alertEmpty'));
    const poster = (a.type === 'alert' && a.alert?.poster) || (a.type === 'telegram' && a.telegram?.poster) || (a.type === 'ntfy' && a.ntfy?.poster);
    if (poster && !triggers.some((trg) => trg.domain === 'media')) out.push(t('rules.problems.action.posterNeedsMedia'));
    if (a.type === 'alert' && a.alert) out.push(...notifyExtrasProblems(a.alert, t('rules.problems.where.alert'), casa));
    if (a.type === 'telegram' && a.telegram) out.push(...notifyExtrasProblems(a.telegram, 'Telegram', casa));
    if (a.type === 'ntfy' && a.ntfy) out.push(...notifyExtrasProblems(a.ntfy, 'ntfy', casa));
    if (a.type === 'telegram' && !a.telegram?.message?.trim()) out.push(t('rules.problems.action.telegramNoMessage'));
    if (a.type === 'ntfy' && !a.ntfy?.message?.trim()) out.push(t('rules.problems.action.ntfyNoMessage'));
    if (a.type === 'ntfy' && a.ntfy) {
      if ((a.ntfy.tags?.length ?? 0) > 5) out.push(t('rules.problems.action.ntfyTags'));
      if (!urlOk(a.ntfy.click, true)) out.push(t('rules.problems.action.ntfyClick'));
      if (!urlOk(a.ntfy.icon, false)) out.push(t('rules.problems.action.ntfyIcon'));
    }
    if (a.type === 'casa_action') out.push(...casaActionProblems(a, casa));
    if (a.type === 'camera_motion') {
      if (!a.cameraMotion) out.push(t('rules.problems.action.cameraMotionNoCamera'));
      else if (a.cameraMotion.scope === 'camera' && !a.cameraMotion.cameraId?.trim()) {
        out.push(t('rules.problems.action.cameraMotionNoCamera'));
      }
    }
    if (a.type === 'docker_restart' || a.type === 'docker_start' || a.type === 'docker_stop') {
      const name = a.docker?.containerName?.trim() ?? '';
      const fallen = !name || name === FALLEN_CONTAINER;
      if (fallen && !triggers.some((trg) => trg.event === 'container_down')) out.push(t('rules.problems.action.dockerNoContainer'));
    }
    if (a.type === 'delay') {
      const s = a.seconds;
      if (typeof s !== 'number' || !Number.isFinite(s) || s < 1 || s > 3600) {
        out.push(t('rules.problems.action.delayRange'));
      }
    }
    if (a.type === 'webhook') {
      if (!a.url?.trim() || !urlOk(a.url, true)) {
        out.push(t('rules.problems.action.webhookUrl'));
      }
    }
    if (a.type === 'wol_wake') {
      if (!a.deviceId?.trim()) {
        out.push(t('rules.problems.action.wolNoDevice'));
      }
    }
  }
  return out;
}
