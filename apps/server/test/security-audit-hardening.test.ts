import { createECDH, createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { WebSocket } from 'ws';
import { makeApp } from './helpers.js';
import { ADMIN_PASS, FAMILY_PASS, adminCookie, loginCookie } from './auth-helpers.js';
import { createUser } from '../src/users/repo.js';
import { users } from '../src/db/schema.js';
import { createHub } from '../src/realtime/hub.js';
import { getOrCreateVapidKeys, sendWebPush } from '../src/notifications/webpush.js';
import { createIconStore } from '../src/server/docker/icons.js';
import { toContainerView } from '../src/server/docker/model.js';
import { verifyBackupArchive } from '../src/server/backups/restore.js';
import {
  clearWebAuthnChallenges,
  resolveRpInfo,
  verifyRegistrationResponse,
} from '../src/auth/webauthn.js';
import { registerGroup } from '../src/botones/store.js';
import { photoKey, savePhoto } from '../src/botones/photo.js';
import { isBlockedMonitorUrl } from '../src/server/uptime/monitor.js';
import { saveSettings } from '../src/settings/store.js';
import { deleteRadarrQueueItem, deleteRadarrMovie } from '../src/media/adapters/radarr.js';
import { deleteSonarrQueueItem, deleteSonarrSeries } from '../src/media/adapters/sonarr.js';
import { deleteJellyfinItem } from '../src/media/adapters/media-server.js';
import { createMediaService } from '../src/media/service.js';
import { saveConnection } from '../src/connections/store.js';
import { filterAlertsForUser } from '../src/auth/permissions.js';
import { redactLogText } from '../src/server/docker/logs.js';
import { fetchOnvifSnapshot } from '../src/casa/onvif-client.js';

const tmpDirs: string[] = [];
function makeTmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vigiarr-sec-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  clearWebAuthnChallenges();
  while (tmpDirs.length) {
    try {
      rmSync(tmpDirs.pop()!, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

describe('Security audit hardening regressions', () => {
  it('filters Hub casa.state events per restricted family client while delivering full state to admin', () => {
    const hub = createHub();
    const adminSent: string[] = [];
    const familySent: string[] = [];
    const fakeWs = (bucket: string[]) =>
      ({
        readyState: 1,
        OPEN: 1,
        send: (msg: string) => bucket.push(msg),
      }) as unknown as WebSocket;

    const cAdmin = hub.add(fakeWs(adminSent), 'admin', { role: 'admin' });
    cAdmin.topics.add('casa.state');
    const cFamily = hub.add(fakeWs(familySent), 'family', {
      role: 'family',
      permissions: { modules: ['casa'], allowedZones: ['salon'], allowedCameras: ['onvif:cam-a'] },
    });
    cFamily.topics.add('casa.state');

    hub.publish('casa.state', {
      status: 'ok',
      floors: [
        {
          id: 'planta-1',
          name: 'Planta 1',
          zones: [
            { id: 'salon', name: 'Salón', devices: ['light.salon'] },
            { id: 'despacho', name: 'Despacho', devices: ['light.despacho'] },
          ],
        },
      ],
      devices: {
        'light.salon': { id: 'light.salon', name: 'Salón', kind: 'light', zone: 'salon', state: 'on', available: true, caps: {}, attrs: {} },
        'light.despacho': { id: 'light.despacho', name: 'Despacho', kind: 'light', zone: 'despacho', state: 'on', available: true, caps: {}, attrs: {} },
        'onvif:cam-a': { id: 'onvif:cam-a', name: 'Cam A', kind: 'camera', state: 'idle', available: true, caps: {}, attrs: {} },
        'onvif:cam-b': { id: 'onvif:cam-b', name: 'Cam B', kind: 'camera', state: 'idle', available: true, caps: {}, attrs: {} },
      },
      people: [],
      quick: [{ id: 'lights-off', label: 'Apagar luces' }],
    });

    expect(adminSent).toHaveLength(1);
    expect(familySent).toHaveLength(1);
    const adminPayload = JSON.parse(adminSent[0]).payload;
    const familyPayload = JSON.parse(familySent[0]).payload;
    expect(Object.keys(adminPayload.devices).sort()).toEqual(['light.despacho', 'light.salon', 'onvif:cam-a', 'onvif:cam-b']);
    expect(Object.keys(familyPayload.devices).sort()).toEqual(['light.salon', 'onvif:cam-a']);
    expect(familyPayload.quick).toEqual([]);
  });

  it('enforces RBAC on /api/casa/quick/:id, /api/server/*, /api/avisos/boton/:id, /api/avisos/foto/:key and /api/ws/*', async () => {
    const called: Array<{ domain: string; service: string; entityId: string }> = [];
    const fakeHa = {
      status: () => 'ok' as const,
      snapshot: () => ({
        areas: [
          { area_id: 'salon', name: 'Salón', floor_id: 'p1' },
          { area_id: 'garaje', name: 'Garaje', floor_id: 'p1' },
        ],
        floors: [{ floor_id: 'p1', name: 'Planta Baja', level: 0 }],
        entities: [
          { entity_id: 'light.salon', area_id: 'salon', device_id: null, name: 'Luz Salón', original_name: 'Luz Salón', disabled_by: null, hidden_by: null },
          { entity_id: 'light.garaje', area_id: 'garaje', device_id: null, name: 'Luz Garaje', original_name: 'Luz Garaje', disabled_by: null, hidden_by: null },
        ],
        devices: [],
        states: {
          'light.salon': { entity_id: 'light.salon', state: 'on', attributes: { friendly_name: 'Luz Salón' }, last_changed: '' },
          'light.garaje': { entity_id: 'light.garaje', state: 'on', attributes: { friendly_name: 'Luz Garaje' }, last_changed: '' },
        },
        config: { unit_system: {} },
      }),
      callService: async (domain: string, service: string, _data: unknown, entityId: string) => {
        called.push({ domain, service, entityId });
      },
      cameraSnapshot: async () => null,
      history: async () => [],
      onChange: () => () => undefined,
      onStatus: () => () => undefined,
      stop: () => undefined,
    };

    const ctx = await makeApp({ ha: fakeHa as any });
    await createUser(ctx.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const guest = await createUser(ctx.deps.db, {
      username: 'guest',
      password: FAMILY_PASS,
      role: 'family',
    });
    ctx.deps.db
      .update(users)
      .set({
        permissions: {
          modules: ['casa'],
          canControlDocker: false,
          canManageDownloads: false,
          allowedZones: ['salon'],
          allowedCameras: ['onvif:cam-ok'],
        },
      })
      .where(eq(users.id, guest.id))
      .run();
    saveSettings(ctx.deps.db, { casaQuick: ['lights-off', 'light.garaje', 'light.salon'] });

    const gCookie = await loginCookie(ctx.app, 'guest', FAMILY_PASS);
    const aCookie = await adminCookie(ctx.app);

    // 1. Casa quick actions enforce allowedZones
    const forbiddenQuick = await ctx.app.inject({
      method: 'POST',
      url: '/api/casa/quick/light.garaje',
      headers: { cookie: gCookie },
      payload: {},
    });
    expect(forbiddenQuick.statusCode).toBe(403);

    const lightsOffRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/casa/quick/lights-off',
      headers: { cookie: gCookie },
      payload: {},
    });
    expect(lightsOffRes.statusCode).toBe(200);
    expect(called.map((c) => c.entityId)).toEqual(['light.salon']);

    // 2. /api/server/* module RBAC
    for (const path of [
      '/api/server/containers/health',
      '/api/server/containers/demo/history',
      '/api/server/updates',
      '/api/server/maintenance',
      '/api/server/growth',
      '/api/server/history?metric=cpu&range=24h',
    ]) {
      const r = await ctx.app.inject({ method: 'GET', url: path, headers: { cookie: gCookie } });
      expect(r.statusCode, `expected 403 on ${path}`).toBe(403);
    }

    // 3. /api/avisos/boton/:id enforces action RBAC without burning the button
    const [dockerBtn] = registerGroup(
      ctx.deps.db,
      Date.now(),
      { ruleId: 'r1', ruleName: 'R1', channel: 'alert', alertId: 'a1', ttlMinutes: 60, meta: { text: '', log: [] } },
      [{ label: 'Restart', do: { kind: 'docker', op: 'restart', container: 'jellyfin' } }],
    );
    const [camBtn] = registerGroup(
      ctx.deps.db,
      Date.now(),
      { ruleId: 'r2', ruleName: 'R2', channel: 'alert', alertId: 'a2', ttlMinutes: 60, meta: { text: '', log: [] } },
      [{ label: 'Mute', do: { kind: 'camera_motion', scope: 'all', enabled: false } }],
    );
    const [garageBtn] = registerGroup(
      ctx.deps.db,
      Date.now(),
      { ruleId: 'r3', ruleName: 'R3', channel: 'alert', alertId: 'a3', ttlMinutes: 60, meta: { text: '', log: [] } },
      [{ label: 'Garaje off', do: { kind: 'casa', entityId: 'light.garaje', action: 'off' } }],
    );

    expect((await ctx.app.inject({ method: 'POST', url: `/api/avisos/boton/${dockerBtn.id}`, headers: { cookie: gCookie } })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: 'POST', url: `/api/avisos/boton/${camBtn.id}`, headers: { cookie: gCookie } })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: 'POST', url: `/api/avisos/boton/${garageBtn.id}`, headers: { cookie: gCookie } })).statusCode).toBe(403);

    // 4. /api/avisos/foto/:key enforces camera & poster RBAC
    savePhoto(ctx.deps, 'alert-cam-blocked', { contentType: 'image/jpeg', body: Buffer.from('jpeg-blocked') }, { kind: 'camera', cameraId: 'onvif:cam-secret' });
    savePhoto(ctx.deps, 'alert-cam-ok', { contentType: 'image/jpeg', body: Buffer.from('jpeg-ok') }, { kind: 'camera', cameraId: 'onvif:cam-ok' });
    savePhoto(ctx.deps, 'alert-poster', { contentType: 'image/jpeg', body: Buffer.from('poster') }, { kind: 'poster' });

    expect((await ctx.app.inject({ method: 'GET', url: `/api/avisos/foto/${photoKey('alert-cam-blocked')}`, headers: { cookie: gCookie } })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: 'GET', url: `/api/avisos/foto/${photoKey('alert-cam-ok')}`, headers: { cookie: gCookie } })).statusCode).toBe(200);
    expect((await ctx.app.inject({ method: 'GET', url: `/api/avisos/foto/${photoKey('alert-poster')}`, headers: { cookie: gCookie } })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: 'GET', url: `/api/avisos/foto/${photoKey('alert-cam-blocked')}`, headers: { cookie: aCookie } })).statusCode).toBe(200);

    // 5. WebSocket preValidation RBAC on /api/ws/logs/:name and /api/ws/camera/:id
    expect((await ctx.app.inject({ method: 'GET', url: '/api/ws/logs/jellyfin', headers: { cookie: gCookie } })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/ws/camera/onvif:cam-secret', headers: { cookie: gCookie } })).statusCode).toBe(403);

    await ctx.app.close();
  });

  it('blocks HTTP redirects (SSRF) in sendWebPush', async () => {
    const ctx = await makeApp();
    const vapid = getOrCreateVapidKeys(ctx.deps.db, ctx.deps.config.secretKey);
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    let seenRedirect: RequestRedirect | undefined;
    const redirectFetch = (async (_url: string | URL, init?: RequestInit) => {
      seenRedirect = init?.redirect;
      return new Response(null, { status: 307, headers: { location: 'http://127.0.0.1:1984/api/streams' } });
    }) as unknown as typeof fetch;

    const res = await sendWebPush(
      {
        endpoint: 'https://push.example.com/sub/1',
        p256dh: ecdh.getPublicKey().toString('base64url'),
        auth: randomBytes(16).toString('base64url'),
      },
      { title: 'Test', body: 'Test' },
      vapid,
      { fetchImpl: redirectFetch },
    );
    expect(seenRedirect).toBe('manual');
    expect(res.ok).toBe(false);
    expect(res.error).toBe('redirect_blocked');
    await ctx.app.close();
  });

  it('blocks icon URL downloads whose DNS resolves to loopback or cloud metadata', async () => {
    const icons = createIconStore({
      dataDir: makeTmpDir(),
      fetchImpl: (async () => new Response('<svg></svg>', { status: 200, headers: { 'content-type': 'image/svg+xml' } })) as unknown as typeof fetch,
      dnsLookup: async (host) => {
        if (host === 'rebind.example') return [{ address: '127.0.0.1' }];
        if (host === 'meta.example') return [{ address: '169.254.169.254' }];
        if (host === 'v6map.example') return [{ address: '::ffff:127.0.0.1' }];
        return [{ address: '93.184.216.34' }];
      },
    });

    await expect(icons.downloadUrl('https://rebind.example/icon.svg')).rejects.toThrow('icon_url');
    await expect(icons.downloadUrl('https://meta.example/icon.svg')).rejects.toThrow('icon_url');
    await expect(icons.downloadUrl('https://v6map.example/icon.svg')).rejects.toThrow('icon_url');
    await expect(icons.downloadUrl('https://public.example/icon.svg')).resolves.toMatch(/\.svg$/);
  });

  it('strips unsafe URL schemes from Docker vigiarr.url and vigiarr.icon labels', () => {
    const view = toContainerView(
      {
        Id: 'abc123456789',
        Names: ['/demo'],
        Image: 'nginx:latest',
        State: 'running',
        Status: 'Up',
        Ports: [],
        Labels: {
          'vigiarr.url': 'javascript:alert(1)',
          'vigiarr.icon': 'data:text/html,<script>alert(1)</script>',
        },
      },
      null,
      undefined,
      { lanHost: '', selfId: null },
    );
    expect(view.url).toBeNull();
    expect(view.links).toEqual([]);
    expect(view.icon).not.toMatch(/^data:/i);
  });

  it('hardens WebAuthn registration against credentialId/publicKey mismatch, missing UV and prioritizes publicUrl', () => {
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = publicKey.export({ format: 'jwk' });
    const credIdBuf = randomBytes(16);
    const rpId = 'vigiarr.example.com';
    const origin = 'https://vigiarr.example.com';
    const challenge = 'test-challenge';

    const cose = Buffer.concat([
      Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]),
      Buffer.from(jwk.x!, 'base64url'),
      Buffer.from([0x22, 0x58, 0x20]),
      Buffer.from(jwk.y!, 'base64url'),
    ]);
    const len = Buffer.alloc(2);
    len.writeUInt16BE(credIdBuf.length, 0);
    const makeAuthData = (flags: number) =>
      Buffer.concat([
        createHash('sha256').update(rpId, 'utf8').digest(),
        Buffer.from([flags, 0, 0, 0, 1]),
        Buffer.alloc(16),
        len,
        credIdBuf,
        cose,
      ]);
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge, origin })).toString('base64url');

    // Missing UV (0x41 = UP + AT without UV)
    expect(
      verifyRegistrationResponse(
        { id: credIdBuf.toString('base64url'), clientDataJSON, authenticatorData: makeAuthData(0x41).toString('base64url') },
        { challenge, origin, rpId },
      ),
    ).toEqual({ ok: false, error: 'user_not_verified' });

    // Mismatched credentialId
    expect(
      verifyRegistrationResponse(
        { id: 'different-id', clientDataJSON, authenticatorData: makeAuthData(0x45).toString('base64url') },
        { challenge, origin, rpId },
      ),
    ).toEqual({ ok: false, error: 'credential_id_mismatch' });

    // Mismatched publicKeySpki
    expect(
      verifyRegistrationResponse(
        {
          id: credIdBuf.toString('base64url'),
          clientDataJSON,
          authenticatorData: makeAuthData(0x45).toString('base64url'),
          publicKeySpki: other.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
        },
        { challenge, origin, rpId },
      ),
    ).toEqual({ ok: false, error: 'public_key_mismatch' });

    // resolveRpInfo prioritizes publicUrl over Origin header
    const info = resolveRpInfo(
      { headers: { origin: 'https://spoofed.example', host: 'spoofed.example' }, protocol: 'https' } as any,
      'https://trusted.example.com/app',
    );
    expect(info.origin).toBe('https://trusted.example.com');
    expect(info.rpId).toBe('trusted.example.com');
  });

  it('blocks CGNAT/Tailscale 100.64.0.0/10 in uptime monitor when allowLan is false', () => {
    expect(isBlockedMonitorUrl('http://100.64.1.5:8080', { allowLan: false })).not.toBeNull();
    expect(isBlockedMonitorUrl('http://100.64.1.5:8080', { allowLan: true })).toBeNull();
  });

  it('rejects corrupt/oversized gzip backup payloads safely', () => {
    const tiny = gzipSync(Buffer.alloc(1024));
    expect(() => verifyBackupArchive(tiny, randomBytes(32))).toThrow('empty_archive');
  });

  it('rejects path-traversal / non-numeric IDs in Radarr/Sonarr/Jellyfin delete adapters and /api/media/downloads/:id', async () => {
    let called = 0;
    const spyFetch = (async () => {
      called++;
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    const conn = { url: 'http://10.0.0.5:7878', apiKey: 'secret-key' };

    expect(await deleteRadarrQueueItem(conn, 'radarr:../system/backup/1', spyFetch)).toBe(false);
    expect(await deleteRadarrMovie(conn, '../config/host', true, spyFetch)).toBe(false);
    expect(await deleteSonarrQueueItem(conn, 'sonarr:1/../config', spyFetch)).toBe(false);
    expect(await deleteSonarrSeries(conn, '1?foo=bar', true, spyFetch)).toBe(false);
    expect(await deleteJellyfinItem(conn, 'jellyfin-../Users/admin', spyFetch)).toBe(false);
    expect(called).toBe(0);

    const ctx = await makeApp();
    await createUser(ctx.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const aCookie = await adminCookie(ctx.app);
    const badDel = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/media/downloads/${encodeURIComponent('radarr:../system/1')}`,
      headers: { cookie: aCookie },
    });
    expect(badDel.statusCode).toBe(400);
    await ctx.app.close();
  });

  it('blocks family from deleting Radarr/Sonarr files via cancelSeerrRequest when Seerr is absent and skips Sonarr auto-monitor for family', async () => {
    const requests: Array<{ method: string; url: string }> = [];
    const spyFetch = (async (url: string | URL, init?: RequestInit) => {
      requests.push({ method: init?.method ?? 'GET', url: String(url) });
      return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;

    const ctx = await makeApp();
    saveConnection(ctx.deps.db, ctx.deps.config.secretKey, 'radarr', { url: 'http://10.0.0.10:7878', apiKey: 'r-key' });
    saveConnection(ctx.deps.db, ctx.deps.config.secretKey, 'sonarr', { url: 'http://10.0.0.11:8989', apiKey: 's-key' });
    const svc = createMediaService(ctx.deps, spyFetch);

    // Family user trying to cancel request when Seerr is NOT configured must be forbidden and NEVER hit Radarr/Sonarr
    const res = await svc.cancelSeerrRequest(550, 'movie', { userId: 2, role: 'family' });
    expect(res.success).toBe(false);
    expect(res.forbidden).toBe(true);
    expect(requests.some((r) => r.url.includes('7878') || r.url.includes('8989'))).toBe(false);

    // Family user requesting a TV series must NOT trigger direct Sonarr season monitoring/search
    requests.length = 0;
    await svc.requestSeerr(1399, 'tv', [1, 2], { userId: 2, role: 'family' });
    expect(requests.some((r) => r.url.includes('8989'))).toBe(false);
    await ctx.app.close();
  });

  it('filters alerts by module/zone/camera RBAC and blocks lights_off alert button for zone-restricted family users', async () => {
    const summary = {
      total: 4,
      criticos: 1,
      graves: 1,
      avisos: 1,
      info: 1,
      alerts: [
        { id: 's1', level: 'critico' as const, source: 'servidor' as const, title: 'CPU', detail: '99%', timestamp: 1, icon: 'memory' },
        { id: 'd1', level: 'grave' as const, source: 'docker' as const, title: 'App', detail: 'down', timestamp: 1, icon: 'deployed_code' },
        { id: 'c1', level: 'aviso' as const, source: 'casa' as const, entityId: 'onvif:cam-secret', title: 'Cam', detail: 'motion', timestamp: 1, icon: 'videocam' },
        { id: 'c2', level: 'info' as const, source: 'casa' as const, entityId: 'light.salon', title: 'Salon', detail: 'on', timestamp: 1, icon: 'lightbulb' },
      ],
    };
    const devices = {
      'light.salon': { kind: 'light', zone: 'salon' },
      'onvif:cam-secret': { kind: 'camera', zone: null },
    };
    const filtered = filterAlertsForUser(
      summary,
      { role: 'family', permissions: { modules: ['casa'], allowedZones: ['salon'], allowedCameras: ['onvif:cam-ok'] } },
      devices,
    );
    expect(filtered.alerts.map((a) => a.id)).toEqual(['c2']);
    expect(filtered.total).toBe(1);
    expect(filtered.criticos).toBe(0);

    // lights_off button in /api/avisos/boton/:id must be rejected for zone-restricted family
    const ctx = await makeApp();
    await createUser(ctx.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const fam = await createUser(ctx.deps.db, { username: 'zona', password: FAMILY_PASS, role: 'family' });
    ctx.deps.db
      .update(users)
      .set({ permissions: { modules: ['casa'], allowedZones: ['salon'] } })
      .where(eq(users.id, fam.id))
      .run();
    const fCookie = await loginCookie(ctx.app, 'zona', FAMILY_PASS);
    const [lightsBtn] = registerGroup(
      ctx.deps.db,
      Date.now(),
      { ruleId: 'rl', ruleName: 'RL', channel: 'alert', alertId: 'al', ttlMinutes: 60, meta: { text: '', log: [] } },
      [{ label: 'All off', do: { kind: 'casa', entityId: '', action: 'lights_off' } }],
    );
    const btnRes = await ctx.app.inject({ method: 'POST', url: `/api/avisos/boton/${lightsBtn.id}`, headers: { cookie: fCookie } });
    expect(btnRes.statusCode).toBe(403);
    await ctx.app.close();
  });

  it('redacts secrets from log lines and uses redirect:manual on ONVIF snapshots + validates ONVIF host', async () => {
    const clean = redactLogText('API_KEY=supersecret123 Authorization: Bearer eyJhbGciOiJIUzI1NiJ9 https://admin:p4ss@host/path?token=xyz999');
    expect(clean).not.toContain('supersecret123');
    expect(clean).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(clean).not.toContain('p4ss');
    expect(clean).not.toContain('xyz999');

    let seenRedirect: RequestRedirect | undefined;
    const snapFetch = (async (_u: string | URL, init?: RequestInit) => {
      seenRedirect = init?.redirect;
      return new Response(new Uint8Array([0xff, 0xd8]), { status: 200, headers: { 'content-type': 'image/jpeg' } });
    }) as unknown as typeof fetch;
    await fetchOnvifSnapshot('http://192.168.1.50/snap.jpg', '', '', snapFetch);
    expect(seenRedirect).toBe('manual');

    const ctx = await makeApp();
    await createUser(ctx.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const aCookie = await adminCookie(ctx.app);
    const badHost = await ctx.app.inject({
      method: 'POST',
      url: '/api/admin/casa/onvif/probe',
      headers: { cookie: aCookie },
      payload: { host: '192.168.1.50/evil@127.0.0.1', port: 80 },
    });
    expect(badHost.statusCode).toBe(400);
    await ctx.app.close();
  });
});
