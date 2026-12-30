import { t, type MessageKey } from '../i18n/index.js';
import type { HaEntity, HaSnapshot, HaState, HaStatus } from './ha-types.js';

export type Kind = 'light' | 'blind' | 'garage' | 'climate' | 'media' | 'appliance' | 'camera' | 'sensor' | 'scene' | 'weather' | 'person';
export const KINDS: readonly Kind[] = ['light', 'blind', 'garage', 'climate', 'media', 'appliance', 'camera', 'sensor', 'scene', 'weather', 'person'];
/** Floor id: Home Assistant's `floor_id` (or NO_FLOOR for areas without a floor). */
export type FloorId = string;
export const NO_FLOOR = '__sin_planta__';

export interface Device {
  id: string;
  name: string;
  kind: Kind;
  zone: string | null;
  available: boolean;
  state: string;
  caps: { brightness?: boolean; color?: boolean; position?: boolean; hvacModes?: string[]; minTemp?: number; maxTemp?: number; step?: number; fanModes?: string[]; swingModes?: string[]; presetModes?: string[] };
  attrs: { brightnessPct?: number; position?: number; current?: number | null; target?: number | null; hvacAction?: string; volume?: number; motionSensor?: string; motion?: boolean; motionKind?: 'person' | 'vehicle' | 'line' | 'intrusion' | 'tamper' | 'motion'; recording?: boolean; battery?: number; fan?: string; swing?: string; deviceClass?: string; icon?: string; ptz?: boolean; source?: 'onvif' | 'ha' | 'mqtt'; outdoor?: boolean };
  isNew: boolean;
}
export interface Zone { id: string; name: string; floor: FloorId; icon: string; temp: number | null; devices: string[] }
/** Quick access item on Home: "turn off lights" or a device marked in Settings (its shape depends on its type). */
export interface QuickAction { id: string; kind: 'lights-off' | 'garage' | 'scene' | 'toggle'; label: string; icon: string; entityId?: string; sub: string; on?: boolean }
export interface CasaState {
  status: HaStatus;
  /** Home Assistant floors in their order; `outdoor` is set by the admin in Settings › Home. */
  floors: { id: FloorId; name: string; outdoor: boolean; zones: Zone[] }[];
  devices: Record<string, Device>;
  people: { id: string; name: string; home: boolean | null }[];
  weather: {
    temp: number | null;
    feels: number | null;
    condition: string;
    humidity: number | null;
    wind: number | null;
    pressure?: number | null;
    visibility?: number | null;
    uvIndex?: number | null;
    name?: string | null;
  } | null;
  quick: QuickAction[];
}

export interface EntityOv { name?: string | null; kind?: Kind | null; zone?: string | null; hidden?: number | null; sort?: number | null; added?: boolean }
export interface ZoneOv { zoneId?: string | null; floor?: FloorId | null; name?: string | null; icon?: string | null; hidden?: number | null; sort?: number | null }
export interface Overrides { entities: Record<string, EntityOv>; zones: Record<string, ZoneOv>; quick?: string[]; outdoor?: string[] }

/** Quick access items if the admin has marked none: only "turn off lights" (the code never picks any device). */
export const DEFAULT_QUICK = ['lights-off'];
/** Types that can be quick access items and how they are used: slide (garage), activate (scene) or turn on/off. */
export const QUICK_KINDS: readonly Kind[] = ['garage', 'scene', 'light', 'appliance', 'media', 'blind'];
/** Old settings: "scene:<id>" becomes the id; "garage" (the code used to pick the device) is discarded. */
export const normalizeQuick = (list: string[]): string[] => list.filter((q) => q !== 'garage').map((q) => (q.startsWith('scene:') ? q.slice(6) : q));

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
/** Most common Home Assistant icons (mdi:…) for areas → Material Symbols. */
const MDI: Record<string, string> = {
  sofa: 'weekend', 'sofa-outline': 'weekend', 'silverware-fork-knife': 'skillet', stove: 'skillet', 'chef-hat': 'skillet', bed: 'bed', 'bed-king': 'bed', 'bed-empty': 'bed',
  'bed-single': 'single_bed', 'human-child': 'child_care', 'teddy-bear': 'child_care', toilet: 'wc', 'shower-head': 'shower', shower: 'shower', bathtub: 'bathtub',
  'home-roof': 'roofing', garage: 'garage', 'garage-variant': 'garage', door: 'door_front', 'door-open': 'door_front', tree: 'park', flower: 'yard', 'grass': 'yard',
  road: 'road', 'road-variant': 'road', desk: 'desk', 'office-building': 'business', 'washing-machine': 'local_laundry_service', stairs: 'stairs', 'pool': 'pool', 'home': 'home',
};
/**
 * Icon of a zone: the one the area has in Home Assistant; if none, a generic one based on common room words;
 * if that fails too, a neutral one. It is changed in Settings › Home › Zones.
 */
export function zoneIcon(haIcon: string | null | undefined, name: string): string {
  const mdi = haIcon?.startsWith('mdi:') ? MDI[haIcon.slice(4)] : undefined;
  if (mdi) return mdi;
  const k = norm(name);
  const words: [RegExp, string][] = [
    [/salon|living|estar/, 'weekend'], [/cocina|kitchen/, 'skillet'], [/pasillo|hall|recibidor/, 'door_sliding'], [/dormitorio|bedroom/, 'bed'],
    [/habitacion|cuarto|infantil/, 'single_bed'], [/bano|aseo|bath/, 'bathtub'], [/atico|buhardilla|attic/, 'roofing'], [/garaje|garage/, 'garage'],
    [/entrada|porche|entry/, 'door_front'], [/jardin|patio|garden/, 'yard'], [/terraza|balcon/, 'deck'], [/calle|street|fachada/, 'road'], [/despacho|oficina|office/, 'desk'],
    [/lavadero|colada|laundry/, 'local_laundry_service'],
  ];
  return words.find(([re]) => re.test(k))?.[1] ?? 'meeting_room';
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' || typeof v === 'number' ? Number(v) : NaN;
  return Number.isFinite(n) && v !== '' && v !== null ? n : null;
};
const dom = (id: string) => id.split('.')[0];
const SENSOR_CLASSES = new Set([
  'motion',
  'occupancy',
  'presence',
  'door',
  'window',
  'garage_door',
  'opening',
  'moisture',
  'smoke',
  'gas',
  'carbon_monoxide',
  'problem',
  'tamper',
  'safety',
  'heat',
  'cold',
]);

export interface Classified { kind: Kind | null; zoneArea: string | null; visible: boolean; name: string; entity?: HaEntity }

/** Automatic rules: what each entity is, which area it is in and whether it is shown. */
export function classify(snap: HaSnapshot): Map<string, Classified> {
  const devById = new Map(snap.devices.map((d) => [d.id, d]));
  const entById = new Map(snap.entities.map((e) => [e.entity_id, e]));
  const areaOf = (e: HaEntity | undefined): string | null => (e ? (e.area_id ?? (e.device_id ? devById.get(e.device_id)?.area_id ?? null : null)) : null);
  // Devices with a cover/climate/camera: their auxiliary switches are not appliances.
  const devHas = (domains: string[]) => {
    const set = new Set<string>();
    for (const e of snap.entities) if (e.device_id && domains.includes(dom(e.entity_id)) && !e.disabled_by && !e.hidden_by) set.add(e.device_id);
    return set;
  };
  const coverDevs = devHas(['cover']);
  const auxDevs = devHas(['climate', 'camera']);
  const out = new Map<string, Classified>();
  for (const st of Object.values(snap.states)) {
    const id = st.entity_id;
    const d = dom(id);
    const e = entById.get(id);
    const attrs = st.attributes ?? {};
    const friendly = String(attrs.friendly_name ?? e?.name ?? e?.original_name ?? id);
    const area = areaOf(e);
    const local = id.slice(d.length + 1);
    const isLuz = (d === 'switch') && (norm(friendly).startsWith('luz') || local.startsWith('luz'));
    let kind: Kind | null = null;
    switch (d) {
      case 'light': kind = 'light'; break;
      case 'switch': kind = isLuz ? 'light' : area ? 'appliance' : null; break;
      case 'cover': kind = attrs.device_class === 'garage' || attrs.device_class === 'gate' || /garaje/.test(norm(`${local} ${friendly}`)) ? 'garage' : 'blind'; break;
      case 'climate': kind = 'climate'; break;
      case 'media_player': kind = area ? 'media' : null; break;
      case 'camera': kind = area ? 'camera' : null; break;
      case 'binary_sensor': kind = (area || ['moisture', 'smoke', 'gas', 'carbon_monoxide'].includes(String(attrs.device_class))) && SENSOR_CLASSES.has(String(attrs.device_class)) ? 'sensor' : null; break;
      case 'scene': kind = 'scene'; break;
      case 'weather': kind = 'weather'; break;
      case 'person': kind = 'person'; break;
    }
    let visible = kind !== null;
    if (e && (e.entity_category || e.disabled_by || e.hidden_by)) visible = false;
    if (['update', 'button', 'number', 'select'].includes(d)) visible = false;
    // Players that Home Assistant only remembers (integration no longer installed): they are not there.
    if (d === 'media_player' && attrs.restored === true) visible = false;
    // Low-quality cameras (_sd, _sub) duplicate the main one.
    if (d === 'camera' && /_(sd|sub)$/.test(id)) visible = false;
    if (!area && d !== 'person' && d !== 'weather') visible = false;
    if (!e && d !== 'person' && d !== 'weather') visible = false;
    // A switch on the same device as a blind/garage (the garage is a disguised switch) is not another appliance.
    if (d === 'switch' && !isLuz && e?.device_id && (coverDevs.has(e.device_id) || auxDevs.has(e.device_id))) visible = false;
    if (d === 'switch' && isLuz && e?.device_id && coverDevs.has(e.device_id)) visible = false;
    // Network repeaters (Z-Wave) that Home Assistant presents as a light.
    if (d === 'light' && /range.?extender|repetidor/i.test(`${friendly} ${local} ${e?.device_id ? (devById.get(e.device_id)?.name ?? '') : ''}`)) visible = false;
    out.set(id, { kind, zoneArea: area, visible: visible && kind !== null, name: friendly, entity: e });
  }
  return out;
}

export function buildCatalog(snap: HaSnapshot, ov: Overrides, status: HaStatus = 'connected'): CasaState {
  if (status === 'unset') return { status, floors: [], devices: {}, people: [], weather: null, quick: [] };
  const cls = classify(snap);
  const areaById = new Map(snap.areas.map((a) => [a.area_id, a]));
  const zoneOv = (areaId: string): ZoneOv => ov.zones[areaId] ?? {};
  /** HA area → Vigiarr zone id (applies merges). */
  const zoneOfArea = (areaId: string | null): string | null => {
    if (!areaId) return null;
    const z = zoneOv(areaId).zoneId;
    return z && areaById.has(z) ? z : areaId;
  };

  // --- devices ---
  const devices: Record<string, Device> = {};
  const order = new Map(snap.entities.map((e, i) => [e.entity_id, i]));
  const motionByDevice = new Map<string, string>();
  const motionByArea = new Map<string, string>();
  const batteryByDevice = new Map<string, number>();
  for (const [id, c] of cls) {
    if (dom(id) === 'sensor' && snap.states[id]?.attributes?.device_class === 'battery' && c.entity?.device_id) {
      const b = num(snap.states[id]?.state);
      if (b != null) batteryByDevice.set(c.entity.device_id, b);
    }
    if (!c.visible || c.kind !== 'sensor' || snap.states[id].attributes.device_class !== 'motion') continue;
    if (c.entity?.device_id && !motionByDevice.has(c.entity.device_id)) motionByDevice.set(c.entity.device_id, id);
    if (c.zoneArea && !motionByArea.has(c.zoneArea)) motionByArea.set(c.zoneArea, id);
  }
  const sortKey = (id: string) => ov.entities[id]?.sort ?? 1000 + (order.get(id) ?? 0);
  const ids = [...cls.keys()].sort((a, b) => sortKey(a) - sortKey(b));
  for (const id of ids) {
    const c = cls.get(id)!;
    const o = ov.entities[id] ?? {};
    const kind = (o.kind as Kind | null | undefined) ?? c.kind;
    if (!kind) continue;
    let visible = c.visible;
    // Choosing a zone (or type) in Settings adds to the home a device that Vigiarr did not show on its own; "hide" takes precedence.
    if (o.zone || o.kind) visible = true;
    if (o.hidden === 1) visible = false;
    else if (o.hidden === 0) visible = true;
    if (!visible) continue;
    const st = snap.states[id];
    const a = st.attributes ?? {};
    const zone = o.zone ?? zoneOfArea(c.zoneArea);
    const dev: Device = { id, name: o.name || c.name, kind, zone, available: st.state !== 'unavailable', state: st.state, caps: {}, attrs: {}, isNew: !o.added };
    const modes = (a.supported_color_modes as string[] | undefined) ?? [];
    if (kind === 'light' && dom(id) === 'light') {
      dev.caps.brightness = modes.some((m) => m !== 'onoff');
      dev.caps.color = modes.some((m) => ['hs', 'rgb', 'xy', 'rgbw', 'rgbww'].includes(m));
      const b = num(a.brightness);
      if (b != null) dev.attrs.brightnessPct = Math.round((b / 255) * 100);
    }
    if (kind === 'blind' || kind === 'garage') {
      const p = num(a.current_position);
      dev.caps.position = kind === 'blind' && p != null;
      if (p != null) dev.attrs.position = p;
    }
    if (kind === 'climate') {
      dev.caps = { hvacModes: a.hvac_modes ?? [], minTemp: num(a.min_temp) ?? 7, maxTemp: num(a.max_temp) ?? 35, step: num(a.target_temp_step) ?? num(a.target_temperature_step) ?? 0.5, fanModes: a.fan_modes ?? [], swingModes: a.swing_modes ?? [], presetModes: a.preset_modes ?? [] };
      dev.attrs = { current: num(a.current_temperature), target: num(a.temperature), hvacAction: a.hvac_action, fan: a.fan_mode, swing: a.swing_mode };
    }
    if (kind === 'media') {
      const v = num(a.volume_level);
      if (v != null) dev.attrs.volume = Math.round(v * 100);
    }
    if ((kind === 'sensor' || kind === 'media') && a.device_class) dev.attrs.deviceClass = String(a.device_class);
    const bat = num(a.battery_level ?? a.battery) ?? (c.entity?.device_id ? batteryByDevice.get(c.entity.device_id) : undefined);
    if (bat != null) dev.attrs.battery = bat;
    if (a.icon) dev.attrs.icon = String(a.icon);
    if (kind === 'camera') {
      const m = (c.entity?.device_id && motionByDevice.get(c.entity.device_id)) || (c.zoneArea && motionByArea.get(c.zoneArea));
      if (m) dev.attrs.motionSensor = m;
    }
    devices[id] = dev;
  }

  // --- zones ---
  const zones = new Map<string, Zone>();
  const floorIds = new Set(snap.floors.map((f) => f.floor_id));
  const zoneFloor = (areaId: string): FloorId => {
    const o = zoneOv(areaId).floor;
    if (o && floorIds.has(o)) return o;
    const f = areaById.get(areaId)?.floor_id;
    return f && floorIds.has(f) ? f : NO_FLOOR;
  };
  for (const d of Object.values(devices)) {
    if (!d.zone || !['light', 'blind', 'garage', 'climate', 'media', 'appliance', 'camera', 'sensor', 'scene'].includes(d.kind)) continue;
    const area = areaById.get(d.zone);
    if (!area) continue;
    const zo = zoneOv(area.area_id);
    if (zo.hidden === 1) continue;
    let z = zones.get(area.area_id);
    if (!z) {
      z = { id: area.area_id, name: zo.name || area.name, floor: zoneFloor(area.area_id), icon: zo.icon || zoneIcon(area.icon, area.name), temp: null, devices: [] };
      zones.set(area.area_id, z);
    }
    z.devices.push(d.id);
  }
  // Devices of a hidden or nonexistent zone (override to a zone without an area) are not lost: they are left without a zone.
  for (const d of Object.values(devices)) if (d.zone && !zones.has(d.zone) && !areaById.has(d.zone)) d.zone = null;
  // Zone temperature: climate > temperature sensor.
  for (const z of zones.values()) {
    const climate = z.devices.map((i) => devices[i]).find((d) => d.kind === 'climate' && d.attrs.current != null);
    if (climate) {
      z.temp = climate.attrs.current ?? null;
      continue;
    }
    for (const [id, c] of cls) {
      if (dom(id) !== 'sensor' || snap.states[id].attributes.device_class !== 'temperature') continue;
      if (c.entity?.entity_category || c.entity?.disabled_by || c.entity?.hidden_by) continue;
      if (zoneOfArea(c.zoneArea) !== z.id) continue;
      const t = num(snap.states[id].state);
      if (t != null) {
        z.temp = t;
        break;
      }
    }
  }
  // Order: the one from Settings; otherwise Home Assistant's (floors by level, areas by their order in the registry).
  const areaPos = (id: string) => snap.areas.findIndex((a) => a.area_id === id);
  const rank = (z: Zone) => ov.zones[z.id]?.sort ?? 1000 + areaPos(z.id);
  const outdoor = new Set(ov.outdoor ?? []);
  const haFloors = snap.floors
    .map((f, i) => ({ f, i }))
    .sort((a, b) => (a.f.level ?? Number.MAX_SAFE_INTEGER) - (b.f.level ?? Number.MAX_SAFE_INTEGER) || a.i - b.i)
    .map(({ f }) => ({ id: f.floor_id, name: f.name }));
  const floors = [...haFloors, { id: NO_FLOOR, name: 'Sin planta' }]
    .map((f) => ({ ...f, outdoor: outdoor.has(f.id), zones: [...zones.values()].filter((z) => z.floor === f.id).sort((a, b) => rank(a) - rank(b)) }))
    .filter((f) => f.zones.length);

  // --- people, weather, quick access ---
  const people = Object.values(devices)
    .filter((d) => d.kind === 'person')
    .map((d) => ({ id: d.id, name: d.name, home: d.state === 'home' ? true : d.state === 'unknown' || d.state === 'unavailable' ? null : false }));
  const weatherCandidates = Object.values(snap.states).filter((s) => dom(s.entity_id) === 'weather');
  const w =
    weatherCandidates.find((s) => s.state !== 'unavailable' && s.state !== 'unknown' && !ov.entities[s.entity_id]?.hidden) ??
    weatherCandidates.find((s) => s.state !== 'unavailable' && s.state !== 'unknown') ??
    weatherCandidates[0];
  const weather = w
    ? {
        temp: num(w.attributes.temperature),
        feels: num(w.attributes.apparent_temperature),
        condition: w.state,
        humidity: num(w.attributes.humidity),
        wind: num(w.attributes.wind_speed),
        pressure: num(w.attributes.pressure),
        visibility: num(w.attributes.visibility),
        uvIndex: num(w.attributes.uv_index),
        name: typeof w.attributes.friendly_name === 'string' ? w.attributes.friendly_name : null,
      }
    : null;
  return { status, floors, devices, people, weather, quick: buildQuick(devices, ov.quick ?? DEFAULT_QUICK) };
}

function buildQuick(devices: Record<string, Device>, setting: string[]): QuickAction[] {
  const out: QuickAction[] = [];
  const lights = Object.values(devices).filter((d) => d.kind === 'light');
  for (const q of normalizeQuick(setting)) {
    if (q === 'lights-off') {
      const on = lights.filter((d) => d.state === 'on').length;
      out.push({ id: q, kind: 'lights-off', label: t('casa.quick.lightsOff'), icon: 'lightbulb', sub: on === 0 ? t('casa.quick.noneOn') : t('casa.quick.on', { count: on }) });
      continue;
    }
    const d = devices[q];
    if (!d || !QUICK_KINDS.includes(d.kind)) continue;
    if (d.kind === 'garage') out.push({ id: q, kind: 'garage', label: d.name, icon: 'garage', entityId: d.id, sub: garageText(d.state) });
    else if (d.kind === 'scene') out.push({ id: q, kind: 'scene', label: d.name, icon: 'movie', entityId: d.id, sub: '' });
    else {
      const on = d.kind === 'blind' ? d.state !== 'closed' : d.state === 'on' || d.state === 'playing';
      out.push({ id: q, kind: 'toggle', label: d.name, icon: d.attrs.icon ?? '', entityId: d.id, sub: '', on });
    }
  }
  return out;
}
const GARAGE_STATES = new Set(['closed', 'open', 'opening', 'closing', 'unavailable']);
const garageText = (state: string) => (GARAGE_STATES.has(state) ? t(`casa.garage.${state}` as MessageKey) : state);
export type { HaState };
