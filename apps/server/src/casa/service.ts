import type { AppDeps } from '../app.js';
import { buildCatalog, type CasaState } from './catalog.js';
import { loadOverrides } from './overrides.js';
import { energyNow } from './energy-routes.js';
import { listOnvifCameras } from './onvif-store.js';
import { isCameraRecording } from './onvif-events.js';

export const emptyState = (): CasaState => ({ status: 'unset', floors: [], devices: {}, people: [], weather: null, quick: [] });

/** State of the home: Home Assistant catalog + native ONVIF cameras + admin settings. */
export function casaState(deps: Pick<AppDeps, 'db' | 'ha' | 'onvifMotion'>): CasaState {
  const haStatus = deps.ha ? deps.ha.status() : 'unset';
  const ov = loadOverrides(deps.db);
  const base =
    !deps.ha || haStatus === 'unset'
      ? emptyState()
      : buildCatalog(deps.ha.snapshot(), ov, haStatus);

  const onvifCams = listOnvifCameras(deps.db).filter((c) => c.enabled);
  if (onvifCams.length === 0) return base;

  const devices = { ...base.devices };
  const floors = base.floors.map((f) => ({
    ...f,
    zones: f.zones.map((z) => ({ ...z, devices: [...z.devices] })),
  }));
  const zoneById = new Map(floors.flatMap((f) => f.zones.map((z) => [z.id, z] as const)));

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

/** Publishes `casa.state` (debounced by 300 ms) after each Home Assistant change, if anyone is listening. */
export function startCasaRealtime(deps: Pick<AppDeps, 'db' | 'ha' | 'hub' | 'onvifMotion'>, debounceMs = 300): () => void {
  if (!deps.ha || !deps.hub) return () => undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (deps.hub!.hasSubscribers('casa.state')) deps.hub!.publish('casa.state', casaState(deps));
    }, debounceMs);
  };
  const off1 = deps.ha.onChange(schedule);
  const off2 = deps.ha.onStatus(schedule);
  return () => {
    off1();
    off2();
    if (timer) clearTimeout(timer);
  };
}

/** Publishes `casa.energy` every 5 s while anyone is listening. */
export function startEnergyPublisher(deps: Pick<AppDeps, 'db' | 'ha' | 'hub' | 'clock'>, everyMs = 5000): () => void {
  if (!deps.ha || !deps.hub) return () => undefined;
  const t = setInterval(() => {
    if (deps.hub!.hasSubscribers('casa.energy')) deps.hub!.publish('casa.energy', energyNow(deps));
  }, everyMs);
  t.unref?.();
  return () => clearInterval(t);
}
