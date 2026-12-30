/**
 * Direct MQTT / Zigbee2MQTT & Home Assistant MQTT Discovery bridge into Vigiarr's CasaState.
 * Allows controlling lights, plugs, switches, covers and receiving leak/smoke/contact/motion/power/battery
 * telemetry without requiring Home Assistant.
 */
import type { ActionInput } from './actions.js';
import type { Device, Kind } from './catalog.js';
import { createMqttClient, type MqttClientPort, type MqttStatus } from './mqtt-client.js';
import { t } from '../i18n/index.js';

export const MQTT_DEFAULT_ZONE_ID = 'mqtt_zigbee';
export const MQTT_DEFAULT_ZONE_NAME = 'MQTT / Zigbee';

interface MqttDeviceEntry {
  device: Device;
  sourceKind: 'z2m' | 'ha_discovery';
  friendlyName?: string;
  commandTopic?: string;
  brightnessTopic?: string;
  positionTopic?: string;
  stateTopic?: string;
  availabilityTopic?: string;
  payloadOn?: string;
  payloadOff?: string;
  payloadOpen?: string;
  payloadClose?: string;
  payloadStop?: string;
  valueTemplate?: string;
  powerW?: number | null;
  energyKwh?: number | null;
  temperatureC?: number | null;
  humidityPct?: number | null;
  z2mProp?: string;
}

export interface MqttBridgePort {
  status(): MqttStatus;
  start(): void;
  restart(): void;
  stop(): void;
  onChange(cb: () => void): () => void;
  onStatus(cb: () => void): () => void;
  hasDevices(): boolean;
  getDevices(): Device[];
  getPowerConsumers(): Array<{ id: string; name: string; zone: string | null; w: number }>;
  getZoneTemperature(): number | null;
  handleMessage(topic: string, payload: string): void;
  executeAction(
    entityId: string,
    input: ActionInput,
  ): Promise<{ ok: true; label: string } | { ok: false; status: 400 | 403 | 404 | 502; error: string }>;
}

const slugify = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'device';

const toNum = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

interface Z2mExpose {
  type?: string;
  name?: string;
  property?: string;
  features?: Z2mExpose[];
}

function flattenExposes(exposes: Z2mExpose[] | undefined): Z2mExpose[] {
  const out: Z2mExpose[] = [];
  if (!Array.isArray(exposes)) return out;
  for (const ex of exposes) {
    if (!ex || typeof ex !== 'object') continue;
    out.push(ex);
    if (Array.isArray(ex.features)) {
      out.push(...flattenExposes(ex.features));
    }
  }
  return out;
}

/** Extracts a simple JSON field from a HA value_template like `{{ value_json.power }}`. */
function extractJsonTemplate(payload: string, tpl?: string): string {
  if (!tpl) return payload;
  const m = tpl.match(/value_json\.([a-zA-Z0-9_]+)/);
  if (!m) return payload;
  try {
    const obj = JSON.parse(payload) as Record<string, unknown>;
    const v = obj[m[1]];
    return v === undefined || v === null ? payload : String(v);
  } catch {
    return payload;
  }
}

export function createMqttBridge(opts: {
  getConn: () => { url: string; apiKey: string | null } | undefined;
  client?: MqttClientPort;
}): MqttBridgePort {
  const client = opts.client ?? createMqttClient({ getConn: opts.getConn });
  const entries = new Map<string, MqttDeviceEntry>();
  /** Zigbee2MQTT friendly_name -> entity IDs belonging to that physical device. */
  const z2mByFriendly = new Map<string, Set<string>>();
  /** HA discovery state_topic -> entity IDs subscribed to it. */
  const haByStateTopic = new Map<string, Set<string>>();
  /** HA discovery availability_topic -> entity IDs subscribed to it. */
  const haByAvailTopic = new Map<string, Set<string>>();
  const changeListeners = new Set<() => void>();

  const notifyChange = () => {
    for (const cb of changeListeners) {
      try {
        cb();
      } catch {
        /* ignore */
      }
    }
  };

  const registerZ2mEntry = (friendlyName: string, entry: MqttDeviceEntry) => {
    const existing = entries.get(entry.device.id);
    if (existing) {
      entry.device.state = existing.device.state;
      entry.device.available = existing.device.available;
      entry.device.attrs = { ...entry.device.attrs, ...existing.device.attrs, source: 'mqtt' };
      entry.powerW = existing.powerW;
      entry.energyKwh = existing.energyKwh;
      entry.temperatureC = existing.temperatureC;
      entry.humidityPct = existing.humidityPct;
    }
    entries.set(entry.device.id, entry);
    let set = z2mByFriendly.get(friendlyName);
    if (!set) {
      set = new Set();
      z2mByFriendly.set(friendlyName, set);
    }
    set.add(entry.device.id);
  };

  const handleZ2mBridgeDevices = (payload: string) => {
    let list: Array<{
      friendly_name?: string;
      type?: string;
      disabled?: boolean;
      definition?: { model?: string; description?: string; exposes?: Z2mExpose[] } | null;
    }>;
    try {
      const parsed = JSON.parse(payload);
      if (!Array.isArray(parsed)) return;
      list = parsed;
    } catch {
      return;
    }

    let changed = false;
    for (const dev of list) {
      if (!dev || dev.disabled || dev.type === 'Coordinator') continue;
      const friendly = dev.friendly_name?.trim();
      if (!friendly) continue;
      const slug = slugify(friendly);
      const flat = flattenExposes(dev.definition?.exposes);
      const topExposes = Array.isArray(dev.definition?.exposes) ? dev.definition!.exposes! : [];
      const propNames = new Set(flat.map((e) => (e.property ?? e.name ?? '').toLowerCase()).filter(Boolean));
      const cmdTopic = `zigbee2mqtt/${friendly}/set`;

      const hasLight = topExposes.some((e) => e.type === 'light');
      const hasSwitch = topExposes.some((e) => e.type === 'switch');
      const hasCover = topExposes.some((e) => e.type === 'cover');

      if (hasLight) {
        const hasBrightness = propNames.has('brightness');
        const hasColor = propNames.has('color_hs') || propNames.has('color_xy') || propNames.has('color');
        registerZ2mEntry(friendly, {
          sourceKind: 'z2m',
          friendlyName: friendly,
          commandTopic: cmdTopic,
          z2mProp: 'state',
          device: {
            id: `mqtt:z2m:${slug}`,
            name: friendly,
            kind: 'light',
            zone: null,
            available: true,
            state: 'off',
            caps: { brightness: hasBrightness, color: hasColor },
            attrs: { source: 'mqtt' },
            isNew: false,
          },
        });
        changed = true;
      } else if (hasSwitch) {
        const isLightName = /^(luz|light|lamp|lampara|lámpara)/i.test(friendly);
        registerZ2mEntry(friendly, {
          sourceKind: 'z2m',
          friendlyName: friendly,
          commandTopic: cmdTopic,
          z2mProp: 'state',
          device: {
            id: `mqtt:z2m:${slug}`,
            name: friendly,
            kind: isLightName ? 'light' : 'appliance',
            zone: null,
            available: true,
            state: 'off',
            caps: {},
            attrs: { source: 'mqtt' },
            isNew: false,
          },
        });
        changed = true;
      } else if (hasCover) {
        const isGarage = /garaje|garage|gate|porton|portón/i.test(friendly);
        registerZ2mEntry(friendly, {
          sourceKind: 'z2m',
          friendlyName: friendly,
          commandTopic: cmdTopic,
          z2mProp: 'cover',
          device: {
            id: `mqtt:z2m:${slug}`,
            name: friendly,
            kind: isGarage ? 'garage' : 'blind',
            zone: null,
            available: true,
            state: 'closed',
            caps: { position: propNames.has('position') },
            attrs: { source: 'mqtt' },
            isNew: false,
          },
        });
        changed = true;
      }

      // Binary sensors exposed by this Zigbee2MQTT device
      const binaryMap: Array<[string, string]> = [
        ['water_leak', 'moisture'],
        ['smoke', 'smoke'],
        ['gas', 'gas'],
        ['carbon_monoxide', 'carbon_monoxide'],
        ['contact', 'door'],
        ['occupancy', 'motion'],
        ['presence', 'motion'],
        ['tamper', 'tamper'],
      ];
      for (const [prop, deviceClass] of binaryMap) {
        if (!propNames.has(prop)) continue;
        const id = hasLight || hasSwitch || hasCover ? `mqtt:z2m:${slug}_${prop}` : `mqtt:z2m:${slug}`;
        registerZ2mEntry(friendly, {
          sourceKind: 'z2m',
          friendlyName: friendly,
          z2mProp: prop,
          device: {
            id,
            name: friendly,
            kind: 'sensor',
            zone: null,
            available: true,
            state: 'off',
            caps: {},
            attrs: { source: 'mqtt', deviceClass },
            isNew: false,
          },
        });
        changed = true;
        break;
      }

      // Standalone temperature / humidity sensor (no primary actuator or binary sensor)
      if (!z2mByFriendly.has(friendly) && (propNames.has('temperature') || propNames.has('humidity'))) {
        registerZ2mEntry(friendly, {
          sourceKind: 'z2m',
          friendlyName: friendly,
          z2mProp: propNames.has('temperature') ? 'temperature' : 'humidity',
          device: {
            id: `mqtt:z2m:${slug}`,
            name: friendly,
            kind: 'sensor',
            zone: null,
            available: true,
            state: 'unknown',
            caps: {},
            attrs: { source: 'mqtt', deviceClass: propNames.has('temperature') ? 'temperature' : 'humidity' },
            isNew: false,
          },
        });
        changed = true;
      }
    }
    if (changed) notifyChange();
  };

  const handleZ2mState = (friendly: string, payload: string) => {
    let data: Record<string, unknown>;
    try {
      const parsed = JSON.parse(payload);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      data = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    // Auto-create entry on-the-fly if state arrives before bridge/devices
    if (!z2mByFriendly.has(friendly)) {
      const slug = slugify(friendly);
      if (typeof data.state === 'string') {
        registerZ2mEntry(friendly, {
          sourceKind: 'z2m',
          friendlyName: friendly,
          commandTopic: `zigbee2mqtt/${friendly}/set`,
          z2mProp: 'state',
          device: {
            id: `mqtt:z2m:${slug}`,
            name: friendly,
            kind: data.brightness !== undefined ? 'light' : 'appliance',
            zone: null,
            available: true,
            state: 'off',
            caps: { brightness: data.brightness !== undefined },
            attrs: { source: 'mqtt' },
            isNew: false,
          },
        });
      } else if (data.water_leak !== undefined || data.smoke !== undefined || data.contact !== undefined || data.occupancy !== undefined) {
        const prop =
          data.water_leak !== undefined
            ? 'water_leak'
            : data.smoke !== undefined
              ? 'smoke'
              : data.contact !== undefined
                ? 'contact'
                : 'occupancy';
        const dc =
          prop === 'water_leak' ? 'moisture' : prop === 'smoke' ? 'smoke' : prop === 'contact' ? 'door' : 'motion';
        registerZ2mEntry(friendly, {
          sourceKind: 'z2m',
          friendlyName: friendly,
          z2mProp: prop,
          device: {
            id: `mqtt:z2m:${slug}`,
            name: friendly,
            kind: 'sensor',
            zone: null,
            available: true,
            state: 'off',
            caps: {},
            attrs: { source: 'mqtt', deviceClass: dc },
            isNew: false,
          },
        });
      } else if (data.temperature !== undefined) {
        registerZ2mEntry(friendly, {
          sourceKind: 'z2m',
          friendlyName: friendly,
          z2mProp: 'temperature',
          device: {
            id: `mqtt:z2m:${slug}`,
            name: friendly,
            kind: 'sensor',
            zone: null,
            available: true,
            state: String(data.temperature),
            caps: {},
            attrs: { source: 'mqtt', deviceClass: 'temperature' },
            isNew: false,
          },
        });
      } else {
        return;
      }
    }

    const ids = z2mByFriendly.get(friendly);
    if (!ids) return;
    const battery = toNum(data.battery);
    const power = toNum(data.power);
    const energy = toNum(data.energy);
    const temp = toNum(data.temperature);
    const hum = toNum(data.humidity);
    const bri = toNum(data.brightness);
    const pos = toNum(data.position);

    for (const id of ids) {
      const entry = entries.get(id);
      if (!entry) continue;
      entry.device.available = true;
      if (battery != null) entry.device.attrs.battery = Math.round(battery);
      if (power != null) entry.powerW = power;
      if (energy != null) entry.energyKwh = energy;
      if (temp != null) entry.temperatureC = temp;
      if (hum != null) entry.humidityPct = hum;

      if (entry.z2mProp === 'state' && typeof data.state === 'string') {
        entry.device.state = data.state.toUpperCase() === 'ON' ? 'on' : 'off';
        if (bri != null && entry.device.kind === 'light') {
          entry.device.caps.brightness = true;
          entry.device.attrs.brightnessPct = Math.round((Math.min(254, Math.max(0, bri)) / 254) * 100);
        }
      } else if (entry.z2mProp === 'cover') {
        if (typeof data.state === 'string') {
          const st = data.state.toLowerCase();
          entry.device.state = st === 'open' || st === 'opening' ? 'open' : 'closed';
        }
        if (pos != null) {
          entry.device.caps.position = true;
          entry.device.attrs.position = Math.round(pos);
          entry.device.state = pos > 0 ? 'open' : 'closed';
        }
      } else if (entry.z2mProp === 'contact' && typeof data.contact === 'boolean') {
        // Zigbee2MQTT contact: true = closed, false = open
        entry.device.state = data.contact ? 'off' : 'on';
      } else if (entry.z2mProp && typeof data[entry.z2mProp] === 'boolean') {
        entry.device.state = data[entry.z2mProp] ? 'on' : 'off';
      } else if (entry.z2mProp === 'temperature' && temp != null) {
        entry.device.state = String(temp);
      } else if (entry.z2mProp === 'humidity' && hum != null) {
        entry.device.state = String(hum);
      }
    }
    notifyChange();
  };

  const handleZ2mAvailability = (friendly: string, payload: string) => {
    const ids = z2mByFriendly.get(friendly);
    if (!ids) return;
    let online = true;
    const trimmed = payload.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed) as { state?: string };
        online = parsed.state !== 'offline';
      } catch {
        /* ignore */
      }
    } else {
      online = trimmed.toLowerCase() !== 'offline';
    }
    for (const id of ids) {
      const entry = entries.get(id);
      if (!entry) continue;
      entry.device.available = online;
      if (!online) entry.device.state = 'unavailable';
    }
    notifyChange();
  };

  const handleHaDiscovery = (topic: string, payload: string) => {
    // homeassistant/<component>/[<node_id>/]<object_id>/config
    const parts = topic.split('/');
    if (parts.length < 4 || parts[parts.length - 1] !== 'config') return;
    const component = parts[1];
    if (!['switch', 'light', 'sensor', 'binary_sensor', 'cover'].includes(component)) return;
    const objectKey = parts.slice(2, -1).join('_');
    const entityId = `mqtt:ha:${component}_${slugify(objectKey)}`;

    if (!payload.trim()) {
      if (entries.delete(entityId)) notifyChange();
      return;
    }

    let cfg: Record<string, any>;
    try {
      cfg = JSON.parse(payload);
      if (!cfg || typeof cfg !== 'object') return;
    } catch {
      return;
    }

    const name = String(cfg.name || cfg.device?.name || objectKey).trim();
    const stateTopic = (cfg.state_topic ?? cfg.stat_t) as string | undefined;
    const commandTopic = (cfg.command_topic ?? cfg.cmd_t) as string | undefined;
    const availTopic = (cfg.availability_topic ?? cfg.avty_t) as string | undefined;
    const brightnessTopic = (cfg.brightness_command_topic ?? cfg.bri_cmd_t) as string | undefined;
    const positionTopic = (cfg.set_position_topic ?? cfg.set_pos_t) as string | undefined;
    const deviceClass = (cfg.device_class ?? cfg.dev_cla) as string | undefined;
    const unit = (cfg.unit_of_measurement ?? cfg.unit_of_meas) as string | undefined;
    const valueTemplate = (cfg.value_template ?? cfg.val_tpl) as string | undefined;

    let kind: Kind;
    if (component === 'light') kind = 'light';
    else if (component === 'switch') kind = 'appliance';
    else if (component === 'cover') kind = deviceClass === 'garage' || deviceClass === 'gate' ? 'garage' : 'blind';
    else kind = 'sensor';

    const existing = entries.get(entityId);
    const entry: MqttDeviceEntry = {
      sourceKind: 'ha_discovery',
      commandTopic,
      brightnessTopic,
      positionTopic,
      stateTopic,
      availabilityTopic: availTopic,
      payloadOn: String(cfg.payload_on ?? cfg.pl_on ?? 'ON'),
      payloadOff: String(cfg.payload_off ?? cfg.pl_off ?? 'OFF'),
      payloadOpen: String(cfg.payload_open ?? cfg.pl_open ?? 'OPEN'),
      payloadClose: String(cfg.payload_close ?? cfg.pl_cls ?? 'CLOSE'),
      payloadStop: String(cfg.payload_stop ?? cfg.pl_stop ?? 'STOP'),
      valueTemplate,
      powerW: existing?.powerW ?? null,
      energyKwh: existing?.energyKwh ?? null,
      temperatureC: existing?.temperatureC ?? null,
      device: {
        id: entityId,
        name,
        kind,
        zone: null,
        available: existing?.device.available ?? true,
        state: existing?.device.state ?? (kind === 'sensor' ? 'unknown' : 'off'),
        caps: {
          ...(kind === 'light' && brightnessTopic ? { brightness: true } : {}),
          ...(kind === 'blind' && positionTopic ? { position: true } : {}),
        },
        attrs: {
          source: 'mqtt',
          ...(deviceClass ? { deviceClass } : {}),
          ...(unit ? { icon: unit } : {}),
        },
        isNew: false,
      },
    };
    entries.set(entityId, entry);

    if (stateTopic) {
      let set = haByStateTopic.get(stateTopic);
      if (!set) {
        set = new Set();
        haByStateTopic.set(stateTopic, set);
      }
      set.add(entityId);
      if (!stateTopic.startsWith('zigbee2mqtt/') && !stateTopic.startsWith('homeassistant/')) {
        client.subscribe(stateTopic);
      }
    }
    if (availTopic) {
      let set = haByAvailTopic.get(availTopic);
      if (!set) {
        set = new Set();
        haByAvailTopic.set(availTopic, set);
      }
      set.add(entityId);
      if (!availTopic.startsWith('zigbee2mqtt/') && !availTopic.startsWith('homeassistant/')) {
        client.subscribe(availTopic);
      }
    }
    notifyChange();
  };

  const handleMessage = (topic: string, payload: string) => {
    // 1. Zigbee2MQTT
    if (topic === 'zigbee2mqtt/bridge/devices') {
      handleZ2mBridgeDevices(payload);
      return;
    }
    if (topic.startsWith('zigbee2mqtt/') && !topic.startsWith('zigbee2mqtt/bridge/')) {
      const rest = topic.slice('zigbee2mqtt/'.length);
      if (rest.endsWith('/availability')) {
        handleZ2mAvailability(rest.slice(0, -'/availability'.length), payload);
        return;
      }
      if (!rest.endsWith('/set') && !rest.endsWith('/get') && !rest.includes('/')) {
        handleZ2mState(rest, payload);
        return;
      }
    }

    // 2. Home Assistant MQTT Discovery config
    if (topic.startsWith('homeassistant/') && topic.endsWith('/config')) {
      handleHaDiscovery(topic, payload);
      return;
    }

    // 3. Home Assistant MQTT Discovery state/availability topics
    let updated = false;
    const stateIds = haByStateTopic.get(topic);
    if (stateIds) {
      for (const id of stateIds) {
        const entry = entries.get(id);
        if (!entry) continue;
        const val = extractJsonTemplate(payload, entry.valueTemplate).trim();
        const dc = entry.device.attrs.deviceClass;
        if (entry.device.kind === 'sensor' && (dc === 'power' || dc === 'temperature' || dc === 'battery')) {
          const n = toNum(val);
          if (n != null) {
            entry.device.state = String(n);
            if (dc === 'power') entry.powerW = n;
            if (dc === 'temperature') entry.temperatureC = n;
            if (dc === 'battery') entry.device.attrs.battery = Math.round(n);
          } else {
            entry.device.state = val;
          }
        } else if (entry.device.kind === 'blind' || entry.device.kind === 'garage') {
          const l = val.toLowerCase();
          entry.device.state = l === 'open' || l === 'opening' || l === '100' ? 'open' : 'closed';
        } else {
          const isOn = val === entry.payloadOn || val.toUpperCase() === 'ON' || val === '1' || val.toLowerCase() === 'true';
          entry.device.state = isOn ? 'on' : 'off';
        }
        entry.device.available = true;
        updated = true;
      }
    }

    const availIds = haByAvailTopic.get(topic);
    if (availIds) {
      const online = payload.trim().toLowerCase() !== 'offline';
      for (const id of availIds) {
        const entry = entries.get(id);
        if (!entry) continue;
        entry.device.available = online;
        if (!online) entry.device.state = 'unavailable';
        updated = true;
      }
    }
    if (updated) notifyChange();
  };

  client.onMessage(handleMessage);

  return {
    status: () => client.status(),
    start: () => client.start(),
    restart() {
      entries.clear();
      z2mByFriendly.clear();
      haByStateTopic.clear();
      haByAvailTopic.clear();
      client.restart();
    },
    stop() {
      client.stop();
    },
    onChange(cb) {
      changeListeners.add(cb);
      return () => changeListeners.delete(cb);
    },
    onStatus: (cb) => client.onStatus(cb),
    hasDevices: () => entries.size > 0,
    getDevices() {
      return [...entries.values()].map((e) => ({
        ...e.device,
        caps: { ...e.device.caps },
        attrs: { ...e.device.attrs },
      }));
    },
    getPowerConsumers() {
      const out: Array<{ id: string; name: string; zone: string | null; w: number }> = [];
      for (const e of entries.values()) {
        if (e.powerW != null && Number.isFinite(e.powerW) && e.powerW > 0 && e.powerW <= 50_000) {
          out.push({
            id: e.device.id,
            name: e.device.name,
            zone: e.device.zone ?? MQTT_DEFAULT_ZONE_NAME,
            w: Math.round(e.powerW),
          });
        }
      }
      return out.sort((a, b) => b.w - a.w).slice(0, 8);
    },
    getZoneTemperature() {
      for (const e of entries.values()) {
        if (e.temperatureC != null && Number.isFinite(e.temperatureC)) return e.temperatureC;
      }
      return null;
    },
    handleMessage,
    async executeAction(entityId: string, input: ActionInput) {
      const entry = entries.get(entityId);
      if (!entry) return { ok: false, status: 404, error: 'not_found' };
      const dev = entry.device;
      const a = input.action;
      const v = input.value;

      if (!entry.commandTopic) {
        return { ok: false, status: 403, error: 'not_allowed' };
      }

      if (dev.kind === 'garage' && input.confirm !== true) {
        return { ok: false, status: 400, error: 'confirm_required' };
      }

      let topic = entry.commandTopic;
      let payload: string;
      let label: string;
      let nextState = dev.state;

      if (dev.kind === 'light' || dev.kind === 'appliance') {
        if (a === 'on' || a === 'off' || a === 'toggle') {
          const wantOn = a === 'toggle' ? dev.state !== 'on' : a === 'on';
          nextState = wantOn ? 'on' : 'off';
          label = a === 'off' ? t('casa.action.off') : a === 'on' ? t('casa.action.on') : t('casa.action.toggle');
          if (entry.sourceKind === 'z2m') {
            payload = JSON.stringify({ state: a === 'toggle' ? 'TOGGLE' : wantOn ? 'ON' : 'OFF' });
          } else {
            payload = wantOn ? (entry.payloadOn ?? 'ON') : (entry.payloadOff ?? 'OFF');
          }
        } else if (a === 'brightness' && dev.kind === 'light') {
          if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) {
            return { ok: false, status: 400, error: 'bad_request' };
          }
          const pct = Math.round(v);
          nextState = pct > 0 ? 'on' : 'off';
          label = t('casa.action.brightness');
          if (entry.sourceKind === 'z2m') {
            payload = JSON.stringify({ state: pct > 0 ? 'ON' : 'OFF', brightness: Math.round((pct / 100) * 254) });
          } else if (entry.brightnessTopic) {
            topic = entry.brightnessTopic;
            payload = String(Math.round((pct / 100) * 255));
          } else {
            return { ok: false, status: 403, error: 'not_allowed' };
          }
        } else {
          return { ok: false, status: 403, error: 'not_allowed' };
        }
      } else if (dev.kind === 'blind' || dev.kind === 'garage') {
        if (a === 'open' || a === 'close' || a === 'stop') {
          label = a === 'open' ? t('casa.action.up') : a === 'close' ? t('casa.action.down') : t('casa.action.stop');
          nextState = a === 'open' ? 'open' : a === 'close' ? 'closed' : dev.state;
          if (entry.sourceKind === 'z2m') {
            payload = JSON.stringify({ state: a.toUpperCase() });
          } else {
            payload =
              a === 'open'
                ? (entry.payloadOpen ?? 'OPEN')
                : a === 'close'
                  ? (entry.payloadClose ?? 'CLOSE')
                  : (entry.payloadStop ?? 'STOP');
          }
        } else if (a === 'position' && dev.kind === 'blind') {
          if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) {
            return { ok: false, status: 400, error: 'bad_request' };
          }
          const pos = Math.round(v);
          label = t('casa.action.position');
          nextState = pos > 0 ? 'open' : 'closed';
          if (entry.sourceKind === 'z2m') {
            payload = JSON.stringify({ position: pos });
          } else if (entry.positionTopic) {
            topic = entry.positionTopic;
            payload = String(pos);
          } else {
            return { ok: false, status: 403, error: 'not_allowed' };
          }
        } else {
          return { ok: false, status: 403, error: 'not_allowed' };
        }
      } else {
        return { ok: false, status: 403, error: 'not_allowed' };
      }

      try {
        await client.publish(topic, payload);
        dev.state = nextState;
        if (a === 'brightness' && typeof v === 'number') dev.attrs.brightnessPct = Math.round(v);
        if (a === 'position' && typeof v === 'number') dev.attrs.position = Math.round(v);
        notifyChange();
        return { ok: true, label };
      } catch {
        return { ok: false, status: 502, error: 'mqtt_unavailable' };
      }
    },
  };
}
