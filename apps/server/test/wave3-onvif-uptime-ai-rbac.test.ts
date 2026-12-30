import net from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp } from './helpers.js';
import { ADMIN_PASS, FAMILY_PASS, loginCookie } from './auth-helpers.js';
import { createFakeHa } from '../src/casa/fake-ha.js';
import fixture from './fixtures/ha-2026-10-16.json' with { type: 'json' };
import { applyDemoCasaSettings } from '../src/casa/demo-settings.js';
import { upsertOnvifCamera, listOnvifCameras } from '../src/casa/onvif-store.js';
import {
  clearAllOnvifEvents,
  listOnvifEvents,
  pruneOldOnvifEvents,
  toggleOnvifEventStar,
} from '../src/casa/onvif-events.js';
import { onvifEvents, users } from '../src/db/schema.js';
import { takePhoto } from '../src/botones/photo.js';
import {
  checkMonitorNow,
  createUptimeMonitor,
  isBlockedMonitorTarget,
  listUptimeMonitors,
  probeMonitor,
} from '../src/server/uptime/monitor.js';
import { registerGroup } from '../src/botones/store.js';
import { pressButton } from '../src/botones/press.js';
import { runRuleAction } from '../src/rules/actions.js';
import { evaluateRules } from '../src/rules/evaluator.js';
import { listRuleRuns, saveRule } from '../src/rules/store.js';
import { createUser } from '../src/users/repo.js';
import { saveSettings } from '../src/settings/store.js';
import { computeDay, detectEnergyMap, resolveBuyPrice, resolveSellPrice } from '../src/casa/energy.js';
import { FakeDocker } from '../src/server/docker/fake.js';

describe('Wave 3: A4 ONVIF Rules, takePhoto & Starred Clips', () => {
  it('takePhoto captures snapshot from onvif:* camera (snapshotUri & go2rtc fallback)', async () => {
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    const onvifFetch: typeof fetch = async () =>
      new Response(jpegBytes, { status: 200, headers: { 'content-type': 'image/jpeg' } });
    const { app, deps } = await makeApp({ onvifFetch });
    try {
      const cam = upsertOnvifCamera(deps.db, deps.config.secretKey, {
        name: 'Entrada',
        host: '192.168.1.90',
        snapshotUri: 'http://192.168.1.90/snap.jpg',
        enabled: true,
      });

      const photo = await takePhoto(deps, cam.id);
      expect(photo).not.toBeNull();
      expect(photo?.contentType).toContain('image/jpeg');
      expect(photo?.body.equals(jpegBytes)).toBe(true);

      // Fallback via go2rtc when snapshotUri fails
      const failFetch: typeof fetch = async () => new Response('err', { status: 500 });
      const go2rtcBytes = Buffer.from([0xff, 0xd8, 9, 8, 7]);
      const photo2 = await takePhoto(
        {
          ...deps,
          onvifFetch: failFetch,
          go2rtc: {
            ensureCameraSynced: async () => undefined,
            fetchFrame: async () => ({ body: go2rtcBytes, contentType: 'image/jpeg' }),
          } as never,
        },
        upsertOnvifCamera(deps.db, deps.config.secretKey, {
          name: 'Jardín',
          host: '192.168.1.91',
          rtspMain: 'rtsp://192.168.1.91/stream1',
          enabled: true,
        }).id,
      );
      expect(photo2?.body.equals(go2rtcBytes)).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('excludes starred ONVIF events from pruneOldOnvifEvents and clearAllOnvifEvents', async () => {
    const { app, deps } = await makeApp();
    try {
      const oldTs = Date.now() - 30 * 24 * 60 * 60 * 1000;
      const e1 = deps.db
        .insert(onvifEvents)
        .values({ cameraId: 'onvif:cam1', cameraName: 'Cam 1', kind: 'person', createdAt: oldTs, starred: false })
        .returning()
        .get();
      const e2 = deps.db
        .insert(onvifEvents)
        .values({ cameraId: 'onvif:cam1', cameraName: 'Cam 1', kind: 'person', createdAt: oldTs, starred: false })
        .returning()
        .get();

      const starred = toggleOnvifEventStar(deps.db, e2.id, true);
      expect(starred?.starred).toBe(true);

      pruneOldOnvifEvents(deps.db, deps.config.dataDir, Date.now());
      const afterPrune = listOnvifEvents(deps.db);
      expect(afterPrune.map((e) => e.id)).toEqual([e2.id]);
      expect(afterPrune.some((e) => e.id === e1.id)).toBe(false);

      // Add a fresh unstarred event and clearAll (default keepStarred=true)
      deps.db
        .insert(onvifEvents)
        .values({ cameraId: 'onvif:cam1', cameraName: 'Cam 1', kind: 'motion', createdAt: Date.now(), starred: false })
        .run();
      const removed = clearAllOnvifEvents(deps.db, deps.config.dataDir);
      expect(removed).toBe(1);
      expect(listOnvifEvents(deps.db).map((e) => e.id)).toEqual([e2.id]);
    } finally {
      await app.close();
    }
  });

  it('evaluates camera_detection rule trigger and records rule_runs history', async () => {
    let now = 1_790_000_000_000;
    const { app, deps } = await makeApp({ clock: () => now });
    try {
      const cam = upsertOnvifCamera(deps.db, deps.config.secretKey, {
        name: 'Porche',
        host: '192.168.1.95',
        enabled: true,
      });

      saveRule(deps.db, {
        id: 'rule-cam-det',
        name: 'Persona en porche',
        description: '',
        category: 'seguridad',
        enabled: true,
        cooldownMinutes: 0,
        triggers: [{ domain: 'casa', event: 'camera_detection', entityId: cam.id, detectionKind: 'person' }],
        conditions: [],
        actions: [{ type: 'alert', alert: { level: 'grave', title: 'Persona en {{camera}}', detail: 'Tipo: {{kind}}' } }],
        triggerCount: 0,
        createdAt: now,
        updatedAt: now,
      });

      // Prime baseline (no motion)
      await evaluateRules(deps);
      expect(listRuleRuns(deps.db, 'rule-cam-det')).toHaveLength(0);

      // Vehicle should not match detectionKind='person'
      now += 5_000;
      deps.onvifMotion!.setMotion(cam.id, true, 'vehicle');
      await evaluateRules(deps);
      expect(listRuleRuns(deps.db, 'rule-cam-det')).toHaveLength(0);

      // Person should fire rule & log run
      now += 5_000;
      deps.onvifMotion!.setMotion(cam.id, true, 'person');
      const alerts = await evaluateRules(deps);
      expect(alerts.some((a) => a.title === 'Persona en Porche' && a.detail === 'Tipo: person')).toBe(true);
      const runs = listRuleRuns(deps.db, 'rule-cam-det');
      expect(runs).toHaveLength(1);
      expect(runs[0].status).toBe('ok');
    } finally {
      await app.close();
    }
  });
});

describe('Wave 3: A6 Uptime 2.0 (TCP, Keyword, Retries, Rollup 30d & SSRF)', () => {
  it('probes TCP socket with allowLan while keeping 169.254.169.254 and 127.0.0.1:1984 blocked', async () => {
    expect(isBlockedMonitorTarget('http://169.254.169.254/latest/meta-data', 'http', { allowLan: true })).not.toBeNull();
    expect(isBlockedMonitorTarget('http://127.0.0.1:1984/api/streams', 'http', { allowLan: true })).not.toBeNull();
    expect(isBlockedMonitorTarget('tcp://127.0.0.1:1984', 'tcp', { allowLan: true })).not.toBeNull();
    expect(isBlockedMonitorTarget('tcp://192.168.1.10:5432', 'tcp', { allowLan: false })).not.toBeNull();
    expect(isBlockedMonitorTarget('tcp://192.168.1.10:5432', 'tcp', { allowLan: true })).toBeNull();

    const server = net.createServer((sock) => sock.end());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as net.AddressInfo;
    try {
      const ok = await probeMonitor({ url: `tcp://127.0.0.1:${addr.port}`, kind: 'tcp', allowLan: true, timeoutMs: 2000 });
      expect(ok.ok).toBe(true);
      expect(ok.latencyMs).toBeGreaterThanOrEqual(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('checks expectedKeyword, enforces retriesBeforeDown (consecutiveFailures), and computes uptime30d', async () => {
    const { app, deps } = await makeApp();
    try {
      const base = Date.UTC(2026, 11, 20, 12, 0, 0);
      const mon = createUptimeMonitor(
        deps.db,
        {
          name: 'API',
          url: 'https://api.example.test/health',
          kind: 'http',
          expectedKeyword: '"status":"ok"',
          retriesBeforeDown: 2,
        },
        base,
      );

      const goodFetch: typeof fetch = async () => new Response('{"status":"ok"}', { status: 200 });
      const badKeywordFetch: typeof fetch = async () => new Response('{"status":"degraded"}', { status: 200 });

      // Check 1: UP
      const r1 = await checkMonitorNow(deps.db, mon.id, { fetchImpl: goodFetch, checkSsl: false, now: base });
      expect(r1?.ok).toBe(true);
      expect(listUptimeMonitors(deps.db, base)[0].lastStatus).toBe('up');

      // Check 2: Keyword missing -> consecutiveFailures=1 (< 2), still 'up'!
      const r2 = await checkMonitorNow(deps.db, mon.id, { fetchImpl: badKeywordFetch, checkSsl: false, now: base + 60_000 });
      expect(r2?.ok).toBe(false);
      expect(r2?.error).toBe('Keyword not found');
      let view = listUptimeMonitors(deps.db, base + 61_000)[0];
      expect(view.consecutiveFailures).toBe(1);
      expect(view.lastStatus).toBe('up');

      // Check 3: Fails again -> consecutiveFailures=2 (>= 2) -> now 'down'
      await checkMonitorNow(deps.db, mon.id, { fetchImpl: badKeywordFetch, checkSsl: false, now: base + 120_000 });
      view = listUptimeMonitors(deps.db, base + 121_000)[0];
      expect(view.consecutiveFailures).toBe(2);
      expect(view.lastStatus).toBe('down');
      // 1 up out of 3 checks -> 33.3%
      expect(view.uptime30d).toBe(33.3);
    } finally {
      await app.close();
    }
  });
});

describe('Wave 3: A7 Multi-module Buttons, delay/webhook Actions & AI Diagnose', () => {
  it('executes ButtonDo docker, camera_motion and media_torrents with audit log', async () => {
    const docker = new FakeDocker([{ id: 'c1', name: 'caddy', image: 'caddy:2', state: 'running' }]);
    const toggleAllDownloads = vi.fn(async () => ({ paused: true }));
    const { app, deps } = await makeApp({
      docker,
      mediaService: { toggleAllDownloads } as never,
    });
    try {
      const cam = upsertOnvifCamera(deps.db, deps.config.secretKey, {
        name: 'Salón',
        host: '192.168.1.70',
        outdoor: false,
        motionAlerts: false,
        enabled: true,
      });

      const now = Date.now();
      const [bDocker] = registerGroup(
        deps.db,
        now,
        { ruleId: 'r1', ruleName: 'Autoheal', channel: 'alert', alertId: 'a1', ttlMinutes: 10, meta: { text: '', log: [] } },
        [{ label: 'Reiniciar caddy', do: { kind: 'docker', container: 'caddy', op: 'restart' } }],
      );
      const resDocker = await pressButton(deps, bDocker.id, { name: 'admin', channel: 'alert', userId: 1 });
      expect(resDocker.kind).toBe('done');
      expect(docker.calls.some((c) => c.method === 'restart' && c.args[0] === 'c1')).toBe(true);

      const [bCam] = registerGroup(
        deps.db,
        now,
        { ruleId: 'r2', ruleName: 'Cam', channel: 'alert', alertId: 'a2', ttlMinutes: 10, meta: { text: '', log: [] } },
        [{ label: 'Armar interior', do: { kind: 'camera_motion', scope: 'indoor', enabled: true } }],
      );
      const resCam = await pressButton(deps, bCam.id, { name: 'admin', channel: 'alert', userId: 1 });
      expect(resCam.kind).toBe('done');
      expect(listOnvifCameras(deps.db).find((c) => c.id === cam.id)?.motionAlerts).toBe(true);

      const [bMedia] = registerGroup(
        deps.db,
        now,
        { ruleId: 'r3', ruleName: 'Media', channel: 'alert', alertId: 'a3', ttlMinutes: 10, meta: { text: '', log: [] } },
        [{ label: 'Pausar', do: { kind: 'media_torrents', pause: true } }],
      );
      const resMedia = await pressButton(deps, bMedia.id, { name: 'admin', channel: 'alert', userId: 1 });
      expect(resMedia.kind).toBe('done');
      expect(toggleAllDownloads).toHaveBeenCalledWith(true);
    } finally {
      await app.close();
    }
  });

  it('runs delay and webhook actions cleanly', async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    const notificationsFetch: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), method: init?.method, body: init?.body ? String(init.body) : undefined });
      return new Response('ok', { status: 200 });
    };
    const { app, deps } = await makeApp({ notificationsFetch });
    try {
      const t0 = Date.now();
      const okDelay = await runRuleAction(
        deps,
        { type: 'delay', seconds: 1 },
        { ruleId: 'r-del', ruleName: 'Delay', vars: {}, casa: null },
      );
      expect(okDelay).toBe(true);
      expect(Date.now() - t0).toBeGreaterThanOrEqual(900);

      const okHook = await runRuleAction(
        deps,
        { type: 'webhook', url: 'https://hooks.example.test/vigiarr', method: 'POST', body: '{"rule":"{{regla}}"}' },
        { ruleId: 'r-wh', ruleName: 'HookRule', vars: { regla: 'HookRule' }, casa: null },
      );
      expect(okHook).toBe(true);
      expect(calls).toHaveLength(1);
      expect(calls[0].body).toBe('{"rule":"HookRule"}');
    } finally {
      await app.close();
    }
  });
});

describe('Wave 3: A8 Granular Family RBAC & Dynamic Energy Tariffs', () => {
  it('enforces canControlDocker=false and allowedCameras restrictions for family users', async () => {
    const docker = new FakeDocker([{ id: 'c1', name: 'jellyfin', image: 'jellyfin/jellyfin', state: 'running' }]);
    const { app, deps } = await makeApp({ docker });
    try {
      const camAllowed = upsertOnvifCamera(deps.db, deps.config.secretKey, {
        name: 'Jardín',
        host: '192.168.1.80',
        enabled: true,
      });
      const camDenied = upsertOnvifCamera(deps.db, deps.config.secretKey, {
        name: 'Despacho',
        host: '192.168.1.81',
        enabled: true,
      });

      await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
      const fam = await createUser(deps.db, { username: 'pepe', password: FAMILY_PASS, role: 'family' });
      deps.db
        .update(users)
        .set({
          permissions: {
            modules: ['docker', 'casa'],
            canControlDocker: false,
            canManageDownloads: false,
            allowedCameras: [camAllowed.id],
          },
        })
        .where(eq(users.id, fam.id))
        .run();

      const cookie = await loginCookie(app, 'pepe', FAMILY_PASS);

      // /api/me exposes permissions
      const meRes = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
      expect(meRes.statusCode).toBe(200);
      expect(meRes.json().permissions.canControlDocker).toBe(false);

      // Can read containers, cannot restart them
      const listRes = await app.inject({ method: 'GET', url: '/api/server/containers', headers: { cookie } });
      expect(listRes.statusCode).toBe(200);
      const actRes = await app.inject({ method: 'POST', url: '/api/server/containers/jellyfin/restart', headers: { cookie } });
      expect(actRes.statusCode).toBe(403);

      // /api/casa only exposes allowed camera; denied camera endpoint returns 403
      const casaRes = await app.inject({ method: 'GET', url: '/api/casa', headers: { cookie } });
      expect(casaRes.statusCode).toBe(200);
      const devs = casaRes.json().devices;
      expect(devs[camAllowed.id]).toBeDefined();
      expect(devs[camDenied.id]).toBeUndefined();

      const snapDenied = await app.inject({
        method: 'GET',
        url: `/api/casa/camera/${encodeURIComponent(camDenied.id)}.jpg`,
        headers: { cookie },
      });
      expect(snapDenied.statusCode).toBe(403);

      // Disallowed module (multimedia) returns 403
      const mediaRes = await app.inject({ method: 'GET', url: '/api/media/overview', headers: { cookie } });
      expect(mediaRes.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('computes net cost and real solar savings with dynamic priceBuyEntity (PVPC) and kwhSellPrice', async () => {
    const ha = createFakeHa(fixture);
    // Inject a dynamic PVPC sensor at 0.15 €/kWh and 4.0 kWh exported surplus
    ha.setState('sensor.pvpc_price', '0.15');
    ha.setState('sensor.solarman_daily_energy_bought', '10');
    ha.setState('sensor.solarman_daily_energy_sold', '4');
    ha.setState('sensor.solarman_daily_load_consumption', '20');

    const snap = ha.snapshot();
    const cfg = { kwhPrice: 0.4, priceBuyEntity: 'sensor.pvpc_price', kwhSellPrice: 0.08 };
    const buy = resolveBuyPrice(snap, cfg);
    const sell = resolveSellPrice(snap, cfg);
    expect(buy).toEqual({ price: 0.15, dynamic: true });
    expect(sell).toEqual({ price: 0.08, dynamic: false });

    const map = detectEnergyMap(snap);
    const day = await computeDay(ha, map, buy.price, Date.now(), { sellPrice: sell.price, buyPriceDynamic: buy.dynamic });
    // bought=10 * 0.15 = 1.50; sold=4 * 0.08 = 0.32 -> netCost=1.18; saving = (20-10)*0.15 + 0.32 = 1.82
    expect(day.price).toBe(0.15);
    expect(day.buyPriceDynamic).toBe(true);
    expect(day.cost).toBe(1.5);
    expect(day.surplusIncome).toBe(0.32);
    expect(day.netCost).toBe(1.18);
    expect(day.saving).toBe(1.82);

    // Also verify via HTTP endpoint with settings saved
    const { app, deps } = await makeApp({ ha });
    try {
      applyDemoCasaSettings(deps.db);
      saveSettings(deps.db, { priceBuyEntity: 'sensor.pvpc_price', kwhSellPrice: 0.08 });
      await createUser(deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
      const cookie = await loginCookie(app, 'ana', FAMILY_PASS);
      const res = await app.inject({ method: 'GET', url: '/api/casa/energy/day', headers: { cookie } });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ price: 0.15, sellPrice: 0.08, cost: 1.5, surplusIncome: 0.32, netCost: 1.18, saving: 1.82 });
    } finally {
      await app.close();
    }
  });
});
