import i18n from '../../../i18n';
import type { CasaState, Device, Kind } from '../../casa/types';

const tr = (key: string, params?: Record<string, unknown>): string => i18n.t(`automations:${key}`, params);
/** Text for a known id (`prefix.id`); if there is no translation for that id, `fallback` is returned. */
const known = (prefix: string, id: string, fallback: string): string => (/^\w+$/.test(id) && i18n.exists(`automations:${prefix}.${id}`) ? tr(`${prefix}.${id}`) : fallback);
const humanize = (m: string) => m.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** Any: "*" in "from / to" (like Home Assistant). */
export const ANY = '*';

export const kindName = (kind: Kind): string => tr(`catalog.kind.${kind}`);

/** The minimum about a device that the texts and selectors need. */
export type DeviceLike = Pick<Device, 'kind' | 'caps' | 'attrs'> & Partial<Pick<Device, 'id' | 'name' | 'zone' | 'state' | 'available'>>;

/** Device type: "Light", "Motion sensor"… */
export function kindLabel(d: DeviceLike): string {
  if (d.kind === 'sensor') return known('catalog.sensor', d.attrs.deviceClass ?? '', tr('catalog.kind.sensor'));
  return kindName(d.kind);
}

const SENSOR_ICON: Record<string, string> = { motion: 'sensors', occupancy: 'sensors', presence: 'sensors', door: 'sensor_door', window: 'sensor_window', garage_door: 'garage_door', opening: 'sensor_door', moisture: 'water_drop', smoke: 'detector_smoke', gas: 'gas_meter', carbon_monoxide: 'detector_smoke' };

/** Material Symbols icon according to the device type (the Home Assistant one is not used: here the type decides). */
export function deviceIcon(d: DeviceLike): string {
  switch (d.kind) {
    case 'light': return 'lightbulb';
    case 'appliance': return 'toggle_on';
    case 'blind': return 'blinds';
    case 'garage': return 'garage_door';
    case 'climate': return 'mode_fan';
    case 'media': return d.attrs.deviceClass === 'tv' ? 'tv' : d.attrs.deviceClass === 'speaker' || d.attrs.deviceClass === 'receiver' ? 'speaker' : 'play_circle';
    case 'camera': return 'videocam';
    case 'scene': return 'movie';
    case 'person': return 'person';
    case 'weather': return 'partly_cloudy_day';
    case 'sensor': return SENSOR_ICON[d.attrs.deviceClass ?? ''] ?? 'sensors';
  }
}

export interface StateOption { value: string; label: string }

export const hvacLabel = (m: string) => known('catalog.hvac', m, humanize(m));

/** Fan speeds, oscillation and presets from Home Assistant; those it does not know are shown as they are. */
export const climateModeLabel = (m: string) => known('catalog.climate', m, humanize(m));

/** Binary sensors: [on, off] according to their class. */
const binaryLabels = (deviceClass: string): [string, string] =>
  /^\w+$/.test(deviceClass) && i18n.exists(`automations:catalog.binary.${deviceClass}.on`) ? [tr(`catalog.binary.${deviceClass}.on`), tr(`catalog.binary.${deviceClass}.off`)] : [tr('catalog.binary.default.on'), tr('catalog.binary.default.off')];

/** States offered as chips according to the type (without "Any"). */
export function stateOptions(d?: DeviceLike | null): StateOption[] {
  if (!d) return [];
  switch (d.kind) {
    case 'light':
    case 'appliance':
      return [{ value: 'on', label: tr('catalog.state.on') }, { value: 'off', label: tr('catalog.state.off') }];
    case 'blind':
    case 'garage':
      return (['open', 'closed', 'opening', 'closing'] as const).map((v) => ({ value: v, label: tr(`catalog.state.${v}`) }));
    case 'climate':
      return (d.caps.hvacModes ?? []).map((m) => ({ value: m, label: hvacLabel(m) }));
    case 'sensor': {
      const [on, off] = binaryLabels(d.attrs.deviceClass ?? '');
      return [{ value: 'on', label: on }, { value: 'off', label: off }];
    }
    case 'person':
      return [{ value: 'home', label: tr('catalog.state.home') }, { value: 'not_home', label: tr('catalog.state.not_home') }];
    case 'media':
      return (['on', 'off', 'playing', 'paused'] as const).map((v) => ({ value: v, label: tr(`catalog.state.${v}`) }));
    default:
      return [];
  }
}

const GENERIC_STATES = ['on', 'off', 'open', 'closed', 'opening', 'closing', 'home', 'not_home', 'unavailable', 'unknown', 'playing', 'paused', 'idle'];
const genericName = (value: string): string | undefined => (GENERIC_STATES.includes(value) ? tr(`catalog.state.${value}`) : known('catalog.hvac', value, ''));

/** Name of a state for a device (that of its chip); with no known device, the generic one. */
export function stateName(d: DeviceLike | null | undefined, value: string): string {
  if (value === ANY || !value) return tr('catalog.any');
  return stateOptions(d).find((o) => o.value === value)?.label ?? (genericName(value) || value);
}

/** Current state in lowercase for the device list: "on", "no motion"… (grammatical gender matters in Spanish: a light is feminine, a plug is not). */
export function stateWord(d: DeviceLike, state: string): string {
  if (d.kind === 'sensor' || d.kind === 'climate' || d.kind === 'person') return stateName(d, state).toLowerCase();
  const context = d.kind === 'appliance' || d.kind === 'media' ? 'masculine' : undefined;
  if (state === 'on' || state === 'off') return tr(`catalog.stateWord.${state}`, { context });
  return stateName(d, state).toLowerCase();
}

/** Device types that can be controlled from an action. */
export const CONTROLLABLE: Kind[] = ['light', 'blind', 'garage', 'climate', 'appliance', 'scene', 'media'];
/** Types that have a state to watch (triggers and conditions). */
export const WATCHABLE: Kind[] = ['light', 'appliance', 'blind', 'garage', 'climate', 'sensor', 'camera', 'person', 'media'];

export type DeviceActionId = 'on' | 'off' | 'toggle' | 'open' | 'close' | 'stop' | 'position' | 'mode' | 'temperature' | 'activate' | 'preset' | 'fan' | 'swing';
export interface DeviceActionChip { id: DeviceActionId; label: string }

/** What can be done with each device type (the closed list of resolveAction on the server). */
export function deviceActionChips(kind: Kind | undefined, caps?: Device['caps']): DeviceActionChip[] {
  switch (kind) {
    case 'light': return [{ id: 'on', label: tr('catalog.action.on') }, { id: 'off', label: tr('catalog.action.off') }, { id: 'toggle', label: tr('catalog.action.toggle') }];
    case 'appliance':
    case 'media': return [{ id: 'on', label: tr('catalog.action.on') }, { id: 'off', label: tr('catalog.action.off') }];
    case 'blind': return [{ id: 'open', label: tr('catalog.action.open') }, { id: 'close', label: tr('catalog.action.close') }, { id: 'stop', label: tr('catalog.action.stop') }, { id: 'position', label: tr('catalog.action.position') }];
    case 'garage': return [{ id: 'open', label: tr('catalog.action.open') }, { id: 'close', label: tr('catalog.action.close') }];
    case 'climate': return [
      { id: 'off', label: tr('catalog.action.off') },
      { id: 'mode', label: tr('catalog.action.mode') },
      { id: 'temperature', label: tr('catalog.action.temperature') },
      // Only what the device declares it has.
      ...(caps?.presetModes?.length ? [{ id: 'preset' as const, label: tr('catalog.action.preset') }] : []),
      ...(caps?.fanModes?.length ? [{ id: 'fan' as const, label: tr('catalog.action.fan') }] : []),
      ...(caps?.swingModes?.length ? [{ id: 'swing' as const, label: tr('catalog.action.swing') }] : []),
    ];
    case 'scene': return [{ id: 'activate', label: tr('catalog.action.activate') }];
    default: return [];
  }
}

export interface FloorGroup { key: string; floor: string; zone: string; devices: Device[] }

/** Devices grouped by "Floor · Room" in the house order; people and those without a room last. */
export function groupDevices(casa: CasaState | undefined, kinds: Kind[]): FloorGroup[] {
  if (!casa) return [];
  const out: FloorGroup[] = [];
  const seen = new Set<string>();
  for (const f of casa.floors) {
    for (const z of f.zones) {
      const devices = z.devices.map((id) => casa.devices[id]).filter((d): d is Device => !!d && kinds.includes(d.kind));
      devices.forEach((d) => seen.add(d.id));
      if (devices.length) out.push({ key: `${f.id}/${z.id}`, floor: f.name, zone: z.name, devices });
    }
  }
  const rest = Object.values(casa.devices).filter((d) => !seen.has(d.id) && kinds.includes(d.kind));
  const people = rest.filter((d) => d.kind === 'person');
  const loose = rest.filter((d) => d.kind !== 'person');
  if (people.length) out.push({ key: '__personas', floor: '', zone: tr('catalog.group.people'), devices: people });
  if (loose.length) out.push({ key: '__sin', floor: '', zone: tr('catalog.group.noRoom'), devices: loose });
  return out;
}

/** Room of a device: its zone, "People" or empty. */
export function zoneOf(casa: CasaState | undefined, d: Pick<Device, 'zone' | 'kind'>): string {
  if (!casa) return '';
  for (const f of casa.floors) for (const z of f.zones) if (z.id === d.zone) return z.name;
  return '';
}

const plain = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
/** Does the device match what was typed? (name, id, type, room, floor; accent- and case-insensitive). */
export function matchesQuery(d: Device, group: FloorGroup, q: string): boolean {
  const words = plain(q).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = plain(`${d.name} ${d.id} ${kindLabel(d)} ${group.zone} ${group.floor}`);
  return words.every((w) => hay.includes(w));
}
