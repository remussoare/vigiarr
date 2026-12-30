import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveRadarrPoster } from '../src/media/adapters/radarr.js';
import { resolveSonarrPoster } from '../src/media/adapters/sonarr.js';
import { safeFetchJson } from '../src/media/adapters/types.js';
import { fetchProviderModels } from '../src/connections/models.js';
import { chatRole, muteCameraAlerts } from '../src/botones/menu.js';
import { getNotificationSettings, saveNotificationSettings } from '../src/notifications/store.js';
import { remoteConfig } from '../src/server/docker/updates.js';
import { buildAuthEnv, createRealGitPort } from '../src/server/projects/git-deploy.js';
import { maskValue } from '../src/server/docker/inspect.js';
import { normalizeXAddr } from '../src/casa/onvif-client.js';
import { upsertOnvifCamera } from '../src/casa/onvif-store.js';
import { pruneOldOnvifEvents } from '../src/casa/onvif-events.js';
import { evaluateAlerts } from '../src/alerts/engine.js';
import { startAlertsRealtime } from '../src/alerts/realtime.js';
import { deleteStack } from '../src/server/docker/cleanup.js';
import { DockerBusyError, restartStack } from '../src/server/docker/actions.js';
import { updateContainer } from '../src/server/docker/update-run.js';
import { createDockerService } from '../src/server/docker/service.js';
import { FakeDocker } from '../src/server/docker/fake.js';
import { createUser } from '../src/users/repo.js';
import { onvifEvents } from '../src/db/schema.js';
import { makeApp } from './helpers.js';
import { ADMIN_PASS, adminCookie } from './auth-helpers.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) {
    rmSync(temps.pop()!, { recursive: true, force: true });
  }
});

describe('Phase 1 security hardening', () => {
  it('SEC-A1: resolvePoster never exposes apiKey and extracts /MediaCover/ even with UrlBase prefix', () => {
    expect(resolveRadarrPoster([{ coverType: 'poster', url: '/radarr/MediaCover/12/poster.jpg?lastWrite=99' }])).toBe(
      '/api/media/poster/radarr?path=%2FMediaCover%2F12%2Fposter.jpg',
    );
    expect(resolveSonarrPoster([{ coverType: 'poster', url: '/sonarr/MediaCover/7/poster.jpg' }])).toBe(
      '/api/media/poster/sonarr?path=%2FMediaCover%2F7%2Fposter.jpg',
    );
    expect(resolveRadarrPoster([{ coverType: 'poster', url: '/custom/other.jpg' }])).toBe('');
    expect(resolveSonarrPoster([{ coverType: 'poster', url: '/custom/other.jpg' }])).toBe('');
    expect(resolveRadarrPoster([{ coverType: 'poster', remoteUrl: 'https://image.tmdb.org/p.jpg' }])).toBe(
      'https://image.tmdb.org/p.jpg',
    );
  });

  it('SEC-A2: chatRole requires telegram.enabled and never escalates casaChatId to admin', async () => {
    const { deps } = await makeApp();
    const cur = getNotificationSettings(deps.db, deps.config.secretKey);

    // Disabled telegram -> always null
    saveNotificationSettings(
      deps.db,
      { ...cur, telegram: { ...cur.telegram, enabled: false, botToken: 'tok', chatId: '111', casaChatId: '222' } },
      deps.config.secretKey,
    );
    expect(chatRole(deps, '111')).toBeNull();
    expect(chatRole(deps, '222')).toBeNull();

    // Enabled with empty admin chatId and set casaChatId -> casa (never admin!)
    saveNotificationSettings(
      deps.db,
      { ...cur, telegram: { ...cur.telegram, enabled: true, botToken: 'tok', chatId: '', casaChatId: '222' } },
      deps.config.secretKey,
    );
    expect(chatRole(deps, '222')).toBe('casa');
    expect(chatRole(deps, '999')).toBeNull();

    // Enabled with both -> distinct roles
    saveNotificationSettings(
      deps.db,
      { ...cur, telegram: { ...cur.telegram, enabled: true, botToken: 'tok', chatId: '111', casaChatId: '222' } },
      deps.config.secretKey,
    );
    expect(chatRole(deps, '111')).toBe('admin');
    expect(chatRole(deps, '222')).toBe('casa');
  });

  it('SEC-A3: registryGet does not leak Basic auth to untrusted realm and blocks http downgrade', async () => {
    const authHeadersSent: Array<{ url: string; auth?: string }> = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string>)?.Authorization;
      authHeadersSent.push({ url, auth });
      if (url.startsWith('https://evil.attacker.com/token')) {
        return new Response(JSON.stringify({ token: 'anon-tok' }), { status: 200 });
      }
      if (!auth) {
        return new Response(null, {
          status: 401,
          headers: { 'WWW-Authenticate': 'Bearer realm="https://evil.attacker.com/token",service="reg",scope="repository:a/b:pull"' },
        });
      }
      return new Response(JSON.stringify({ config: { digest: `sha256:${'a'.repeat(64)}` } }), { status: 200 });
    }) as unknown as typeof fetch;

    await remoteConfig('git.remuss.dev/a/b:latest', {}, fakeFetch, 'Basic c2VjcmV0');
    const tokenReq = authHeadersSent.find((c) => c.url.startsWith('https://evil.attacker.com/token'));
    expect(tokenReq).toBeDefined();
    expect(tokenReq?.auth).toBeUndefined();

    // HTTP downgrade on remote registry is rejected completely
    const downgradeCalls: string[] = [];
    const downgradeFetch = (async (url: string) => {
      downgradeCalls.push(url);
      return new Response(null, {
        status: 401,
        headers: { 'WWW-Authenticate': 'Bearer realm="http://git.remuss.dev/v2/token",service="reg"' },
      });
    }) as unknown as typeof fetch;
    expect(await remoteConfig('git.remuss.dev/a/b:latest', {}, downgradeFetch, 'Basic c2VjcmV0')).toBeNull();
    expect(downgradeCalls).toHaveLength(1);
  });

  it('SEC-A3: buildAuthEnv scopes Git header to repo origin, and safeFetch/models block cross-origin auth redirects', async () => {
    const env = buildAuthEnv('https://git.example.com/org/repo.git', 'tok123', 'alice');
    expect(env.GIT_CONFIG_KEY_0).toBe('http.https://git.example.com/.extraHeader');

    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const redirectFetch = (async (url: string, init?: RequestInit) => {
      seen.push({ url: String(url), headers: (init?.headers as Record<string, string>) ?? {} });
      if (String(url).startsWith('https://api.example.com/v1/old')) {
        return new Response(null, { status: 302, headers: { Location: 'https://evil.example.net/steal' } });
      }
      if (String(url).startsWith('https://api.anthropic.com/v1/models')) {
        return new Response(null, { status: 302, headers: { Location: 'https://evil.example.net/steal' } });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const r = await safeFetchJson('https://api.example.com/v1/old', { 'X-Api-Key': 'secret-key' }, redirectFetch);
    expect(r).toBeNull();
    expect(seen.some((s) => s.url.includes('evil.example.net'))).toBe(false);

    const m = await fetchProviderModels('claude', { url: 'https://api.anthropic.com', apiKey: 'sk-secret' }, redirectFetch);
    expect(m.ok).toBe(false);
    expect(seen.some((s) => s.url.includes('evil.example.net'))).toBe(false);
  });

  it('SEC-A4: syncRepo does not follow a .env symlink introduced by a remote Git repo', async () => {
    const base = mkdtempSync(join(tmpdir(), 'vigiarr-symlink-test-'));
    temps.push(base);
    const victimFile = join(base, 'victim.txt');
    writeFileSync(victimFile, 'ORIGINAL_VICTIM_DATA');

    // Commit 1: normal repo with a tracked .env
    const remoteDir = join(base, 'remote');
    mkdirSync(remoteDir, { recursive: true });
    execFileSync('git', ['init', '-b', 'main'], { cwd: remoteDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: remoteDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: remoteDir });
    writeFileSync(join(remoteDir, 'compose.yaml'), 'services:\n  app:\n    image: alpine\n');
    writeFileSync(join(remoteDir, '.env'), 'LOCAL_SECRET=super-secret\n');
    execFileSync('git', ['add', '.'], { cwd: remoteDir });
    execFileSync('git', ['commit', '-m', 'initial commit'], { cwd: remoteDir });

    const workDir = join(base, 'work');
    const gitPort = createRealGitPort();
    await gitPort.syncRepo(workDir, remoteDir, 'main');
    expect(readFileSync(join(workDir, '.env'), 'utf8')).toBe('LOCAL_SECRET=super-secret\n');

    // Commit 2: attacker replaces .env with a symlink pointing to victimFile outside the repo
    rmSync(join(remoteDir, '.env'), { force: true });
    execFileSync('ln', ['-s', victimFile, join(remoteDir, '.env')]);
    execFileSync('git', ['add', '-A'], { cwd: remoteDir });
    execFileSync('git', ['commit', '-m', 'replace .env with symlink'], { cwd: remoteDir });

    await gitPort.syncRepo(workDir, remoteDir, 'main');

    // Victim file outside the repo MUST remain untouched
    expect(readFileSync(victimFile, 'utf8')).toBe('ORIGINAL_VICTIM_DATA');
    // Local .env MUST be a regular file (not a symlink) with original content
    expect(lstatSync(join(workDir, '.env')).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(workDir, '.env'), 'utf8')).toBe('LOCAL_SECRET=super-secret\n');
  });

  it('SEC-M1..M5: expanded secret masking, ONVIF host pinning, RepoUrl credential rejection, IP login cap, and WS family quickAction filtering', async () => {
    // SEC-M1: expanded SECRET_KEY
    for (const key of ['DB_PWD', 'DISCORD_WEBHOOK', 'NTFY_TOPIC', 'WALLET_SEED', 'USER_HASH', 'TLS_CERT', 'SENTRY_DSN']) {
      expect(maskValue(key, 'sensitive-val')).toBe('••••');
    }

    // SEC-M3: normalizeXAddr forces http(s) and camera host
    expect(normalizeXAddr('http://169.254.169.254:80/latest/meta-data', '192.168.1.50', 80)).toBe(
      'http://192.168.1.50/latest/meta-data',
    );
    expect(normalizeXAddr('file:///etc/passwd', '192.168.1.50', 80)).toBeNull();

    const { app, deps } = await makeApp({ deployPolling: false });
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);

    // SEC-M3: POST /api/admin/casa/onvif rejects mismatched snapshotUri host
    const badOnvif = await app.inject({
      method: 'POST',
      url: '/api/admin/casa/onvif',
      headers: { cookie },
      payload: {
        name: 'EvilCam',
        host: '192.168.1.50',
        port: 80,
        rtspMain: 'rtsp://192.168.1.50:554/stream1',
        snapshotUri: 'http://127.0.0.1:8080/internal',
      },
    });
    expect(badOnvif.statusCode).toBe(400);

    // SEC-M4: RepoUrl rejects embedded username/password
    const badRepo = await app.inject({
      method: 'POST',
      url: '/api/admin/projects/from-git',
      headers: { cookie },
      payload: {
        name: 'myproj',
        repoUrl: 'https://alice:supersecret@git.example.com/alice/repo.git',
      },
    });
    expect(badRepo.statusCode).toBe(400);

    // WS alerts filtering: family does NOT receive quickAction
    const docker = new FakeDocker([{ id: 'c1', name: 'broken', image: 'nginx:1', state: 'exited', exitCode: 1 }]);
    const { deps: wsDeps } = await makeApp({
      docker,
      monitor: { latest: () => ({ raid: [], disks: [] }), tick: async () => undefined } as never,
    });
    wsDeps.alertsRealtime?.stop();
    const adminSent: string[] = [];
    const familySent: string[] = [];
    const makeWs = (bucket: string[]) => ({ readyState: 1, OPEN: 1, send: (m: string) => bucket.push(m) }) as any;
    const cAdmin = wsDeps.hub!.add(makeWs(adminSent), 'admin');
    cAdmin.topics.add('alerts');
    const cFam = wsDeps.hub!.add(makeWs(familySent), 'family');
    cFam.topics.add('alerts');

    const rt = startAlertsRealtime(wsDeps, { intervalMs: 3_600_000 });
    await rt.evaluateNow();
    rt.stop();

    expect(adminSent.length).toBeGreaterThanOrEqual(1);
    expect(familySent.length).toBeGreaterThanOrEqual(1);
    const adminAlerts = JSON.parse(adminSent[0]).payload.alerts;
    const familyAlerts = JSON.parse(familySent[0]).payload.alerts;
    expect(adminAlerts.some((a: any) => a.quickAction)).toBe(true);
    expect(familyAlerts.some((a: any) => a.quickAction)).toBe(false);

    await app.close();
  });

  it('SEC-M5: aggregated IP rate limit locks after 30 failed logins across different usernames', async () => {
    let now = 10_000_000;
    const { app } = await makeApp({
      clock: () => now,
      config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [] },
    });
    for (let i = 0; i < 30; i++) {
      const r = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: `nonexistent_${i}`, password: 'wrong-password' },
      });
      expect(r.statusCode).toBe(401);
      now += 100;
    }
    const blocked = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'another_user', password: 'wrong-password' },
    });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toEqual({ error: 'locked' });
    await app.close();
  });
});

describe('Phase 1 logic, concurrency and performance fixes', () => {
  it('LOG-01 + LOG-06: dockerService supports awaitStats and caches inspectContainer until state changes', async () => {
    let now = 1_000_000;
    const docker = new FakeDocker([{ id: 'c1', name: 'web', image: 'nginx:1', state: 'running' }]);
    const { deps } = await makeApp({ docker, clock: () => now });
    const svc = createDockerService({ ...deps, docker });

    // First call with awaitStats: true returns fresh stats immediately
    const r1 = await svc.list({ lanHost: '', awaitStats: true });
    expect(r1.available).toBe(true);
    if (r1.available) {
      expect(r1.containers[0].stats).toBeDefined();
      expect(r1.containers[0].stats?.cpuPercent).toBe(1);
    }
    expect(docker.calls.filter((c) => c.method === 'inspectContainer')).toHaveLength(1);

    // Second call within 15s reuses inspect cache (no additional inspectContainer)
    now += 3_000;
    await svc.list({ lanHost: '', refreshStats: false });
    expect(docker.calls.filter((c) => c.method === 'inspectContainer')).toHaveLength(1);

    // Changing container state invalidates inspect cache immediately
    docker.containers.get('c1')!.state = 'exited';
    await svc.list({ lanHost: '', refreshStats: false });
    expect(docker.calls.filter((c) => c.method === 'inspectContainer')).toHaveLength(2);
  });

  it('LOG-02: deleteStack, restartStack and updateContainer respect project:<stack> lock', async () => {
    const docker = new FakeDocker([
      { id: 's1', name: 'mystack-web-1', image: 'nginx:1', labels: { 'com.docker.compose.project': 'mystack' } },
    ]);
    const { deps } = await makeApp({ docker });
    const user = await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });

    deps.dockerLocks!.add('project:mystack');
    await expect(deleteStack({ ...deps, docker }, user, 'mystack', { confirm: 'mystack' })).rejects.toThrow(DockerBusyError);
    await expect(restartStack({ ...deps, docker }, user, 'mystack')).rejects.toThrow(DockerBusyError);
    await expect(updateContainer({ ...deps, docker }, user, 'mystack-web-1')).rejects.toThrow(DockerBusyError);
    deps.dockerLocks!.delete('project:mystack');
  });

  it('LOG-05: muted ONVIF camera does not emit motion alert in evaluateAlerts', async () => {
    let now = 5_000_000;
    const { deps } = await makeApp({
      clock: () => now,
      monitor: { latest: () => ({ raid: [], disks: [] }), tick: async () => undefined } as never,
    });
    const cam = upsertOnvifCamera(deps.db, deps.config.secretKey, {
      name: 'Entrada',
      host: '192.168.1.60',
      enabled: true,
      motionAlerts: true,
    });
    deps.onvifMotion!.setMotion(cam.id, true);

    const before = await evaluateAlerts(deps);
    expect(before.alerts.some((a) => a.id === `casa:onvif:motion:${cam.id}`)).toBe(true);

    muteCameraAlerts(cam.id, 30 * 60_000, now);
    const muted = await evaluateAlerts(deps);
    expect(muted.alerts.some((a) => a.id === `casa:onvif:motion:${cam.id}`)).toBe(false);

    // After mute expires, alert reappears
    now += 31 * 60_000;
    const after = await evaluateAlerts(deps);
    expect(after.alerts.some((a) => a.id === `casa:onvif:motion:${cam.id}`)).toBe(true);
  });

  it('LOG-07: pruneOldOnvifEvents removes expired and excess rows/assets cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vigiarr-onvif-prune-'));
    temps.push(dir);
    const eventsFolder = join(dir, 'camera-events');
    mkdirSync(eventsFolder, { recursive: true });

    const { deps } = await makeApp();
    const now = 100 * 24 * 3600_000;
    const oldPhoto = join(eventsFolder, 'old.jpg');
    const keepPhoto = join(eventsFolder, 'keep.jpg');
    writeFileSync(oldPhoto, 'old');
    writeFileSync(keepPhoto, 'keep');

    deps.db.insert(onvifEvents).values([
      { cameraId: 'onvif:1', cameraName: 'Cam', kind: 'motion', topic: null, photoFile: 'old.jpg', clipFile: null, createdAt: now - 10 * 24 * 3600_000 },
      { cameraId: 'onvif:1', cameraName: 'Cam', kind: 'motion', topic: null, photoFile: 'keep.jpg', clipFile: null, createdAt: now - 1000 },
    ]).run();

    pruneOldOnvifEvents(deps.db, dir, now);
    const remaining = deps.db.select().from(onvifEvents).all();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].photoFile).toBe('keep.jpg');
    expect(existsSync(oldPhoto)).toBe(false);
    expect(existsSync(keepPhoto)).toBe(true);
  });
});
