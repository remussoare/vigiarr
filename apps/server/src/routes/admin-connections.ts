import { chmodSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { SERVICES, THEMES, LANGUAGES, AI_PROVIDERS, ACTIVITY_CATEGORIES, WolDeviceSchema, type ServiceId } from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { getConnection, listConnections, recordProbe, saveConnection, deleteConnection } from '../connections/store.js';
import { probe } from '../connections/probes.js';
import { fetchProviderModels } from '../connections/models.js';
import { logAudit } from '../audit/log.js';
import { getSettings, saveSettings } from '../settings/store.js';
import { setLanguage } from '../i18n/index.js';
import { publishActivity } from '../server/activity/store.js';
import { invalidateNetworkCache, setDnsProtection } from '../server/network/dns-vpn.js';
import { deleteWolDevice, getWolDevice, listWolDevices, sendWakeOnLan, upsertWolDevice } from '../server/network/wol.js';

const Svc = z.object({ service: z.enum(SERVICES) });
const HttpUrl = z
  .string()
  .trim()
  .url()
  .refine((u) => /^https?:\/\//i.test(u), 'http(s)')
  .refine((u) => { const x = new URL(u); return !x.username && !x.password; }, 'sin credenciales en la URL');
const MqttUrl = z
  .string()
  .trim()
  .url()
  .refine((u) => /^mqtts?:\/\//i.test(u), 'mqtt(s)')
  .refine((u) => { const x = new URL(u); return !x.username && !x.password; }, 'sin credenciales en la URL');
const Body = z.object({ url: HttpUrl, apiKey: z.string().max(512).nullable().optional() });
const MqttBody = z.object({ url: MqttUrl, apiKey: z.string().max(512).nullable().optional() });
const TestBody = z.object({ url: z.union([HttpUrl, MqttUrl, z.literal('')]).optional(), apiKey: z.string().max(512).optional() }).optional();
const SettingsBody = z.object({
  language: z.enum(LANGUAGES).optional(),
  mediaServer: z.enum(['jellyfin', 'plex']).optional(),
  defaultTheme: z.enum(THEMES).optional(),
  // IP, name or IPv6 in brackets; without a port (each container's one is added).
  serverLanHost: z.string().trim().max(253).regex(/^$|^[a-zA-Z0-9.-]+$|^\[[0-9a-fA-F:]+\]$/).optional(),
  defaultMenu: z.enum(['abierto', 'plegado']).optional(),
  defaultContainersView: z.enum(['baldosas', 'tarjetas', 'filas']).optional(),
  autoPlayTrailers: z.boolean().optional(),
  trailerLanguage: z.enum(['es', 'en', 'all']).optional(),
  trailerProvider: z.enum(['auto', 'youtube', 'seerr']).optional(),
  discoverExcludedKeywords: z.string().max(1024).optional(),
  hideCalendar: z.boolean().optional(),
  hideDownloads: z.boolean().optional(),
  calendarShowPastDays: z.boolean().optional(),
  calendarPastDays: z.number().int().min(1).max(90).optional(),
  casaQuick: z.array(z.string().max(120)).max(4).optional(),
  casaOutdoor: z.array(z.string().max(100)).max(20).optional(),
  casaEnergy: z.record(z.string().max(40), z.string().max(200)).optional(),
  kwhPrice: z.number().min(0).max(10).optional(),
  kwhSellPrice: z.number().min(0).max(10).optional(),
  priceBuyEntity: z.string().trim().max(200).optional(),
  priceSellEntity: z.string().trim().max(200).optional(),
  casaRoomsView: z.enum(['tarjetas', 'tarjetas-2', 'baldosas', 'baldosas-v3']).optional(),
  casaRoomsCols: z.number().int().min(2).max(4).optional(),
  casaRoomsUniformSize: z.boolean().optional(),
  casaHomeTitle: z.string().max(80).optional(),
  weatherProvider: z.enum(['ha', 'open-meteo']).optional(),
  weatherLocation: z
    .object({
      name: z.string().trim().min(1).max(120),
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
      country: z.string().max(80).optional(),
      admin1: z.string().max(80).optional(),
    })
    .nullable()
    .optional(),
  casaHeaderLayout: z.enum(['actual', 'estado', 'sistema-arriba']).optional(),
  casaShowServerSummary: z.boolean().optional(),
  casaServerSummaryView: z.enum(['lateral', 'horizontal', 'oculto']).optional(),
  casaMediaView: z.enum(['horizontal', 'vertical', 'debajo-camaras', 'oculto']).optional(),
  casaMediaLimit: z.number().int().min(1).max(24).optional(),
  casaCamerasLimit: z.number().int().min(1).max(16).optional(),
  casaCameraOrder: z.array(z.string().max(160)).max(40).optional(),
  casaCameraLiveHome: z.boolean().optional(),
  casaCameraMobileLayout: z.enum(['grid', 'row']).optional(),
  onvifEventsRetentionDays: z.number().int().min(1).max(90).optional(),
  onvifEventsMaxCount: z.number().int().min(20).max(2000).optional(),
  onvifEventsRecordClip: z.boolean().optional(),
  activityFamily: z.array(z.enum(ACTIVITY_CATEGORIES)).max(ACTIVITY_CATEGORIES.length).optional(),
  aiProvider: z.enum(AI_PROVIDERS).optional(),
  aiModel: z.string().trim().max(100).optional(),
  deployWatchMinutes: z.number().int().min(1).max(60).optional(),
  deployAutoHours: z.number().int().min(1).max(168).optional(),
  dockerSweepMinutes: z.number().int().min(0).max(1440).optional(),
  dockerPruneHours: z.number().int().min(0).max(720).optional(),
  wolDevices: z.array(WolDeviceSchema).max(64).optional(),
});

import { detectServiceContainer } from '../server/docker/service-detector.js';
import { isHostMetricsAvailable } from '../server/glances/host-metrics.js';

type Conn = { url: string; apiKey: string | null };

/**
 * Form data not yet saved. The stored key is only reused with the stored URL:
 * it is never sent to a different URL.
 */
function withOverride(conn: Conn | undefined, body: { url?: string; apiKey?: string } | undefined): { conn: Conn | undefined; used: boolean } {
  const url = body?.url || undefined;
  const apiKey = body?.apiKey || undefined;
  if (!url && !apiKey) return { conn, used: false };
  const sameUrl = !url || (conn?.url ?? '').replace(/\/+$/, '') === url.replace(/\/+$/, '');
  return { conn: { url: url ?? conn?.url ?? '', apiKey: apiKey ?? (sameUrl ? (conn?.apiKey ?? null) : null) }, used: true };
}

export async function adminConnectionRoutes(app: FastifyInstance, deps: AppDeps) {
  const { db } = deps;
  const key = deps.config.secretKey;
  const clock = deps.clock ?? Date.now;
  const view = (s: ServiceId) => listConnections(db, key).find((c) => c.service === s)!;

  app.get('/server/backup', async (req, reply) => {
    const dateTag = new Date(clock()).toISOString().slice(0, 10);
    const tmpDir = mkdtempSync(join(tmpdir(), 'vigiarr-backup-'));
    try {
      try {
        chmodSync(tmpDir, 0o700);
      } catch {
        /* ignore */
      }
      const tmpFile = join(tmpDir, 'vigiarr-backup.db');
      await db.$client.backup(tmpFile);
      const buf = readFileSync(tmpFile);
      logAudit(db, { userId: req.user!.id, action: 'server.backup.download', target: 'vigiarr.db', details: { bytes: buf.length } }, clock);
      return reply
        .header('Content-Type', 'application/octet-stream')
        .header('Content-Disposition', `attachment; filename="vigiarr-backup-${dateTag}.db"`)
        .header('Cache-Control', 'no-store')
        .send(buf);
    } finally {
      try {
        rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  app.get('/connections', async () => {
    const conns = listConnections(db, key);
    const directHost = isHostMetricsAvailable(deps.config.hostRoot);
    const withDirect = (c: (typeof conns)[number]) =>
      c.service === 'glances' ? { ...c, hostMetricsActive: directHost } : c;
    if (!deps.docker) return conns.map(withDirect);
    try {
      const lanHost = getSettings(db).serverLanHost || 'localhost';
      const rawContainers = await deps.docker.listContainers().catch(() => []);
      return conns.map((c) => {
        const detected = detectServiceContainer(rawContainers, c.service, lanHost);
        return {
          ...withDirect(c),
          detectedUrl: detected?.url ?? null,
        };
      });
    } catch {
      return conns.map(withDirect);
    }
  });

  app.put('/connections/:service', async (req, reply) => {
    const s = Svc.safeParse(req.params);
    if (!s.success) return reply.code(400).send({ error: 'unknown_service' });
    const isDocker = s.data.service === 'docker';
    const isMqtt = s.data.service === 'mqtt';
    const b = isDocker
      ? { success: true as const, data: { url: 'unix:///var/run/docker.sock' } }
      : isMqtt
        ? MqttBody.safeParse(req.body)
        : Body.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid_body' });
    saveConnection(db, key, s.data.service, b.data);
    if (s.data.service === 'homeassistant') deps.ha?.restart();
    if (s.data.service === 'mqtt') deps.mqtt?.restart();
    if (['adguard', 'pihole', 'tailscale', 'wg_easy'].includes(s.data.service)) invalidateNetworkCache(db);
    logAudit(db, { userId: req.user!.id, action: 'connection.save', target: s.data.service, details: { url: b.data.url.split('?')[0], apiKeyChanged: 'apiKey' in b.data && b.data.apiKey !== undefined && b.data.apiKey !== '' } }, clock);
    return view(s.data.service);
  });

  app.delete('/connections/:service', async (req, reply) => {
    const s = Svc.safeParse(req.params);
    if (!s.success) return reply.code(400).send({ error: 'unknown_service' });
    deleteConnection(db, s.data.service);
    if (s.data.service === 'mqtt') deps.mqtt?.restart();
    if (['adguard', 'pihole', 'tailscale', 'wg_easy'].includes(s.data.service)) invalidateNetworkCache(db);
    const currentSettings = getSettings(db);
    if (currentSettings.aiProvider === s.data.service) {
      saveSettings(db, { aiProvider: 'auto', aiModel: '' });
    }
    logAudit(db, { userId: req.user!.id, action: 'connection.delete', target: s.data.service, details: {} }, clock);
    return view(s.data.service);
  });

  /** Reconnects to Home Assistant (quick action of the "Home Assistant not responding" alert). */
  app.post('/connections/homeassistant/reconnect', async (req, reply) => {
    if (!deps.ha) return reply.code(404).send({ error: 'not_configured' });
    deps.ha.restart();
    logAudit(db, { userId: req.user!.id, action: 'connection.reconnect', target: 'homeassistant' }, clock);
    return { ok: true };
  });

  app.post('/connections/:service/test', async (req, reply) => {
    const s = Svc.safeParse(req.params);
    if (!s.success) return reply.code(400).send({ error: 'unknown_service' });
    const tb = TestBody.safeParse(req.body);
    if (!tb.success) return reply.code(400).send({ error: 'invalid_body' });
    const bodyOverride = tb.data;
    let conn = getConnection(db, key, s.data.service);
    if ((!conn || !conn.url) && s.data.service !== 'docker' && deps.docker) {
      try {
        const lanHost = getSettings(db).serverLanHost || 'localhost';
        const rawContainers = await deps.docker.listContainers().catch(() => []);
        const detected = detectServiceContainer(rawContainers, s.data.service, lanHost);
        if (detected?.url) {
          conn = { url: detected.url, apiKey: conn?.apiKey ?? null };
        }
      } catch {}
    }
    const override = withOverride(conn, bodyOverride);
    conn = override.conn;
    if ((!conn || !conn.url) && s.data.service !== 'docker') return reply.code(404).send({ error: 'not_configured' });
    if (!conn) saveConnection(db, key, 'docker', { url: 'unix:///var/run/docker.sock' });
    const r = await probe(s.data.service, conn ?? { url: '', apiKey: null });
    // Testing unsaved data does not change the saved connection's state.
    if (!override.used) recordProbe(db, s.data.service, r, clock());
    return r;
  });

  app.all('/connections/:service/models', async (req, reply) => {
    const s = Svc.safeParse(req.params);
    if (!s.success) return reply.code(400).send({ error: 'unknown_service' });
    const tb = TestBody.safeParse(req.body);
    if (!tb.success) return reply.code(400).send({ error: 'invalid_body' });
    const bodyOverride = tb.data;
    let conn = getConnection(db, key, s.data.service);
    const override = withOverride(conn, bodyOverride);
    conn = override.conn;
    const r = await fetchProviderModels(s.data.service, conn ?? { url: '', apiKey: null });
    return r;
  });

  app.get('/settings', async () => getSettings(db));

  app.put('/settings', async (req, reply) => {
    const b = SettingsBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid_body' });
    const patch = { ...b.data } as typeof b.data & { aiModelFor?: string };
    const current = getSettings(db);
    // The model is chosen per provider: when changing provider without choosing a model, it goes back to automatic.
    if (patch.aiModel !== undefined) patch.aiModelFor = patch.aiProvider ?? current.aiProvider ?? 'auto';
    else if (patch.aiProvider !== undefined && patch.aiProvider !== current.aiProvider) {
      patch.aiModel = '';
      patch.aiModelFor = patch.aiProvider;
    }
    const next = saveSettings(db, patch);
    // The server language (notifications, alerts…) changes on save, without restarting.
    if (patch.language !== undefined) setLanguage(next.language);
    // What the family sees has changed: the already filtered feed is resent to them.
    if (patch.activityFamily !== undefined) publishActivity(deps);
    logAudit(db, { userId: req.user!.id, action: 'setting.save', target: 'settings', details: b.data }, clock);
    return next;
  });

  // ---- Home Network: DNS AdBlock control & Wake-on-LAN management (Admin only) ----
  const DnsProtectionBody = z.object({
    enabled: z.boolean(),
    pauseMinutes: z.number().int().min(1).max(1440).optional(),
  });
  app.post('/network/dns/protection', async (req, reply) => {
    const b = DnsProtectionBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid_body' });
    try {
      return await setDnsProtection(deps, b.data.enabled, b.data.pauseMinutes, {
        userId: req.user!.id,
        by: req.user!.username,
      });
    } catch (e) {
      const msg = (e as Error).message;
      if (msg === 'dns_not_configured') return reply.code(404).send({ error: 'not_configured' });
      return reply.code(502).send({ error: 'dns_error', detail: msg });
    }
  });

  const WolUpsertBody = z.object({
    id: z.string().trim().max(64).optional(),
    name: z.string().trim().min(1).max(80),
    mac: z.string().trim().regex(/^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i, 'invalid_mac'),
    broadcastIp: z.string().trim().max(64).optional(),
    port: z.number().int().min(1).max(65535).optional(),
    hostToCheck: z.string().trim().max(128).optional(),
  });

  app.get('/network/wol', async () => ({ devices: listWolDevices(db) }));

  app.post('/network/wol', async (req, reply) => {
    const b = WolUpsertBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid_body' });
    try {
      const dev = upsertWolDevice(db, b.data);
      logAudit(db, { userId: req.user!.id, action: 'network.wol.save', target: dev.id, details: { name: dev.name, mac: dev.mac } }, clock);
      return dev;
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });

  app.delete('/network/wol/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const removed = deleteWolDevice(db, id);
    if (!removed) return reply.code(404).send({ error: 'not_found' });
    logAudit(db, { userId: req.user!.id, action: 'network.wol.delete', target: id }, clock);
    return { ok: true };
  });

  app.post('/network/wol/:id/wake', async (req, reply) => {
    const { id } = req.params as { id: string };
    const dev = getWolDevice(db, id);
    if (!dev) return reply.code(404).send({ error: 'not_found' });
    try {
      const res = await sendWakeOnLan(dev.mac, dev.broadcastIp || '255.255.255.255', dev.port || 9);
      logAudit(db, { userId: req.user!.id, action: 'network.wol.wake', target: dev.id, details: { name: dev.name, mac: dev.mac } }, clock);
      return { ok: true, device: dev, ...res };
    } catch (e) {
      return reply.code(502).send({ error: 'wol_failed', detail: (e as Error).message });
    }
  });
}
