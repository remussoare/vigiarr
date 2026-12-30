import type { AppDeps } from '../app.js';
import { buildCatalog, NO_FLOOR, type CasaState } from './catalog.js';
import { loadOverrides } from './overrides.js';
import { energyNow } from './energy-routes.js';
import { listOnvifCameras } from './onvif-store.js';
import { isCameraRecording } from './onvif-events.js';
import { MQTT_DEFAULT_ZONE_ID, MQTT_DEFAULT_ZONE_NAME } from './mqtt-bridge.js';

export const emptyState = (): CasaState => ({ status: 'unset', floors: [], devices: {}, people: [], weather: null, quick: [] });

/** State of the home: Home Assistant catalog + direct MQTT / Zigbee2MQTT devices + native ONVIF cameras + admin settings. */
export function casaState(deps: Pick<AppDeps, 'db' | 'ha' | 'onvifMotion' | 'mqtt'>): CasaState {
  const haStatus = deps.ha ? deps.ha.status() : 'unset';
  const ov = loadOverrides(deps.db);
  const base =
    !deps.ha || haStatus === 'unset'
      ? emptyState()
      : buildCatalog(deps.ha.snapshot(), ov, haStatus);

  const onvifCams = listOnvifCameras(deps.db).filter((c) => c.enabled);
  const mqttDevs = deps.mqtt ? deps.mqtt.getDevices() : [];
  if (onvifCams.length === 0 && mqttDevs.length === 0) return base;

  const devices = { ...base.devices };
  const floors = base.floors.map((f) => ({
    ...f,
    zones: f.zones.map((z) => ({ ...z, devices: [...z.devices] })),
  }));
  const zoneById = new Map(floors.flatMap((f) => f.zones.map((z) => [z.id, z] as const)));

  const ensureMqttZone = () => {
    let mz = zoneById.get(MQTT_DEFAULT_ZONE_ID);
    if (!mz) {
      mz = {
        id: MQTT_DEFAULT_ZONE_ID,
        name: MQTT_DEFAULT_ZONE_NAME,
        floor: NO_FLOOR,
        icon: 'hub',
        temp: deps.mqtt?.getZoneTemperature() ?? null,
        devices: [],
      };
      let floor = floors.find((f) => f.id === NO_FLOOR);
      if (!floor) {
        floor = { id: NO_FLOOR, name: 'Sin planta', outdoor: false, zones: [] };
        floors.push(floor);
      }
      floor.zones.push(mz);
      zoneById.set(mz.id, mz);
    }
    return mz;
  };

  for (const rawDev of mqttDevs) {
    // Do not collide with existing HA entity IDs
    if (devices[rawDev.id]) continue;
    const o = ov.entities[rawDev.id];
    if (o?.hidden === 1) continue;
    const targetZoneId = o?.zone && zoneById.has(o.zone) ? o.zone : MQTT_DEFAULT_ZONE_ID;
    const z = targetZoneId === MQTT_DEFAULT_ZONE_ID ? ensureMqttZone() : zoneById.get(targetZoneId)!;
    const dev = {
      ...rawDev,
      name: o?.name || rawDev.name,
      kind: o?.kind ?? rawDev.kind,
      zone: z.id,
      attrs: { ...rawDev.attrs, source: 'mqtt' as const },
    };
    devices[dev.id] = dev;
    if (!z.devices.includes(dev.id)) z.devices.push(dev.id);
  }

  for (const cam of onvifCams) {
    const linkedZone = cam.zone && zoneById.has(cam.zone) ? cam.zone : null;
    const motionActive = deps.onvifMotion?.isMotionActive(cam.id) ?? false;
    devices[cam.id] = {
      id: cam.id,
      name: cam.name,
      kind: 'camera',
      zone: linkedZone,
      available: true,
      state: motionActive ? 'on' : 'idle',
      caps: {},
      attrs: {
        deviceClass: 'motion',
        ptz: cam.ptzSupported,
        source: 'onvif',
        outdoor: cam.outdoor,
        motion: motionActive,
        motionKind: deps.onvifMotion?.motionKind(cam.id) ?? undefined,
        recording: isCameraRecording(cam.id),
      },
      isNew: false,
    };
    if (linkedZone) {
      const z = zoneById.get(linkedZone)!;
      if (!z.devices.includes(cam.id)) z.devices.push(cam.id);
    }
  }

  return {
    ...base,
    status: base.status === 'unset' ? 'connected' : base.status,
    floors,
    devices,
  };
}

/** Publishes `casa.state` (debounced by 300 ms) after each Home Assistant or MQTT change, if anyone is listening. */
export function startCasaRealtime(deps: Pick<AppDeps, 'db' | 'ha' | 'mqtt' | 'hub' | 'onvifMotion'>, debounceMs = 300): () => void {
  if ((!deps.ha && !deps.mqtt) || !deps.hub) return () => undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (deps.hub!.hasSubscribers('casa.state')) deps.hub!.publish('casa.state', casaState(deps));
    }, debounceMs);
  };
  const offs: Array<() => void> = [];
  if (deps.ha) {
    offs.push(deps.ha.onChange(schedule), deps.ha.onStatus(schedule));
  }
  if (deps.mqtt) {
    offs.push(deps.mqtt.onChange(schedule), deps.mqtt.onStatus(schedule));
  }
  return () => {
    for (const off of offs) off();
    if (timer) clearTimeout(timer);
  };
}

/** Publishes `casa.energy` every 5 s while anyone is listening. */
export function startEnergyPublisher(deps: Pick<AppDeps, 'db' | 'ha' | 'mqtt' | 'hub' | 'clock'>, everyMs = 5000): () => void {
  if ((!deps.ha && !deps.mqtt) || !deps.hub) return () => undefined;
  const t = setInterval(() => {
    if (deps.hub!.hasSubscribers('casa.energy')) deps.hub!.publish('casa.energy', energyNow(deps));
  }, everyMs);
  t.unref?.();
  return () => clearInterval(t);
}
