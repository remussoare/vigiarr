import { t } from '../i18n/index.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { logAudit } from '../audit/log.js';
import { buildCatalog, classify, KINDS, NO_FLOOR, zoneIcon } from '../casa/catalog.js';
import { addAll, loadOverrides, patchEntity, patchZone } from '../casa/overrides.js';
import { casaState } from '../casa/service.js';
import { detectEnergyMap, ENERGY_FIELDS, DEFAULT_KWH_PRICE } from '../casa/energy.js';
import { deleteOnvifCamera, getOnvifCamera, listOnvifCameras, upsertOnvifCamera } from '../casa/onvif-store.js';
import { discoverOnvifCameras, onvifReboot, probeOnvifCamera } from '../casa/onvif-client.js';
import { getSettings } from '../settings/store.js';

const Flag = z.union([z.literal(0), z.literal(1)]).nullable();
const EntityBody = z
  .object({
    name: z.string().trim().max(80).nullable(),
    kind: z.enum(KINDS as unknown as [string, ...string[]]).nullable(),
    zone: z.string().max(80).nullable(),
    hidden: Flag,
    sort: z.number().int().nullable(),
    added: z.boolean(),
  })
  .partial()
  .strict();
const ZoneBody = z
  .object({
    zoneId: z.string().max(80).nullable(),
    floor: z.string().max(100).nullable(),
    name: z.string().trim().max(60).nullable(),
    icon: z.string().max(40).nullable(),
    hidden: Flag,
    sort: z.number().int().nullable(),
  })
  .partial()
  .strict();

/** Domains that can be added to the home by hand from Settings (technical ones —update, button…— cannot). */
const ADDABLE = new Set(['light', 'switch', 'cover', 'climate', 'media_player', 'camera', 'binary_sensor', 'scene']);

export async function adminCasaRoutes(app: FastifyInstance, deps: AppDeps) {
  const clock = deps.clock ?? Date.now;

  /** All Home Assistant entities + direct MQTT / Zigbee2MQTT devices + native ONVIF cameras with their classification and the admin's settings. */
  app.get('/casa/devices', async () => {
    const ov = loadOverrides(deps.db);
    const mqttList = (deps.mqtt?.getDevices() ?? []).map((d) => {
      const o = ov.entities[d.id];
      return {
        id: d.id,
        found: true,
        name: o?.name || d.name,
        autoName: d.name,
        kind: o?.kind ?? d.kind,
        autoKind: d.kind,
        zone: o?.zone ?? 'mqtt_zigbee',
        zoneName: o?.zone ?? 'MQTT / Zigbee',
        autoVisible: true,
        visible: o?.hidden !== 1,
        hidden: o?.hidden ?? null,
        isNew: false,
        state: d.state,
      };
    });
    const onvifList = listOnvifCameras(deps.db)
      .filter((c) => c.enabled)
      .map((c) => ({
        id: c.id,
        found: true,
        name: c.name,
        autoName: c.name,
        kind: 'camera' as const,
        autoKind: 'camera' as const,
        zone: c.zone,
        zoneName: c.outdoor ? 'ONVIF · Exterior' : 'ONVIF',
        autoVisible: true,
        visible: true,
        hidden: null,
        isNew: false,
        state: 'idle',
      }));
    if (!deps.ha || deps.ha.status() === 'unset') {
      const combined = [...mqttList, ...onvifList];
      return { status: combined.length ? 'connected' : 'unset', devices: combined };
    }
    const snap = deps.ha.snapshot();
    const cat = buildCatalog(snap, ov, deps.ha.status());
    const zoneName = new Map(cat.floors.flatMap((f) => f.zones).map((z) => [z.id, z.name]));
    const areaName = new Map(snap.areas.map((a) => [a.area_id, a.name]));
    const cls = classify(snap);
    const list = [...cls.entries()]
      // Classified ones and, so they can be added by hand, those from domains Vigiarr can handle even if they have no automatic type.
      .filter(([id, c]) => c.kind !== null || ADDABLE.has(id.split('.')[0]))
      .map(([id, c]) => {
        const shown = cat.devices[id];
        return {
          id,
          found: true,
          name: ov.entities[id]?.name || c.name,
          autoName: c.name,
          kind: shown?.kind ?? ov.entities[id]?.kind ?? c.kind,
          autoKind: c.kind,
          zone: shown?.zone ?? null,
          zoneName: shown?.zone ? (zoneName.get(shown.zone) ?? areaName.get(shown.zone) ?? null) : c.zoneArea ? (areaName.get(c.zoneArea) ?? null) : null,
          autoVisible: c.visible,
          visible: !!shown,
          hidden: ov.entities[id]?.hidden ?? null,
          isNew: !!shown && shown.isNew,
          state: snap.states[id].state,
        };
      });
    const mqttIds = new Set(mqttList.map((m) => m.id));
    const orphans = Object.keys(ov.entities)
      .filter((id) => !snap.states[id] && !mqttIds.has(id))
      .map((id) => ({ id, found: false, name: ov.entities[id].name ?? id, kind: ov.entities[id].kind ?? null, visible: false, hidden: ov.entities[id].hidden ?? null, isNew: false, zone: ov.entities[id].zone ?? null, zoneName: null, state: t('casa.device.notFound') }));
    return { status: deps.ha.status(), devices: [...list, ...mqttList, ...orphans, ...onvifList] };
  });

  /** Home Assistant areas as Vigiarr zones. */
  app.get('/casa/zones', async () => {
    if (!deps.ha || deps.ha.status() === 'unset') return { floors: [], zones: [] };
    const snap = deps.ha.snapshot();
    const ov = loadOverrides(deps.db);
    const cat = buildCatalog(snap, ov, deps.ha.status());
    const shown = new Map(cat.floors.flatMap((f) => f.zones.map((z) => [z.id, z] as const)));
    const outdoor = new Set(ov.outdoor ?? []);
    return {
      /** Home Assistant floors (to pick each zone's one and mark the outdoor ones). */
      floors: snap.floors.map((f) => ({ id: f.floor_id, name: f.name, outdoor: outdoor.has(f.floor_id) })),
      zones: snap.areas.map((a) => {
        const o = ov.zones[a.area_id] ?? {};
        const z = shown.get(a.area_id);
        return {
          id: a.area_id,
          haName: a.name,
          name: o.name || a.name,
          floor: z?.floor ?? o.floor ?? a.floor_id ?? NO_FLOOR,
          mergedInto: o.zoneId && o.zoneId !== a.area_id ? o.zoneId : null,
          hidden: o.hidden === 1,
          icon: o.icon || zoneIcon(a.icon, a.name),
          devices: z?.devices.length ?? 0,
        };
      }),
    };
  });

  /** Home Assistant sensors to pick the energy ones from, and the default values. */
  app.get('/casa/sensors', async () => {
    if (!deps.ha || deps.ha.status() === 'unset') return { sensors: [], defaults: {}, fields: ENERGY_FIELDS, defaultPrice: DEFAULT_KWH_PRICE };
    const sensors = Object.values(deps.ha.snapshot().states)
      .filter((s) => s.entity_id.startsWith('sensor.') || s.entity_id.startsWith('binary_sensor.'))
      .map((s) => ({ id: s.entity_id, name: String(s.attributes.friendly_name ?? s.entity_id), unit: (s.attributes.unit_of_measurement as string | undefined) ?? null, deviceClass: (s.attributes.device_class as string | undefined) ?? null, state: s.state }))
      .sort((a, b) => a.id.localeCompare(b.id));
    return { sensors, defaults: detectEnergyMap(deps.ha.snapshot()), fields: ENERGY_FIELDS, defaultPrice: DEFAULT_KWH_PRICE };
  });

  app.patch('/casa/entity/:id', async (req, reply) => {
    const b = EntityBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid_body' });
    const { id } = req.params as { id: string };
    patchEntity(deps.db, id, b.data as Parameters<typeof patchEntity>[2], clock());
    logAudit(deps.db, { userId: req.user!.id, action: 'casa.entity', target: id, details: b.data }, clock);
    return { ok: true };
  });

  app.patch('/casa/zone/:areaId', async (req, reply) => {
    const b = ZoneBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid_body' });
    const { areaId } = req.params as { areaId: string };
    if (b.data.zoneId === areaId) b.data.zoneId = null;
    patchZone(deps.db, areaId, b.data);
    logAudit(deps.db, { userId: req.user!.id, action: 'casa.zone', target: areaId, details: b.data }, clock);
    return { ok: true };
  });

  app.post('/casa/entity/add-all-new', async (req) => {
    const ids = Object.values(casaState(deps).devices).filter((d) => d.isNew).map((d) => d.id);
    addAll(deps.db, ids, clock());
    logAudit(deps.db, { userId: req.user!.id, action: 'casa.entity', target: 'add-all-new', details: { count: ids.length } }, clock);
    return { added: ids.length };
  });

  // ---- Native ONVIF Cameras ----
  const OnvifProbeBody = z.object({
    host: z.string().trim().min(1).max(200),
    port: z.number().int().min(1).max(65535).default(80),
    username: z.string().max(120).default(''),
    password: z.string().max(256).default(''),
  });

  const SafeRtspUrl = z
    .string()
    .max(500)
    .refine(
      (v) => {
        if (!v.trim()) return true;
        try {
          const u = new URL(v.trim());
          return u.protocol === 'rtsp:' || u.protocol === 'rtsps:';
        } catch {
          return false;
        }
      },
      { message: 'rtsp_url_required' },
    )
    .nullable()
    .optional();

  const OnvifSaveBody = z.object({
    name: z.string().trim().min(1).max(80),
    host: z.string().trim().min(1).max(200),
    port: z.number().int().min(1).max(65535).default(80),
    username: z.string().max(120).default(''),
    password: z.string().max(256).optional(),
    zone: z.string().max(80).nullable().optional(),
    outdoor: z.boolean().default(false),
    enabled: z.boolean().default(true),
    manufacturer: z.string().max(120).nullable().optional(),
    model: z.string().max(120).nullable().optional(),
    profileToken: z.string().max(120).nullable().optional(),
    rtspMain: SafeRtspUrl,
    rtspSub: SafeRtspUrl,
    snapshotUri: z.string().max(500).nullable().optional(),
    ptzUri: z.string().max(500).nullable().optional(),
    ptzSupported: z.boolean().optional(),
    eventsUri: z.string().max(500).nullable().optional(),
    motionAlerts: z.boolean().optional(),
  });

  const publishCasa = () => {
    if (deps.hub?.hasSubscribers('casa.state')) {
      deps.hub.publish('casa.state', casaState(deps));
    }
  };

  app.get('/casa/onvif', async () => {
    const cameras = listOnvifCameras(deps.db).map((c) => ({
      ...c,
      motionStatus: deps.onvifMotion?.getStatus(c.id) ?? null,
    }));
    const go2rtcAvailable = deps.go2rtc ? await deps.go2rtc.isAvailable() : false;
    return { cameras, go2rtcAvailable };
  });

  app.post('/casa/onvif/discover', async (req) => {
    const body = (req.body ?? {}) as { subnets?: string };
    const raw = typeof body.subnets === 'string' ? body.subnets.trim() : '';
    const subnets: string[] = [];
    if (raw) {
      subnets.push(raw);
    } else {
      const lanHost = getSettings(deps.db).serverLanHost?.trim();
      const m = lanHost?.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/);
      if (m) subnets.push(`${m[1]}.${m[2]}.${m[3]}.0/24`);
    }
    const discovered = await discoverOnvifCameras({ timeoutMs: 3000, subnets });
    return { cameras: discovered };
  });

  app.post('/casa/onvif/probe', async (req, reply) => {
    const b = OnvifProbeBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid_body' });
    try {
      const info = await probeOnvifCamera(b.data, deps.onvifFetch);
      return { ok: true, ...info };
    } catch (err) {
      return reply.code(502).send({ error: 'onvif_probe_failed', detail: (err as Error).message });
    }
  });

  const sameCameraHost = (uri: string | null | undefined, host: string): boolean => {
    if (!uri) return true;
    try {
      const u = new URL(uri);
      return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname.toLowerCase() === host.toLowerCase();
    } catch {
      return false;
    }
  };

  app.post('/casa/onvif', async (req, reply) => {
    const b = OnvifSaveBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid_body' });
    let data = { ...b.data };
    if (
      !sameCameraHost(data.snapshotUri, data.host) ||
      !sameCameraHost(data.ptzUri, data.host) ||
      !sameCameraHost(data.eventsUri, data.host)
    ) {
      return reply.code(400).send({ error: 'invalid_body' });
    }
    if (!data.rtspMain) {
      try {
        const probed = await probeOnvifCamera(
          { host: data.host, port: data.port, username: data.username, password: data.password ?? '' },
          deps.onvifFetch,
        );
        data = { ...data, ...probed };
      } catch (err) {
        return reply.code(502).send({ error: 'onvif_probe_failed', detail: (err as Error).message });
      }
    }
    const cam = upsertOnvifCamera(deps.db, deps.config.secretKey, data, clock());
    const full = getOnvifCamera(deps.db, deps.config.secretKey, cam.id);
    if (full && deps.go2rtc) await deps.go2rtc.syncCamera(full);
    deps.onvifMotion?.sync();
    logAudit(deps.db, { userId: req.user!.id, action: 'casa.onvif.add', target: cam.id, details: { name: cam.name, host: cam.host } }, clock);
    publishCasa();
    return cam;
  });

  app.put('/casa/onvif/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = getOnvifCamera(deps.db, deps.config.secretKey, id);
    if (!existing) return reply.code(404).send({ error: 'not_found' });
    const b = OnvifSaveBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid_body' });
    let data = { ...b.data };
    if (
      !sameCameraHost(data.snapshotUri, data.host) ||
      !sameCameraHost(data.ptzUri, data.host) ||
      !sameCameraHost(data.eventsUri, data.host)
    ) {
      return reply.code(400).send({ error: 'invalid_body' });
    }
    const endpointChanged = data.host !== existing.host || data.port !== existing.port;
    if (endpointChanged && data.password === undefined) {
      // Never reuse stored camera password against a different host/port.
      data.password = '';
    }
    const hostChanged = endpointChanged || data.username !== existing.username || data.password !== undefined;
    if (hostChanged && !data.rtspMain) {
      try {
        const probed = await probeOnvifCamera(
          { host: data.host, port: data.port, username: data.username, password: data.password ?? (endpointChanged ? '' : existing.password) },
          deps.onvifFetch,
        );
        data = { ...data, ...probed };
      } catch {
        /* keep existing URIs if camera is temporarily offline */
      }
    }
    const cam = upsertOnvifCamera(deps.db, deps.config.secretKey, { ...data, id }, clock());
    const full = getOnvifCamera(deps.db, deps.config.secretKey, cam.id);
    if (full && deps.go2rtc) await deps.go2rtc.syncCamera(full);
    deps.onvifMotion?.sync();
    logAudit(deps.db, { userId: req.user!.id, action: 'casa.onvif.edit', target: cam.id, details: { name: cam.name, host: cam.host } }, clock);
    publishCasa();
    return cam;
  });

  app.post('/casa/onvif/:id/reboot', async (req, reply) => {
    const { id } = req.params as { id: string };
    const cam = getOnvifCamera(deps.db, deps.config.secretKey, id);
    if (!cam) return reply.code(404).send({ error: 'not_found' });
    try {
      const message = await onvifReboot(
        { host: cam.host, port: cam.port, username: cam.username, password: cam.password },
        deps.onvifFetch,
      );
      logAudit(deps.db, { userId: req.user!.id, action: 'casa.onvif.reboot', target: id, details: { name: cam.name } }, clock);
      return { ok: true, message };
    } catch (err) {
      return reply.code(502).send({ error: 'onvif_unavailable', detail: (err as Error).message });
    }
  });

  app.delete('/casa/onvif/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const removed = deleteOnvifCamera(deps.db, id);
    if (!removed) return reply.code(404).send({ error: 'not_found' });
    if (deps.go2rtc) await deps.go2rtc.removeCamera(id);
    deps.onvifMotion?.sync();
    logAudit(deps.db, { userId: req.user!.id, action: 'casa.onvif.delete', target: id }, clock);
    publishCasa();
    return { ok: true };
  });
}
