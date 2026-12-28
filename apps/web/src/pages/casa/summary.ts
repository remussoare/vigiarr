import type { CasaState, Device, Zone } from './types';
import i18n from '../../i18n';
import { temp } from './format';

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function zoneDevices(state: CasaState, z: Zone): Device[] {
  return z.devices.map((i) => state.devices[i]).filter(Boolean);
}

/** "4 lights · 2 blinds · TV": the types present in the room. */
export function roomSummary(devs: Device[]): string {
  const parts: string[] = [];
  const lights = devs.filter((d) => d.kind === 'light').length;
  if (lights) parts.push(i18n.t('casa:summary.lights', { count: lights }));
  const blinds = devs.filter((d) => d.kind === 'blind').length;
  if (blinds) parts.push(i18n.t('casa:summary.blinds', { count: blinds }));
  for (const c of devs.filter((d) => d.kind === 'climate')) parts.push(c.caps.hvacModes?.includes('cool') ? 'A/C' : i18n.t('casa:summary.heating'));
  for (const m of devs.filter((d) => d.kind === 'media')) parts.push(/\btv\b/.test(norm(m.name)) ? 'TV' : m.name);
  for (const a of devs.filter((d) => d.kind === 'appliance')) parts.push(norm(a.name));
  if (devs.some((d) => d.kind === 'garage')) parts.push(i18n.t('casa:summary.garage'));
  const cams = devs.filter((d) => d.kind === 'camera').length;
  if (cams) parts.push(i18n.t('casa:summary.cameras', { count: cams }));
  return [...new Set(parts)].join(' · ');
}

/** Does it have anything that can be operated from its window? Rooms with nothing like that are not shown on Home. */
const CONTROLLABLE = new Set<Device['kind']>(['light', 'blind', 'garage', 'climate', 'media', 'appliance', 'scene']);
export const hasControls = (devs: Device[]) => devs.some((d) => CONTROLLABLE.has(d.kind));

export const litCount = (devs: Device[]) => devs.filter((d) => d.kind === 'light' && d.state === 'on').length;
export const openBlinds = (devs: Device[]) => devs.filter((d) => d.kind === 'blind' && d.state !== 'closed').length;

export interface ActiveDevice {
  kind: 'light' | 'blind' | 'climate' | 'media' | 'appliance' | 'garage';
  icon: string;
  count: number;
  label: string;
  fill?: boolean;
}

/** Devices that are on or running in the room. */
export function activeDevices(devs: Device[]): ActiveDevice[] {
  const res: ActiveDevice[] = [];
  const lit = litCount(devs);
  if (lit > 0) {
    res.push({ kind: 'light', icon: 'lightbulb', count: lit, label: i18n.t('casa:summary.lights', { count: lit }), fill: true });
  }
  const blinds = openBlinds(devs);
  if (blinds > 0) {
    res.push({ kind: 'blind', icon: 'blinds', count: blinds, label: i18n.t('casa:summary.blinds', { count: blinds }) });
  }
  const clim = devs.filter((d) => d.kind === 'climate' && d.state !== 'off');
  if (clim.length > 0) {
    const isCool = clim[0].caps?.hvacModes?.includes('cool') || clim[0].attrs?.hvacAction === 'cooling';
    res.push({ kind: 'climate', icon: isCool ? 'ac_unit' : 'thermostat', count: clim.length, label: isCool ? 'A/C' : i18n.t('casa:summary.climate') });
  }
  const media = devs.filter((d) => d.kind === 'media' && (d.state === 'playing' || d.state === 'on'));
  if (media.length > 0) {
    res.push({ kind: 'media', icon: 'tv', count: media.length, label: 'TV' });
  }
  const app = devs.filter((d) => d.kind === 'appliance' && d.state === 'on');
  if (app.length > 0) {
    res.push({ kind: 'appliance', icon: 'power', count: app.length, label: i18n.t('casa:summary.appliances') });
  }
  const gar = devs.filter((d) => d.kind === 'garage' && d.state !== 'closed');
  if (gar.length > 0) {
    res.push({ kind: 'garage', icon: 'garage', count: gar.length, label: i18n.t('casa:summary.garageTitle') });
  }
  return res;
}

/** Sentence for the state of the lights of a zone or floor, under the title. */
export function lightsPhrase(n: number, tail?: string): string {
  return n === 0 ? (tail ?? i18n.t('casa:summary.allOff')) : i18n.t('casa:summary.lightsOn', { count: n });
}
export { temp };

