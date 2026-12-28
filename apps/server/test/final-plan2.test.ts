import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { demoDocker } from './docker-fixtures.js';
import { startDockerWatcher } from '../src/server/docker/watcher.js';
import { maskEnv } from '../src/server/docker/inspect.js';
import { createUser } from '../src/users/repo.js';
import { loginCookie, adminCookie, FAMILY_PASS, ADMIN_PASS } from './auth-helpers.js';
import { listEvents } from '../src/events/store.js';
import { createServerMonitor } from '../src/server/glances/sampler.js';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('final review of Plan 2', () => {
  it('I1: exec events from healthchecks do not republish the list; without subscribers nothing is published', async () => {
    const docker = demoDocker();
    const { deps } = await makeApp({ docker });
    const published: unknown[] = [];
    const orig = deps.hub!.publish;
    deps.hub!.publish = (t, p, a) => { if (t === 'docker.containers') published.push(p); orig(t, p, a); };
    deps.hub!.hasSubscribers = () => true;
    const w = startDockerWatcher(deps, { publishDelayMs: 5 });
    docker.emit({ Action: 'exec_start: /bin/sh -c curl', Actor: { ID: 'a', Attributes: { name: 'sonarr' } } });
    docker.emit({ Action: 'exec_die', Actor: { ID: 'a', Attributes: { name: 'sonarr' } } });
    await wait(30);
    expect(published).toHaveLength(0);
    deps.hub!.hasSubscribers = () => false;
    docker.emit({ Action: 'start', Actor: { ID: 'a', Attributes: { name: 'sonarr' } } });
    await wait(30);
    expect(published).toHaveLength(0);
    deps.hub!.hasSubscribers = () => true;
    docker.emit({ Action: 'start', Actor: { ID: 'a', Attributes: { name: 'sonarr' } } });
    await wait(30);
    expect(published).toHaveLength(1);
    w.stop();
  });

  it('I3: passwords in URLs without a user or with @ inside are fully hidden', () => {
    const m = Object.fromEntries(maskEnv(['REDIS_URL=redis://:s3cret@redis:6379/0', 'DB=postgres://u:p@ss@h/db']).map((e) => [e.key, e.value]));
    expect(m.REDIS_URL).toBe('redis://:••••@redis:6379/0');
    expect(m.DB).toBe('postgres://u:••••@h/db');
  });

  it('I4: if the client leaves before the log stream opens, the stream is closed', async () => {
    const docker = demoDocker();
    const { app, deps } = await makeApp({ docker });
    await createUser(deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const cookie = await loginCookie(app, 'ana', FAMILY_PASS);
    await app.ready();
    const ws = await app.injectWS('/api/ws/logs/sonarr', { headers: { cookie } });
    ws.terminate();
    await wait(50);
    const streams = docker.logStreams.get('aaa111aaa111') ?? [];
    expect(streams.length).toBeGreaterThan(0);
    expect(streams.every((s) => s.destroyed)).toBe(true);
  });

  it('I7: after restarting only the panel (server up for days) no alert is raised for stopped containers', async () => {
    const docker = demoDocker();
    docker.containers.get('bbb222bbb222')!.state = 'exited';
    docker.containers.get('bbb222bbb222')!.restartPolicy = 'always';
    const { deps } = await makeApp({ docker });
    const w = startDockerWatcher(deps, { publishDelayMs: 5 });
    await w.checkAfterBoot(3 * 86400);
    expect(listEvents(deps.db, { limit: 5 }).some((e) => e.type === 'container.not_started_after_boot')).toBe(false);
    await w.checkAfterBoot(5 * 60);
    expect(listEvents(deps.db, { limit: 5 }).find((e) => e.type === 'container.not_started_after_boot')?.target).toBe('radarr');
    w.stop();
  });

  it('I7: a stopped "unless-stopped" is not a failure after a restart', async () => {
    const docker = demoDocker();
    docker.containers.get('bbb222bbb222')!.state = 'exited';
    const { deps } = await makeApp({ docker });
    const w = startDockerWatcher(deps, { publishDelayMs: 5 });
    await w.checkAfterBoot(60);
    expect(listEvents(deps.db, { limit: 5 }).some((e) => e.type === 'container.not_started_after_boot')).toBe(false);
    w.stop();
  });

  it('M5: internal containers do not show up in the list or as new', async () => {
    const docker = demoDocker();
    docker.add({ id: 'ttt000ttt000', name: 'zealous_task', image: 'vigiarr', labels: { 'vigiarr.task': 'true', 'vigiarr.self': 'true' } });
    docker.add({ id: 'ooo000ooo000', name: 'sonarr-vigiarr-old', image: 'x', state: 'exited' });
    const { app, deps } = await makeApp({ docker });
    await createUser(deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const cookie = await loginCookie(app, 'ana', FAMILY_PASS);
    const names = (await app.inject({ method: 'GET', url: '/api/server/containers', headers: { cookie } })).json().containers.map((c: any) => c.name);
    expect(names).not.toContain('zealous_task');
    expect(names).not.toContain('sonarr-vigiarr-old');
  });

  it('M6: the server IP does not accept a port', async () => {
    const { app, deps } = await makeApp();
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);
    expect((await app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { cookie }, payload: { serverLanHost: '192.168.1.2:8080' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { cookie }, payload: { serverLanHost: '192.168.1.2' } })).statusCode).toBe(200);
  });

  it('M4: the published state does not carry the raw Glances JSON', async () => {
    const { deps } = await makeApp({ glancesFetch: (async () => new Response('{"total":1}', { status: 200 })) as unknown as typeof fetch });
    const now = await createServerMonitor(deps).tick(1);
    expect(now.glances.available && 'smartRaw' in now.glances.snapshot).toBe(false);
  });
});
