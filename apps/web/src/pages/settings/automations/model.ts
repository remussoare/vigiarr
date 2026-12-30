import type { AutomationRule, RuleAction, RuleCondition, RuleTrigger } from '@vigiarr/shared';
import i18n from '../../../i18n';
import { ANY, deviceIcon, kindLabel, WATCHABLE, CONTROLLABLE, zoneOf } from './catalog';
import { describeAction, describeCondition, describeTrigger } from './rule-text';
import type { EditorData } from './editor-data';
import type { Kind } from '../../casa/types';

const tr = (key: string, params?: Record<string, unknown>): string => i18n.t(`automations:model.${key}`, params);

/** What the engine can do (same as apps/server/src/rules/support.ts). */
export type TriggerKey = 'state' | 'numeric' | 'time' | 'sun' | 'interval' | 'left' | 'home' | 'gone' | 'away' | 'camera_detection' | 'disk' | 'uptime_down' | 'uptime_up' | 'down' | 'media' | 'download_failed' | 'cu_removed' | 'cu_cleaned' | 'cu_strikes' | 'cu_unhealthy' | 'cu_job';

export interface TriggerType {
  key: TriggerKey;
  icon: string;
  category: AutomationRule['category'];
  make: () => RuleTrigger;
  /** Group in the "Add trigger" menu (no group = standalone). */
  group?: 'media' | 'cleanuparr';
  /** Has a hint under the name in the menu (`triggerHint`). */
  hint?: boolean;
  /** Only offered if Cleanuparr is configured. */
  needsCleanuparr?: boolean;
}

/** Name of a trigger / condition / action type, plus the hint and group of the triggers menu. */
export const triggerLabel = (key: TriggerKey) => tr(`trigger.${key}.label`);
export const triggerHint = (key: TriggerKey) => tr(`trigger.${key}.hint`);
export const triggerGroupLabel = (group: NonNullable<TriggerType['group']>) => tr(`triggerGroup.${group}`);
export const conditionLabel = (key: ConditionKey) => tr(`condition.${key}`);
export const actionLabel = (key: ActionKey) => tr(`action.${key}`);

export const TRIGGER_TYPES: TriggerType[] = [
  { key: 'state', icon: 'toggle_on', category: 'casa', make: () => ({ domain: 'casa', event: 'state_changed', from: ANY, to: ANY }) },
  { key: 'numeric', icon: 'sensors', category: 'casa', make: () => ({ domain: 'casa', event: 'numeric_state' }) },
  { key: 'time', icon: 'schedule', category: 'hibrido', make: () => ({ domain: 'schedule', event: 'time', at: '23:00' }) },
  { key: 'sun', icon: 'wb_twilight', category: 'hibrido', make: () => ({ domain: 'schedule', event: 'sun', sunEvent: 'sunset', offsetMinutes: 0 }) },
  { key: 'interval', icon: 'update', category: 'hibrido', make: () => ({ domain: 'schedule', event: 'interval', intervalSeconds: 3600 }) },
  { key: 'left', icon: 'logout', category: 'casa', make: () => ({ domain: 'casa', event: 'everyone_left' }) },
  { key: 'home', icon: 'login', category: 'casa', make: () => ({ domain: 'casa', event: 'someone_home' }) },
  { key: 'gone', icon: 'directions_walk', category: 'casa', make: () => ({ domain: 'casa', event: 'someone_left' }) },
  { key: 'away', icon: 'shield', category: 'seguridad', make: () => ({ domain: 'casa', event: 'everyone_away' }) },
  { key: 'camera_detection', icon: 'videocam', category: 'seguridad', make: () => ({ domain: 'casa', event: 'camera_detection', detectionKind: 'any' }) },
  { key: 'disk', icon: 'hard_drive', category: 'servidor', make: () => ({ domain: 'servidor', event: 'disk_threshold', threshold: 90 }) },
  { key: 'uptime_down', icon: 'language', category: 'servidor', make: () => ({ domain: 'servidor', event: 'uptime_down' }) },
  { key: 'uptime_up', icon: 'language', category: 'servidor', make: () => ({ domain: 'servidor', event: 'uptime_up' }) },
  { key: 'down', icon: 'deployed_code', category: 'docker', make: () => ({ domain: 'docker', event: 'container_down' }) },
  { key: 'media', icon: 'movie', category: 'media', group: 'media', make: () => ({ domain: 'media', event: 'jellyfin_item_added', mediaSource: 'jellyfin', mediaType: 'all' }) },
  { key: 'download_failed', icon: 'error', category: 'media', group: 'media', hint: true, make: () => ({ domain: 'media', event: 'download_failed', mediaSource: 'any' }) },
  { key: 'cu_removed', icon: 'delete_sweep', category: 'media', group: 'cleanuparr', needsCleanuparr: true, hint: true, make: () => ({ domain: 'media', event: 'cleanuparr_removed' }) },
  { key: 'cu_cleaned', icon: 'cleaning_services', category: 'media', group: 'cleanuparr', needsCleanuparr: true, hint: true, make: () => ({ domain: 'media', event: 'cleanuparr_cleaned' }) },
  { key: 'cu_strikes', icon: 'gavel', category: 'media', group: 'cleanuparr', needsCleanuparr: true, hint: true, make: () => ({ domain: 'media', event: 'cleanuparr_strikes' }) },
  { key: 'cu_unhealthy', icon: 'monitor_heart', category: 'media', group: 'cleanuparr', needsCleanuparr: true, hint: true, make: () => ({ domain: 'media', event: 'cleanuparr_unhealthy' }) },
  { key: 'cu_job', icon: 'work_history', category: 'media', group: 'cleanuparr', needsCleanuparr: true, hint: true, make: () => ({ domain: 'media', event: 'cleanuparr_job_failed' }) },
];

/** The triggers that can be offered: Cleanuparr ones only if it is configured. */
export const offeredTriggers = (cleanuparr: boolean): TriggerType[] => TRIGGER_TYPES.filter((x) => !x.needsCleanuparr || cleanuparr);

const MEDIA_EVENT_KEY: Record<string, TriggerKey> = {
  download_failed: 'download_failed',
  cleanuparr_removed: 'cu_removed',
  cleanuparr_cleaned: 'cu_cleaned',
  cleanuparr_strikes: 'cu_strikes',
  cleanuparr_unhealthy: 'cu_unhealthy',
  cleanuparr_job_failed: 'cu_job',
};

export const triggerKey = (t: RuleTrigger): TriggerKey | '' =>
  t.domain === 'media' ? (MEDIA_EVENT_KEY[t.event] ?? 'media') : (TRIGGER_TYPES.find((x) => x.make().domain === t.domain && x.make().event === t.event)?.key ?? '');

/** Data each trigger provides for use in messages ({{…}}). {{hora}}, {{fecha}}, {{dia}} and {{regla}} are always available. */
export const TRIGGER_VARS: Record<TriggerKey, { v: string; k: string }[]> = {
  state: [{ v: '{{device}}', k: 'state.device' }, { v: '{{estado}}', k: 'state.state' }, { v: '{{estado_anterior}}', k: 'state.previousState' }, { v: '{{habitación}}', k: 'state.room' }, { v: '{{zone}}', k: 'state.zone' }, { v: '{{entity_id}}', k: 'state.entityId' }],
  numeric: [{ v: '{{device}}', k: 'numeric.device' }, { v: '{{valor}}', k: 'numeric.value' }, { v: '{{unidad}}', k: 'numeric.unit' }, { v: '{{entity_id}}', k: 'numeric.entityId' }],
  time: [],
  sun: [],
  interval: [],
  left: [],
  home: [{ v: '{{device}}', k: 'home.device' }],
  gone: [{ v: '{{device}}', k: 'gone.device' }],
  away: [{ v: '{{device}}', k: 'away.device' }],
  camera_detection: [{ v: '{{camera}}', k: 'camera_detection.camera' }, { v: '{{kind}}', k: 'camera_detection.kind' }],
  disk: [{ v: '{{mount}}', k: 'disk.mount' }, { v: '{{percent}}', k: 'disk.percent' }, { v: '{{threshold}}', k: 'disk.threshold' }],
  uptime_down: [{ v: '{{monitor}}', k: 'uptime_down.monitor' }, { v: '{{url}}', k: 'uptime_down.url' }, { v: '{{error}}', k: 'uptime_down.error' }],
  uptime_up: [{ v: '{{monitor}}', k: 'uptime_up.monitor' }, { v: '{{url}}', k: 'uptime_up.url' }],
  down: [{ v: '{{container}}', k: 'down.container' }, { v: '{{state}}', k: 'down.state' }],
  media: [{ v: '{{title}}', k: 'media.title' }, { v: '{{year}}', k: 'media.year' }, { v: '{{type}}', k: 'media.type' }, { v: '{{source}}', k: 'media.source' }, { v: '{{sinopsis}}', k: 'media.synopsis' }, { v: '{{nota}}', k: 'media.rating' }, { v: '{{enlace}}', k: 'media.link' }],
  download_failed: [{ v: '{{title}}', k: 'download_failed.title' }, { v: '{{motivo}}', k: 'download_failed.reason' }, { v: '{{origen}}', k: 'download_failed.origin' }, { v: '{{por}}', k: 'download_failed.by' }],
  cu_removed: [{ v: '{{cantidad}}', k: 'cu_removed.count' }, { v: '{{motivo}}', k: 'cu_removed.reason' }],
  cu_cleaned: [{ v: '{{cantidad}}', k: 'cu_cleaned.count' }, { v: '{{motivo}}', k: 'cu_cleaned.reason' }],
  cu_strikes: [{ v: '{{cantidad}}', k: 'cu_strikes.count' }, { v: '{{tipo}}', k: 'cu_strikes.kind' }],
  cu_unhealthy: [{ v: '{{device}}', k: 'cu_unhealthy.device' }, { v: '{{tipo}}', k: 'cu_unhealthy.kind' }, { v: '{{error}}', k: 'cu_unhealthy.error' }],
  cu_job: [{ v: '{{trabajo}}', k: 'cu_job.job' }, { v: '{{cantidad}}', k: 'cu_job.count' }],
};
/** The ones carried by all rules, whatever the trigger. */
export const GLOBAL_VARS: { v: string; k: string }[] = [
  { v: '{{hora}}', k: 'global.time' },
  { v: '{{fecha}}', k: 'global.date' },
  { v: '{{dia}}', k: 'global.weekday' },
  { v: '{{regla}}', k: 'global.ruleName' },
];

/** Variables messages can use: those of all the rule's triggers, without repeats, plus the global ones. */
export function ruleVars(triggers: RuleTrigger[]): { v: string; label: string }[] {
  const out = new Map<string, string>();
  for (const t of triggers) {
    const k = triggerKey(t);
    for (const x of k ? TRIGGER_VARS[k] : []) if (!out.has(x.v)) out.set(x.v, varLabel(x));
  }
  for (const g of GLOBAL_VARS) out.set(g.v, varLabel(g));
  return [...out].map(([v, label]) => ({ v, label }));
}

/** Description (translated) of a message variable; the inserted `{{…}}` text is not translated. */
export const varLabel = (x: { k: string }) => tr(`vars.${x.k}`);

export type ConditionKey = 'presence' | 'device_state' | 'numeric_state' | 'time_range' | 'sun' | 'disk_percent';
export const CONDITION_TYPES: { key: ConditionKey; icon: string; make: () => RuleCondition }[] = [
  { key: 'presence', icon: 'group', make: () => ({ type: 'presence', target: 'everyone_away', operator: 'is_false' }) },
  { key: 'device_state', icon: 'toggle_on', make: () => ({ type: 'device_state', target: '', operator: '==', value: 'on' }) },
  { key: 'numeric_state', icon: 'sensors', make: () => ({ type: 'numeric_state', operator: '==', target: '' }) },
  { key: 'sun', icon: 'wb_twilight', make: () => ({ type: 'sun', operator: '==', value: 'night' }) },
  { key: 'time_range', icon: 'schedule', make: () => ({ type: 'time_range', operator: '==', after: '22:00', before: '06:00' }) },
  { key: 'disk_percent', icon: 'hard_drive', make: () => ({ type: 'disk_percent', operator: '>=', value: 90 }) },
];

export type ActionKey = 'alert' | 'telegram' | 'ntfy' | 'device' | 'lights_off' | 'camera_motion' | 'docker_restart' | 'docker_start' | 'docker_stop' | 'media_pause_torrents' | 'media_resume_torrents' | 'delay' | 'webhook' | 'cleanup_run';
export const ACTION_TYPES: { key: ActionKey; icon: string }[] = [
  { key: 'alert', icon: 'notifications' },
  { key: 'telegram', icon: 'send' },
  { key: 'ntfy', icon: 'notifications_active' },
  { key: 'device', icon: 'toggle_on' },
  { key: 'lights_off', icon: 'lightbulb' },
  { key: 'camera_motion', icon: 'videocam' },
  { key: 'docker_restart', icon: 'deployed_code' },
  { key: 'docker_start', icon: 'deployed_code' },
  { key: 'docker_stop', icon: 'deployed_code' },
  { key: 'media_pause_torrents', icon: 'pause_circle' },
  { key: 'media_resume_torrents', icon: 'play_circle' },
  { key: 'delay', icon: 'hourglass_empty' },
  { key: 'webhook', icon: 'webhook' },
  { key: 'cleanup_run', icon: 'cleaning_services' },
];
/** What is offered when adding an action: "Clean up with Cleanuparr" no longer (Cleanuparr offers no such command); rules that had it keep showing it. */
export const OFFERED_ACTIONS = ACTION_TYPES.filter((x) => x.key !== 'cleanup_run');

export const actionKey = (a: RuleAction): ActionKey =>
  a.type === 'casa_action' ? (a.casa?.action === 'lights_off' ? 'lights_off' : 'device') : (a.type as ActionKey);

/** New action. `fallenOk`: the rule has a fallen-container trigger (the one that went down can be restarted). */
export function newAction(key: ActionKey, fallenOk = false): RuleAction {
  switch (key) {
    case 'alert':
      return { type: 'alert', alert: { level: 'aviso', title: '', detail: '' } };
    case 'telegram':
      return { type: 'telegram', telegram: { message: '' } };
    case 'ntfy':
      return { type: 'ntfy', ntfy: { message: '' } };
    case 'device':
      return { type: 'casa_action', casa: { entityId: '', action: 'turn_on' } };
    case 'lights_off':
      return { type: 'casa_action', casa: { entityId: '', action: 'lights_off' } };
    case 'camera_motion':
      return { type: 'camera_motion', cameraMotion: { scope: 'indoor', enabled: true } };
    case 'docker_restart':
    case 'docker_start':
    case 'docker_stop':
      return { type: key, docker: { containerName: fallenOk ? '{{container}}' : '', action: key === 'docker_restart' ? 'restart' : key === 'docker_start' ? 'start' : 'stop' } };
    case 'delay':
      return { type: 'delay', seconds: 30 };
    case 'webhook':
      return { type: 'webhook', url: '', method: 'POST' };
    default:
      return { type: key };
  }
}

/** Category of the rule according to its triggers (the one shown in the Settings list). */
export function categoryOf(triggers: RuleTrigger[]): AutomationRule['category'] {
  const cats = new Set(triggers.map((t) => TRIGGER_TYPES.find((x) => x.key === triggerKey(t))?.category).filter(Boolean));
  const real = [...cats].filter((c) => c !== 'hibrido');
  if (real.length === 1) return real[0]!;
  return cats.size === 1 ? [...cats][0]! : 'hibrido';
}

export const WATCH_KINDS: Kind[] = WATCHABLE;
export const CONTROL_KINDS: Kind[] = CONTROLLABLE;
/** Cameras for the notification photo. */
export const CAMERA_KINDS: Kind[] = ['camera'];

export interface CardInfo { icon: string; title: string; subtitle: string; tone?: 'lit' | 'acc' }

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

export function triggerInfo(t: RuleTrigger, data: EditorData): CardInfo {
  const dev = data.device(t.entityId);
  const type = TRIGGER_TYPES.find((x) => x.key === triggerKey(t));
  const { text } = describeTrigger(t, data.nameOf, dev);
  let subtitle = '';
  switch (type?.key) {
    case 'state':
      subtitle = dev ? [tr('subtitle.device'), zoneOf(data.casa, dev), kindLabel(dev)].filter(Boolean).join(' · ') : tr('subtitle.device');
      break;
    case 'time': subtitle = tr('subtitle.time'); break;
    case 'sun': subtitle = tr('subtitle.sun'); break;
    case 'numeric': subtitle = tr('subtitle.sensor'); break;
    case 'interval': subtitle = tr('subtitle.interval'); break;
    case 'left':
    case 'home':
    case 'gone': subtitle = tr('subtitle.presence'); break;
    case 'away':
    case 'camera_detection': subtitle = tr('subtitle.security'); break;
    case 'disk':
    case 'uptime_down':
    case 'uptime_up': subtitle = tr('subtitle.server'); break;
    case 'down': subtitle = 'Docker'; break;
    case 'media':
    case 'download_failed': subtitle = tr('subtitle.media'); break;
    case 'cu_removed':
    case 'cu_cleaned':
    case 'cu_strikes':
    case 'cu_unhealthy':
    case 'cu_job': subtitle = 'Cleanuparr'; break;
  }
  const icon = type?.key === 'state' && dev ? deviceIcon(dev) : (type?.icon ?? 'bolt');
  return { icon, title: cap(text), subtitle, tone: dev?.kind === 'light' && dev.state === 'on' ? 'lit' : undefined };
}

export function conditionInfo(c: RuleCondition, data: EditorData): CardInfo {
  const dev = data.device(c.target);
  const text = describeCondition(c, data.nameOf, dev);
  switch (c.type) {
    case 'presence': return { icon: 'group', title: cap(text), subtitle: tr('subtitle.presence') };
    case 'device_state': return { icon: dev ? deviceIcon(dev) : 'toggle_on', title: cap(text), subtitle: dev ? [tr('subtitle.device'), zoneOf(data.casa, dev), kindLabel(dev)].filter(Boolean).join(' · ') : tr('subtitle.device'), tone: dev?.kind === 'light' && dev.state === 'on' ? 'lit' : undefined };
    case 'time_range': return { icon: 'schedule', title: cap(describeCondition(c, data.nameOf, dev, 'title')), subtitle: tr('subtitle.timeRange') };
    case 'sun': return { icon: 'wb_twilight', title: cap(text), subtitle: tr('subtitle.sun') };
    case 'numeric_state': return { icon: 'sensors', title: cap(text), subtitle: tr('subtitle.sensor') };
    case 'disk_percent': return { icon: 'hard_drive', title: cap(text), subtitle: tr('subtitle.server') };
    default: return { icon: 'filter_alt', title: c.type, subtitle: '' };
  }
}

/** "the poster", "camera photo", "2 buttons": what the action adds to the message. */
const extrasInfo = (x?: { camera?: string; poster?: boolean; buttons?: unknown[] }): string[] => [x?.poster ? tr('extras.poster') : '', x?.camera?.trim() ? tr('extras.cameraPhoto') : '', x?.buttons?.length ? tr('extras.buttons', { count: x.buttons.length }) : ''].filter(Boolean);

export function actionInfo(a: RuleAction, data: EditorData): CardInfo {
  const title = describeAction(a, data.nameOf, 'title');
  switch (actionKey(a)) {
    case 'alert': return { icon: 'notifications', title: a.alert?.title?.trim() ? describeAction(a, data.nameOf, 'title') : actionLabel('alert'), subtitle: [a.alert?.detail?.trim() || tr('noDetail'), ...extrasInfo(a.alert)].join(' · ') };
    case 'telegram': {
      const msg = a.telegram?.message?.trim();
      return { icon: 'send', title, subtitle: [`${msg ? tr('quote', { text: msg }) : tr('noMessage')} · ${a.telegram?.target === 'casa' ? tr('target.chatHome') : tr('target.chatAlerts')}`, ...extrasInfo(a.telegram)].join(' · '), tone: 'acc' };
    }
    case 'ntfy': {
      const msg = a.ntfy?.message?.trim();
      return { icon: 'notifications_active', title, subtitle: [`${msg ? tr('quote', { text: msg }) : tr('noMessage')} · ${a.ntfy?.target === 'casa' ? tr('target.topicHome') : tr('target.topicAlerts')}`, ...extrasInfo(a.ntfy)].join(' · '), tone: 'acc' };
    }
    case 'device': {
      const dev = data.device(a.casa?.entityId);
      return { icon: dev ? deviceIcon(dev) : 'toggle_on', title, subtitle: tr('subtitle.deviceAction'), tone: dev?.kind === 'light' && dev.state === 'on' ? 'lit' : undefined };
    }
    case 'lights_off': return { icon: 'lightbulb', title, subtitle: tr('subtitle.deviceAction') };
    case 'camera_motion': return { icon: a.cameraMotion?.enabled === false ? 'videocam_off' : 'videocam', title, subtitle: tr('subtitle.security') };
    case 'docker_restart':
    case 'docker_start':
    case 'docker_stop': return { icon: 'deployed_code', title, subtitle: 'Docker' };
    case 'media_pause_torrents': return { icon: 'pause_circle', title, subtitle: tr('subtitle.downloads') };
    case 'media_resume_torrents': return { icon: 'play_circle', title, subtitle: tr('subtitle.downloads') };
    case 'delay': return { icon: 'hourglass_empty', title, subtitle: tr('subtitle.interval') };
    case 'webhook': return { icon: 'webhook', title, subtitle: a.method ?? 'POST' };
    case 'cleanup_run': return { icon: 'cleaning_services', title, subtitle: tr('subtitle.cleanupDead') };
  }
}
