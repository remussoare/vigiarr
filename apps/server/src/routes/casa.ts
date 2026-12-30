import { createReadStream, statSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { makeGuards } from '../auth/guards.js';
import { t } from '../i18n/index.js';
import { logAudit } from '../audit/log.js';
import { resolveAction } from '../casa/actions.js';
import { casaState, emptyState } from '../casa/service.js';
import { DEFAULT_QUICK, normalizeQuick, QUICK_KINDS, type Device } from '../casa/catalog.js';
import { getSettings } from '../settings/store.js';
import { startActivityRun } from '../server/activity/store.js';
import { casaEnergyRoutes } from '../casa/energy-routes.js';
import { buildAuthenticatedRtsp, getOnvifCamera } from '../casa/onvif-store.js';
import {
  fetchOnvifSnapshot,
  onvifGetIrMode,
  onvifGetRecordings,
  onvifGetReplayUri,
  onvifPtzGetCapabilities,
  onvifPtzGetPresets,
  onvifPtzGotoHome,
  onvifPtzGotoPreset,
  onvifPtzMove,
  onvifPtzRemovePreset,
  onvifPtzSetHome,
  onvifPtzSetPreset,
  onvifPtzStop,
  onvifSetIrMode,
} from '../casa/onvif-client.js';
import { go2rtcStreamName } from '../casa/go2rtc.js';
import { clearAllOnvifEvents, deleteOnvifEvent, getOnvifEventRow, getOnvifEventsStorageBytes, listOnvifEvents, resolveEventAssetPath, toggleOnvifEventStar } from '../casa/onvif-events.js';
import { fetchOpenMeteoWeather, searchWeatherLocations } from '../casa/weather.js';
import { allowedCamerasOf, canAccessModule, filterCasaStateForUser, isCameraAllowed, isZoneAllowed } from '../auth/permissions.js';

const plain = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/** "Zone · Device · Action"; without repeating the zone if the device name already contains it. */
const casaTitle = (zone: string | undefined, device: string, label: string) =>
  `${zone && !plain(device).includes(plain(zone)) ? `${zone} · ` : ''}${device} · ${label}`;

const ActionBody = z.object({ entityId: z.string().max(200), action: z.string().max(40), value: z.unknown().optional(), confirm: z.boolean().optional() });

export async function casaRoutes(app: FastifyInstance, deps: AppDeps) {
  const clock = deps.clock ?? Date.now;
  const guards = makeGuards(deps.db, clock);
  app.addHook('preHandler', guards.requireAuth);
  app.addHook('preHandler', async (req, reply) => {
    if (!canAccessModule(req.user, 'casa')) return reply.code(403).send({ error: 'forbidden' });
  });

  /** Runs a Home Assistant call and records it in the audit log and in Activity. */
  async function run(req: { user?: { id: number; username: string } }, dev: Device, label: string, domain: string, service: string, data: Record<string, unknown>, details: Record<string, unknown>) {
    const zone = dev.zone ? casaState(deps).floors.flatMap((f) => f.zones).find((z) => z.id === dev.zone)?.name : undefined;
    const title = casaTitle(zone, dev.name, label);
    const h = startActivityRun(deps, { kind: 'casa', target: `casa:${dev.id}`, userId: req.user!.id, by: req.user!.username, details: { title, ...details } });
    h.step(label);
    try {
      await deps.ha!.callService(domain, service, data, dev.id);
      h.done();
    } catch (e) {
      h.fail(t('casa.ha.noResponse'), { error: (e as Error).message });
      throw e;
    }
  }

  app.get('/', async (req) => filterCasaStateForUser(casaState(deps), req.user));

  app.post('/action', async (req, reply) => {
    const b = ActionBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'bad_request' });
    const isMqtt = b.data.entityId.startsWith('mqtt:');
    if (isMqtt) {
      if (!deps.mqtt) return reply.code(503).send({ error: 'mqtt_unavailable' });
      const dev = casaState(deps).devices[b.data.entityId];
      if (!dev) return reply.code(403).send({ error: 'not_allowed' });
      if (!isZoneAllowed(req.user, dev.zone)) return reply.code(403).send({ error: 'forbidden' });
      const r = resolveAction(dev, b.data);
      if (!r.ok) return reply.code(r.status).send({ error: r.error });
      logAudit(deps.db, { userId: req.user!.id, action: 'casa.action', target: dev.id, details: { action: b.data.action, value: b.data.value ?? null } }, clock);
      const zone = dev.zone ? casaState(deps).floors.flatMap((f) => f.zones).find((z) => z.id === dev.zone)?.name : undefined;
      const title = casaTitle(zone, dev.name, r.label);
      const h = startActivityRun(deps, { kind: 'casa', target: `casa:${dev.id}`, userId: req.user!.id, by: req.user!.username, details: { title, action: b.data.action } });
      h.step(r.label);
      const exec = await deps.mqtt.executeAction(dev.id, b.data);
      if (!exec.ok) {
        h.fail(exec.error);
        return reply.code(exec.status).send({ error: exec.error });
      }
      h.done();
      return { ok: true };
    }
    if (!deps.ha) return reply.code(503).send({ error: 'ha_unavailable' });
    const dev = casaState(deps).devices[b.data.entityId];
    if (!dev) return reply.code(403).send({ error: 'not_allowed' });
    if (dev.kind === 'camera' ? !isCameraAllowed(req.user, dev.id) : !isZoneAllowed(req.user, dev.zone)) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    const r = resolveAction(dev, b.data);
    if (!r.ok) return reply.code(r.status).send({ error: r.error });
    logAudit(deps.db, { userId: req.user!.id, action: 'casa.action', target: dev.id, details: { action: b.data.action, value: b.data.value ?? null } }, clock);
    try {
      await run(req, dev, r.label, r.domain, r.service, r.data, { action: b.data.action });
    } catch {
      return reply.code(502).send({ error: 'ha_unavailable' });
    }
    return { ok: true };
  });

  /** Turns off the lights matching the filter; returns how many. It is recorded in Activity with the number of lights turned off. */
  async function lightsOff(req: { user?: { id: number; username: string } }, pick: (d: Device) => boolean, target: string, scope: string) {
    const lights = Object.values(casaState(deps).devices).filter((d) => d.kind === 'light' && d.state === 'on' && pick(d));
    logAudit(deps.db, { userId: req.user!.id, action: 'casa.action', target, details: { action: 'lights-off', count: lights.length } }, clock);
    const h = startActivityRun(deps, { kind: 'casa', target: `casa:${target}`, userId: req.user!.id, by: req.user!.username, details: { title: t('casa.lightsOff.title', { scope }) } });
    h.step(t('casa.lightsOff.step', { count: lights.length }));
    let failed = 0;
    await Promise.all(
      lights.map(async (d) => {
        if (d.id.startsWith('mqtt:') && deps.mqtt) {
          const res = await deps.mqtt.executeAction(d.id, { action: 'off' });
          if (!res.ok) failed++;
        } else if (deps.ha) {
          await deps.ha.callService(d.id.split('.')[0], 'turn_off', {}, d.id).catch(() => {
            failed++;
          });
        } else {
          failed++;
        }
      }),
    );
    const count = lights.length - failed;
    const title = t('casa.lightsOff.titleDone', { scope, result: t('casa.lightsOff.result', { count }) });
    if (failed && !count) h.fail(t('casa.ha.noResponse'), { title });
    else h.done({ title, count });
    return { count, failed };
  }

  app.post('/zone/:zoneId/off', async (req, reply) => {
    if (!deps.ha && !deps.mqtt?.hasDevices()) return reply.code(503).send({ error: 'ha_unavailable' });
    const { zoneId } = req.params as { zoneId: string };
    if (!isZoneAllowed(req.user, zoneId)) return reply.code(403).send({ error: 'forbidden' });
    const zone = casaState(deps).floors.flatMap((f) => f.zones).find((z) => z.id === zoneId);
    if (!zone) return reply.code(404).send({ error: 'not_found' });
    return lightsOff(req, (d) => zone.devices.includes(d.id), `zone:${zoneId}`, zone.name);
  });
  app.post('/floor/:floorId/off', async (req, reply) => {
    if (!deps.ha && !deps.mqtt?.hasDevices()) return reply.code(503).send({ error: 'ha_unavailable' });
    const { floorId } = req.params as { floorId: string };
    const floor = filterCasaStateForUser(casaState(deps), req.user).floors.find((f) => f.id === floorId);
    if (!floor) return reply.code(404).send({ error: 'not_found' });
    const ids = new Set(floor.zones.flatMap((z) => z.devices));
    return lightsOff(req, (d) => ids.has(d.id), `floor:${floorId}`, floor.name);
  });
  app.post('/lights/off', async (req, reply) => {
    if (!deps.ha && !deps.mqtt?.hasDevices()) return reply.code(503).send({ error: 'ha_unavailable' });
    return lightsOff(req, (d) => isZoneAllowed(req.user, d.zone), 'lights', t('casa.lightsOff.wholeHouse'));
  });

  app.post('/quick/:id', async (req, reply) => {
    if (!deps.ha && !deps.mqtt?.hasDevices()) return reply.code(503).send({ error: 'ha_unavailable' });
    const { id } = req.params as { id: string };
    const allowed = normalizeQuick(getSettings(deps.db).casaQuick ?? DEFAULT_QUICK);
    if (!allowed.includes(id)) return reply.code(403).send({ error: 'not_allowed' });
    if (id === 'lights-off') return lightsOff(req, () => true, 'quick:lights-off', t('casa.lightsOff.wholeHouse'));
    const state = casaState(deps);
    const d = state.devices[id];
    if (!d || !QUICK_KINDS.includes(d.kind)) return reply.code(404).send({ error: 'not_found' });
    // What the quick access does depends on the device type.
    const action =
      d.kind === 'garage' ? (d.state === 'closed' || d.state === 'closing' ? 'open' : 'close')
      : d.kind === 'scene' ? 'activate'
      : d.kind === 'blind' ? (d.state === 'closed' ? 'open' : 'close')
      : d.kind === 'media' ? (d.state === 'off' || d.state === 'standby' ? 'on' : 'off')
      : d.state === 'on' ? 'off' : 'on';
    const r = resolveAction(d, { action, confirm: (req.body as { confirm?: unknown } | undefined)?.confirm });
    if (!r.ok) return reply.code(r.status).send({ error: r.error });
    logAudit(deps.db, { userId: req.user!.id, action: 'casa.action', target: d.id, details: { action: r.label } }, clock);
    if (d.id.startsWith('mqtt:') && deps.mqtt) {
      const exec = await deps.mqtt.executeAction(d.id, { action, confirm: (req.body as { confirm?: unknown } | undefined)?.confirm });
      if (!exec.ok) return reply.code(exec.status).send({ error: exec.error });
      return { ok: true };
    }
    try {
      await run(req, d, r.label, r.domain, r.service, r.data, { action });
    } catch {
      return reply.code(502).send({ error: 'ha_unavailable' });
    }
    return { ok: true };
  });

  const PtzBody = z.object({
    action: z.enum(['move', 'stop', 'preset', 'set_preset', 'remove_preset', 'goto_home', 'set_home']),
    pan: z.number().min(-1).max(1).optional(),
    tilt: z.number().min(-1).max(1).optional(),
    zoom: z.number().min(-1).max(1).optional(),
    preset: z.string().max(120).optional(),
    name: z.string().trim().min(1).max(60).optional(),
  });

  const ImagingBody = z.object({
    irMode: z.enum(['AUTO', 'ON', 'OFF']),
  });

  app.get('/camera/:id/ptz/presets', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isCameraAllowed(req.user, id)) return reply.code(403).send({ error: 'forbidden' });
    if (!id.startsWith('onvif:')) return reply.code(404).send({ error: 'not_found' });
    const cam = getOnvifCamera(deps.db, deps.config.secretKey, id);
    if (!cam || !cam.enabled || !cam.ptzSupported || !cam.ptzUri || !cam.profileToken) {
      return reply.code(404).send({ error: 'ptz_unavailable' });
    }
    const target = { ptzUri: cam.ptzUri, profileToken: cam.profileToken, username: cam.username, password: cam.password };
    try {
      const [presets, caps] = await Promise.all([
        onvifPtzGetPresets(target, deps.onvifFetch).catch(() => []),
        onvifPtzGetCapabilities(target, deps.onvifFetch),
      ]);
      return {
        presets,
        zoomSupported: caps.zoomSupported,
      };
    } catch {
      return reply.code(502).send({ error: 'onvif_unavailable' });
    }
  });

  app.post('/camera/:id/ptz', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isCameraAllowed(req.user, id)) return reply.code(403).send({ error: 'forbidden' });
    if (!id.startsWith('onvif:')) return reply.code(404).send({ error: 'not_found' });
    const b = PtzBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid_body' });
    const cam = getOnvifCamera(deps.db, deps.config.secretKey, id);
    if (!cam || !cam.enabled || !cam.ptzSupported || !cam.ptzUri || !cam.profileToken) {
      return reply.code(404).send({ error: 'ptz_unavailable' });
    }
    const ptzTarget = { ptzUri: cam.ptzUri, profileToken: cam.profileToken, username: cam.username, password: cam.password };
    try {
      if (b.data.action === 'move') {
        await onvifPtzMove(ptzTarget, { pan: b.data.pan, tilt: b.data.tilt, zoom: b.data.zoom }, deps.onvifFetch);
      } else if (b.data.action === 'stop') {
        await onvifPtzStop(ptzTarget, deps.onvifFetch);
      } else if (b.data.action === 'preset' && b.data.preset) {
        await onvifPtzGotoPreset(ptzTarget, b.data.preset, deps.onvifFetch);
      } else if (b.data.action === 'set_preset' && b.data.name) {
        const token = await onvifPtzSetPreset(ptzTarget, b.data.name, deps.onvifFetch);
        return { ok: true, token };
      } else if (b.data.action === 'remove_preset' && b.data.preset) {
        await onvifPtzRemovePreset(ptzTarget, b.data.preset, deps.onvifFetch);
      } else if (b.data.action === 'goto_home') {
        await onvifPtzGotoHome(ptzTarget, deps.onvifFetch);
      } else if (b.data.action === 'set_home') {
        const token = await onvifPtzSetHome(ptzTarget, deps.onvifFetch);
        return { ok: true, token };
      }
      return { ok: true };
    } catch (err) {
      return reply.code(502).send({ error: 'onvif_unavailable', detail: (err as Error).message });
    }
  });

  // ---- Local ONVIF Event History (photos + 15s MP4 clips) ----
  app.get('/camera-events', async (req) => {
    const q = req.query as { cameraId?: string; kind?: string; limit?: string };
    const limit = q.limit ? Number(q.limit) : 60;
    const allowedCams = allowedCamerasOf(req.user);
    if (q.cameraId && allowedCams && !allowedCams.has(q.cameraId)) {
      return { events: [], storageBytes: 0 };
    }
    const events = listOnvifEvents(deps.db, {
      cameraId: q.cameraId || undefined,
      kind: q.kind || undefined,
      limit: Number.isFinite(limit) ? limit : 60,
    }).filter((ev) => !allowedCams || allowedCams.has(ev.cameraId));
    return {
      events,
      storageBytes: getOnvifEventsStorageBytes(deps.config.dataDir),
    };
  });

  app.delete('/camera-events', async (req, reply) => {
    if (req.user?.role !== 'admin') return reply.code(403).send({ error: 'forbidden' });
    const keepStarred = (req.query as { includeStarred?: string }).includeStarred !== '1';
    const removed = clearAllOnvifEvents(deps.db, deps.config.dataDir, { keepStarred });
    logAudit(deps.db, { userId: req.user.id, action: 'casa.camera_events.clear', target: 'camera-events', details: { removed, keepStarred } }, clock);
    return { ok: true, removed };
  });

  const StarBody = z.object({ starred: z.boolean() });
  app.patch('/camera-events/:id/star', { preHandler: guards.requireAdmin }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isFinite(id)) return reply.code(400).send({ error: 'bad_request' });
    const parsed = StarBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
    const updated = toggleOnvifEventStar(deps.db, id, parsed.data.starred);
    if (!updated) return reply.code(404).send({ error: 'not_found' });
    logAudit(deps.db, { userId: req.user!.id, action: 'casa.camera_events.star', target: `event:${id}`, details: { starred: updated.starred } }, clock);
    return updated;
  });

  app.get('/camera-events/:id/photo', async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isFinite(id)) return reply.code(400).send({ error: 'bad_request' });
    const row = getOnvifEventRow(deps.db, id);
    if (row && !isCameraAllowed(req.user, row.cameraId)) return reply.code(403).send({ error: 'forbidden' });
    const file = row ? resolveEventAssetPath(deps.config.dataDir, row, 'photo') : null;
    if (!file) return reply.code(404).send({ error: 'not_found' });
    return reply
      .header('Cache-Control', 'private, max-age=3600')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .header('X-Content-Type-Options', 'nosniff')
      .type('image/jpeg')
      .send(createReadStream(file));
  });

  app.get('/camera-events/:id/clip', async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isFinite(id)) return reply.code(400).send({ error: 'bad_request' });
    const row = getOnvifEventRow(deps.db, id);
    if (row && !isCameraAllowed(req.user, row.cameraId)) return reply.code(403).send({ error: 'forbidden' });
    const file = row ? resolveEventAssetPath(deps.config.dataDir, row, 'clip') : null;
    if (!file) return reply.code(404).send({ error: 'not_found' });
    const size = statSync(file).size;
    const range = req.headers.range;
    if (range) {
      const m = range.match(/bytes=(\d+)-(\d*)/);
      if (m) {
        const start = Number(m[1]);
        const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
        if (start < size && end >= start) {
          return reply
            .code(206)
            .header('Content-Range', `bytes ${start}-${end}/${size}`)
            .header('Accept-Ranges', 'bytes')
            .header('Content-Length', String(end - start + 1))
            .type('video/mp4')
            .send(createReadStream(file, { start, end }));
        }
      }
    }
    return reply
      .header('Accept-Ranges', 'bytes')
      .header('Content-Length', String(size))
      .type('video/mp4')
      .send(createReadStream(file));
  });

  app.delete('/camera-events/:id', async (req, reply) => {
    if (req.user?.role !== 'admin') return reply.code(403).send({ error: 'forbidden' });
    const id = Number((req.params as { id: string }).id);
    if (!Number.isFinite(id)) return reply.code(400).send({ error: 'bad_request' });
    const removed = deleteOnvifEvent(deps.db, deps.config.dataDir, id);
    if (!removed) return reply.code(404).send({ error: 'not_found' });
    return { ok: true };
  });

  app.get('/camera/:id/imaging', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isCameraAllowed(req.user, id)) return reply.code(403).send({ error: 'forbidden' });
    if (!id.startsWith('onvif:')) return reply.code(404).send({ error: 'not_found' });
    const cam = getOnvifCamera(deps.db, deps.config.secretKey, id);
    if (!cam || !cam.enabled) return reply.code(404).send({ error: 'not_found' });
    const info = await onvifGetIrMode(
      { host: cam.host, port: cam.port, username: cam.username, password: cam.password },
      deps.onvifFetch,
    );
    return { supported: info.supported, irMode: info.mode };
  });

  app.post('/camera/:id/imaging', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isCameraAllowed(req.user, id)) return reply.code(403).send({ error: 'forbidden' });
    if (!id.startsWith('onvif:')) return reply.code(404).send({ error: 'not_found' });
    const b = ImagingBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid_body' });
    const cam = getOnvifCamera(deps.db, deps.config.secretKey, id);
    if (!cam || !cam.enabled) return reply.code(404).send({ error: 'not_found' });
    try {
      await onvifSetIrMode(
        { host: cam.host, port: cam.port, username: cam.username, password: cam.password },
        b.data.irMode,
        deps.onvifFetch,
      );
      return { ok: true, irMode: b.data.irMode };
    } catch {
      return reply.code(502).send({ error: 'onvif_unavailable' });
    }
  });

  app.get('/camera/:id/recordings', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isCameraAllowed(req.user, id)) return reply.code(403).send({ error: 'forbidden' });
    const q = req.query as { from?: string; until?: string };
    if (!id.startsWith('onvif:')) return reply.code(404).send({ error: 'not_found' });
    const cam = getOnvifCamera(deps.db, deps.config.secretKey, id);
    if (!cam || !cam.enabled) return reply.code(404).send({ error: 'not_found' });
    const res = await onvifGetRecordings(
      { host: cam.host, port: cam.port, username: cam.username, password: cam.password },
      { fromIso: q.from, untilIso: q.until },
      deps.onvifFetch,
    );
    return res;
  });

  app.get('/camera/:id/recordings/stream', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isCameraAllowed(req.user, id)) return reply.code(403).send({ error: 'forbidden' });
    const q = req.query as { token?: string; start?: string; end?: string };
    if (!id.startsWith('onvif:') || !q.token) return reply.code(400).send({ error: 'bad_request' });
    const cam = getOnvifCamera(deps.db, deps.config.secretKey, id);
    if (!cam || !cam.enabled) return reply.code(404).send({ error: 'not_found' });
    if (!deps.go2rtc) return reply.code(501).send({ error: 'stream_not_supported' });

    const ac = new AbortController();
    const abort = () => {
      if (!ac.signal.aborted) ac.abort();
    };
    req.raw.once('close', abort);
    reply.raw.once('close', abort);

    try {
      let replayUri = await onvifGetReplayUri(
        { host: cam.host, port: cam.port, username: cam.username, password: cam.password },
        q.token,
        deps.onvifFetch,
      );
      if (q.start) {
        const sep = replayUri.includes('?') ? '&' : '?';
        replayUri += `${sep}starttime=${encodeURIComponent(q.start)}${q.end ? `&endtime=${encodeURIComponent(q.end)}` : ''}`;
      }
      const authUri = buildAuthenticatedRtsp(replayUri, cam.username, cam.password);
      const streamName = `${go2rtcStreamName(id, false)}_replay`;
      await deps.go2rtc.registerStream(streamName, authUri);
      const { contentType, stream } = await deps.go2rtc.openStream(streamName, 'mp4', ac.signal);
      if (ac.signal.aborted) {
        if ('destroy' in stream && typeof stream.destroy === 'function') stream.destroy();
        return reply;
      }
      ac.signal.addEventListener(
        'abort',
        () => {
          if ('destroy' in stream && typeof stream.destroy === 'function') stream.destroy();
        },
        { once: true },
      );
      return reply
        .header('Cache-Control', 'no-store, no-cache, must-revalidate')
        .header('X-Accel-Buffering', 'no')
        .type(contentType)
        .send(stream);
    } catch {
      if (ac.signal.aborted) return reply;
      return reply.code(502).send({ error: 'replay_unavailable' });
    }
  });

  app.get('/camera/:id/mp4', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isCameraAllowed(req.user, id)) return reply.code(403).send({ error: 'forbidden' });
    const q = req.query as { sub?: string };
    if (!id.startsWith('onvif:')) return reply.code(404).send({ error: 'not_found' });
    const cam = getOnvifCamera(deps.db, deps.config.secretKey, id);
    if (!cam || !cam.enabled || !cam.rtspMain) return reply.code(404).send({ error: 'not_found' });
    if (!deps.go2rtc) return reply.code(501).send({ error: 'stream_not_supported' });

    const ac = new AbortController();
    const abort = () => {
      if (!ac.signal.aborted) ac.abort();
    };
    req.raw.once('close', abort);
    reply.raw.once('close', abort);

    try {
      await deps.go2rtc.ensureCameraSynced(cam);
      const useSub = q.sub === '1' && Boolean(cam.rtspSub);
      const { contentType, stream } = await deps.go2rtc.openStream(go2rtcStreamName(id, useSub), 'mp4', ac.signal);
      if (ac.signal.aborted) {
        if ('destroy' in stream && typeof stream.destroy === 'function') stream.destroy();
        return reply;
      }
      ac.signal.addEventListener(
        'abort',
        () => {
          if ('destroy' in stream && typeof stream.destroy === 'function') stream.destroy();
        },
        { once: true },
      );
      return reply
        .header('Cache-Control', 'no-store, no-cache, must-revalidate')
        .header('Pragma', 'no-cache')
        .header('X-Accel-Buffering', 'no')
        .type(contentType)
        .send(stream);
    } catch {
      if (ac.signal.aborted) return reply;
      return reply.code(502).send({ error: 'stream_unavailable' });
    }
  });

  app.get('/camera/:id/stream', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isCameraAllowed(req.user, id)) return reply.code(403).send({ error: 'forbidden' });
    const q = req.query as { sub?: string };
    if (id.startsWith('onvif:')) {
      const cam = getOnvifCamera(deps.db, deps.config.secretKey, id);
      if (!cam || !cam.enabled || !cam.rtspMain) return reply.code(404).send({ error: 'not_found' });
      if (!deps.go2rtc) return reply.code(501).send({ error: 'stream_not_supported' });

      const ac = new AbortController();
      const abort = () => {
        if (!ac.signal.aborted) ac.abort();
      };
      req.raw.once('close', abort);
      reply.raw.once('close', abort);

      try {
        await deps.go2rtc.ensureCameraSynced(cam);
        const useSub = q.sub === '1' && Boolean(cam.rtspSub);
        const { contentType, stream } = await deps.go2rtc.openStream(go2rtcStreamName(id, useSub), 'mjpeg', ac.signal);
        if (ac.signal.aborted) {
          if ('destroy' in stream && typeof stream.destroy === 'function') stream.destroy();
          return reply;
        }
        ac.signal.addEventListener(
          'abort',
          () => {
            if ('destroy' in stream && typeof stream.destroy === 'function') stream.destroy();
          },
          { once: true },
        );
        return reply
          .header('Cache-Control', 'no-store, no-cache, must-revalidate')
          .header('Pragma', 'no-cache')
          .header('X-Accel-Buffering', 'no')
          .type(contentType)
          .send(stream);
      } catch {
        if (ac.signal.aborted) return reply;
        return reply.code(502).send({ error: 'stream_unavailable' });
      }
    }

    const dev = deps.ha ? casaState(deps).devices[id] : undefined;
    if (!dev || dev.kind !== 'camera') return reply.code(404).send({ error: 'not_found' });
    if (!deps.ha?.cameraStream) return reply.code(501).send({ error: 'stream_not_supported' });

    const ac = new AbortController();
    const abort = () => {
      if (!ac.signal.aborted) ac.abort();
    };
    req.raw.once('close', abort);
    reply.raw.once('close', abort);

    try {
      const { contentType, stream } = await deps.ha.cameraStream(id, ac.signal);
      if (ac.signal.aborted) {
        if ('destroy' in stream && typeof stream.destroy === 'function') stream.destroy();
        return reply;
      }
      ac.signal.addEventListener(
        'abort',
        () => {
          if ('destroy' in stream && typeof stream.destroy === 'function') stream.destroy();
        },
        { once: true },
      );
      return reply
        .header('Cache-Control', 'no-store, no-cache, must-revalidate')
        .header('Pragma', 'no-cache')
        .header('X-Accel-Buffering', 'no')
        .type(contentType)
        .send(stream);
    } catch {
      if (ac.signal.aborted) return reply;
      return reply.code(502).send({ error: 'ha_unavailable' });
    }
  });

  const snapshotCache = new Map<string, { at: number; body: Buffer; contentType: string }>();
  const snapshotInFlight = new Map<string, Promise<{ body: Buffer; contentType: string } | null>>();
  const SNAPSHOT_TTL_MS = 2500;

  app.get('/camera/:file', async (req, reply) => {
    const { file } = req.params as { file: string };
    const id = file.replace(/\.jpg$/i, '');
    if (!isCameraAllowed(req.user, id)) return reply.code(403).send({ error: 'forbidden' });
    if (id.startsWith('onvif:')) {
      const cam = getOnvifCamera(deps.db, deps.config.secretKey, id);
      if (!cam || !cam.enabled) return reply.code(404).send({ error: 'not_found' });
      const now = clock();
      const cached = snapshotCache.get(id);
      if (cached && now - cached.at < SNAPSHOT_TTL_MS) {
        return reply
          .header('Cache-Control', 'no-store')
          .header('Content-Security-Policy', "default-src 'none'; sandbox")
          .header('X-Content-Type-Options', 'nosniff')
          .type(cached.contentType)
          .send(cached.body);
      }
      let p = snapshotInFlight.get(id);
      if (!p) {
        p = (async () => {
          if (cam.snapshotUri) {
            try {
              const img = await fetchOnvifSnapshot(cam.snapshotUri, cam.username, cam.password, deps.onvifFetch);
              const safeType = /^image\/(jpeg|jpg|png|webp|gif)$/i.test(img.contentType.split(';')[0].trim())
                ? img.contentType
                : 'image/jpeg';
              return { body: img.body, contentType: safeType };
            } catch {
              /* fall through to go2rtc frame */
            }
          }
          if (deps.go2rtc && cam.rtspMain) {
            try {
              await deps.go2rtc.ensureCameraSynced(cam);
              const img = await deps.go2rtc.fetchFrame(go2rtcStreamName(id, Boolean(cam.rtspSub)));
              return { body: img.body, contentType: 'image/jpeg' };
            } catch {
              return null;
            }
          }
          return null;
        })().finally(() => snapshotInFlight.delete(id));
        snapshotInFlight.set(id, p);
      }
      const img = await p;
      if (!img) return reply.code(502).send({ error: 'onvif_unavailable' });
      if (snapshotCache.size > 32) snapshotCache.clear();
      snapshotCache.set(id, { at: clock(), body: img.body, contentType: img.contentType });
      return reply
        .header('Cache-Control', 'no-store')
        .header('Content-Security-Policy', "default-src 'none'; sandbox")
        .header('X-Content-Type-Options', 'nosniff')
        .type(img.contentType)
        .send(img.body);
    }

    const dev = deps.ha ? casaState(deps).devices[id] : undefined;
    if (!dev || dev.kind !== 'camera') return reply.code(404).send({ error: 'not_found' });
    try {
      const img = await deps.ha!.cameraSnapshot(id);
      const safeType = /^image\/(jpeg|jpg|png|webp|gif)$/i.test(img.contentType.split(';')[0].trim())
        ? img.contentType
        : 'image/jpeg';
      return reply
        .header('Cache-Control', 'no-store')
        .header('Content-Security-Policy', "default-src 'none'; sandbox")
        .header('X-Content-Type-Options', 'nosniff')
        .type(safeType)
        .send(img.body);
    } catch {
      return reply.code(502).send({ error: 'ha_unavailable' });
    }
  });


  app.get('/weather', async (_req, reply) => {
    const s = getSettings(deps.db);
    if (s.weatherProvider === 'open-meteo' && s.weatherLocation) {
      try {
        const data = await fetchOpenMeteoWeather(s.weatherLocation, { now: clock() });
        return { weather: data };
      } catch {
        return reply.code(502).send({ error: 'weather_unavailable' });
      }
    }
    const haW = casaState(deps).weather;
    return { weather: haW ? { ...haW, provider: 'ha' as const } : null };
  });

  app.get('/weather/search', { preHandler: guards.requireAdmin }, async (req, reply) => {
    const q = String((req.query as { q?: string }).q ?? '').trim().slice(0, 120);
    if (q.length < 2) return { results: [] };
    try {
      const s = getSettings(deps.db);
      const results = await searchWeatherLocations(q, s.language === 'en' ? 'en' : 'es');
      return { results };
    } catch {
      return reply.code(502).send({ error: 'weather_search_unavailable' });
    }
  });

  await app.register(casaEnergyRoutes, { ...deps, prefix: '/energy' });
}
