import type { Device } from '../casa/catalog.js';

import { t, type MessageKey } from '../i18n/index.js';

/** Home Assistant states that have a label in the catalog (`rules.state.<state>`). */
const KNOWN_STATES = new Set(['on', 'off', 'open', 'closed', 'opening', 'closing', 'playing', 'paused', 'idle', 'standby', 'home', 'not_home', 'unavailable', 'unknown', 'heat', 'cool', 'heat_cool', 'auto', 'fan_only', 'dry']);
/** Binary sensor classes whose on/off wording depends on the class (`rules.binary.<class>.on|off`). */
const BINARY_CLASSES = new Set(['motion', 'occupancy', 'presence', 'door', 'window', 'garage_door', 'opening', 'moisture', 'smoke', 'gas', 'carbon_monoxide', 'problem', 'tamper']);

/** Home Assistant state in the panel language, for the rule texts ("se ha {{estado}}"). Binary sensors say something else depending on their class. */
export function stateLabelEs(dev: Pick<Device, 'kind' | 'attrs'> | undefined, state: string): string {
  const cls = dev?.attrs.deviceClass;
  if (dev?.kind === 'sensor' && cls && BINARY_CLASSES.has(cls) && (state === 'on' || state === 'off')) {
    return t(`rules.binary.${cls}.${state}` as MessageKey);
  }
  return KNOWN_STATES.has(state) ? t(`rules.state.${state}` as MessageKey) : state;
}

const pad = (n: number) => String(n).padStart(2, '0');
/** Time "HH:MM" in the server time zone (TZ variable), like the maintenance scheduler. */
export const hhmmOf = (ms: number): string => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
/** Day of the week from 1 (Monday) to 7 (Sunday) in the server time zone. */
export const isoWeekday = (ms: number): number => new Date(ms).getDay() || 7;

/** Variables of all rules, whatever the trigger: {{regla}}, {{hora}}, {{fecha}} (dd/mm/yyyy) and {{dia}}. */
export const globalVars = (ruleName: string, ms: number): Record<string, string> => {
  const d = new Date(ms);
  return {
    regla: ruleName,
    hora: hhmmOf(ms),
    fecha: `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`,
    dia: t(`rules.weekday.${d.getDay()}` as MessageKey),
  };
};

/** Synopses longer than this are truncated with "…" (fits in a Telegram photo caption together with the rest of the text). */
export const SINOPSIS_MAX = 300;

/**
 * Variables of a Media title besides title, year, type and origin: {{sinopsis}}, {{nota}} (one decimal, empty if none)
 * and {{enlace}} (its page in Jellyfin, Plex… if it exists). There is none for the poster: its URL may carry a key.
 */
export function mediaExtraVars(item: { overview?: string; rating?: number; webUrl?: string; jellyfinUrl?: string; plexUrl?: string }): Record<string, string> {
  const o = (item.overview ?? '').replace(/\s+/g, ' ').trim();
  const rating = typeof item.rating === 'number' && Number.isFinite(item.rating) && item.rating > 0 ? item.rating.toFixed(1) : '';
  const link = [item.webUrl, item.jellyfinUrl, item.plexUrl].map((u) => u?.trim()).find((u) => !!u) ?? '';
  return { sinopsis: o.length > SINOPSIS_MAX ? `${o.slice(0, SINOPSIS_MAX - 1).trimEnd()}…` : o, nota: rating, enlace: link };
}
