import { describe, it, expect } from 'vitest';
import { FakeDocker } from '../src/server/docker/fake.js';
import { demoDocker } from './docker-fixtures.js';
import { iconFor, toContainerView } from '../src/server/docker/model.js';
import { syncMeta, getMeta } from '../src/server/docker/meta.js';
import { openDb } from '../src/db/index.js';
import { withUsers, loginCookie, FAMILY_PASS } from './auth-helpers.js';
import { makeApp } from './helpers.js';
import { createUser } from '../src/users/repo.js';

describe('container model', () => {
  it('stacks, icon, link and no stack', async () => {
    const d = demoDocker();
    const [raw] = await d.listContainers();
    const v = toContainerView(raw, await d.inspectContainer(raw.Id), undefined, { lanHost: '192.168.1.2', selfId: null });
    expect(v).toMatchObject({ name: 'sonarr', stack: 'media', service: 'sonarr', url: 'http://192.168.1.2:8989', icon: 'https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/svg/sonarr.svg', state: 'running', isSelf: false });
    const foo = (await d.listContainers()).find((c) => c.Id.startsWith('ccc'))!;
    const fv = toContainerView(foo, await d.inspectContainer(foo.Id), undefined, { lanHost: 'h', selfId: null });
    expect(fv).toMatchObject({ name: 'foo_bar_1', stack: null, url: null });
  });
  it('own links: the first is the main one; without them, the automatic one', async () => {
    const d = demoDocker();
    const [raw] = await d.listContainers();
    const ins = await d.inspectContainer(raw.Id);
    const meta = { status: 'visible' as const, important: false, icon: null, url: null, links: ['https://a.example', 'http://10.0.0.2:8989'] };
    expect(toContainerView(raw, ins, meta, { lanHost: '192.168.1.2', selfId: null })).toMatchObject({ url: 'https://a.example', links: ['https://a.example', 'http://10.0.0.2:8989'] });
    expect(toContainerView(raw, ins, undefined, { lanHost: '192.168.1.2', selfId: null })).toMatchObject({ url: 'http://192.168.1.2:8989', links: ['http://192.168.1.2:8989'] });
  });
  it('vigiarr.url and vigiarr.icon labels take precedence', async () => {
    const d = new FakeDocker([{ id: 'x1', name: 'x', image: 'x', labels: { 'vigiarr.url': 'https://x.example', 'vigiarr.icon': 'https://i/x.svg' }, ports: [{ private: 80, public: 8080 }] }]);
    const [raw] = await d.listContainers();
    const v = toContainerView(raw, await d.inspectContainer('x1'), undefined, { lanHost: 'h', selfId: null });
    expect(v.url).toBe('https://x.example');
    expect(v.icon).toBe('https://i/x.svg');
  });
  it('icon from the image', () => {
    expect(iconFor('ghcr.io/immich-app/immich-server:release')).toContain('/svg/immich-server.svg');
    expect(iconFor('nginx')).toContain('/svg/nginx.svg');
  });
  it('Vigiarr itself is flagged', async () => {
    const d = demoDocker();
    const raw = (await d.listContainers()).find((c) => c.Id.startsWith('ddd'))!;
    expect(toContainerView(raw, await d.inspectContainer(raw.Id), undefined, { lanHost: 'h', selfId: 'ddd444ddd444' }).isSelf).toBe(true);
  });
  it('custom port: reads the public host port (e.g. 17878 instead of 7878)', async () => {
    const d = new FakeDocker([
      { id: 'custom-radarr', name: 'radarr', image: 'linuxserver/radarr:latest', ports: [{ private: 7878, public: 17878 }] },
    ]);
    const [raw] = await d.listContainers();
    const v = toContainerView(raw, await d.inspectContainer('custom-radarr'), undefined, { lanHost: '192.168.1.50', selfId: null });
    expect(v.url).toBe('http://192.168.1.50:17878');
    expect(v.ports).toEqual([{ private: 7878, public: 17878, type: 'tcp' }]);
  });
  it('multi-port: prioritises the known web port (e.g. Plex 32400 over 3005)', async () => {
    const d = new FakeDocker([
      {
        id: 'plex1',
        name: 'plex',
        image: 'linuxserver/plex:latest',
        ports: [
          { private: 3005, public: 3005 },
          { private: 32400, public: 32400 },
        ],
      },
    ]);
    const [raw] = await d.listContainers();
    const v = toContainerView(raw, await d.inspectContainer('plex1'), undefined, { lanHost: '10.0.0.5', selfId: null });
    expect(v.url).toBe('http://10.0.0.5:32400');
  });
  it('host network mode: extracts the exposed port without assuming wrong ports', async () => {
    const d = new FakeDocker([
      { id: 'jelly-host', name: 'jellyfin', image: 'jellyfin/jellyfin:latest', ports: [{ private: 8096 }] },
    ]);
    const raw = (await d.listContainers())[0];
    const ins = {
      ...await d.inspectContainer('jelly-host'),
      HostConfig: { NetworkMode: 'host' },
    };
    const v = toContainerView(raw, ins, undefined, { lanHost: '10.0.0.20', selfId: null });
    expect(v.url).toBe('http://10.0.0.20:8096');
  });
  it('metadata: the first time everything is visible, then the new ones are flagged as new', () => {
    const db = openDb(':memory:');
    syncMeta(db, ['a', 'b'], 1);
    syncMeta(db, ['a', 'b', 'c'], 2);
    expect(getMeta(db).get('a')?.status).toBe('visible');
    expect(getMeta(db).get('c')?.status).toBe('new');
  });
});

describe('GET /api/server/containers', () => {
  it('family users see the groupable list', async () => {
    const { app, deps } = await makeApp({ docker: demoDocker() });
    await createUser(deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const cookie = await loginCookie(app, 'ana', FAMILY_PASS);
    const r = await app.inject({ method: 'GET', url: '/api/server/containers', headers: { cookie, host: '192.168.1.2:8080' } });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.available).toBe(true);
    expect(body.host).toBe('192.168.1.2');
    expect(body.containers.map((c: any) => c.name).sort()).toEqual(['foo_bar_1', 'radarr', 'sonarr', 'vigiarr']);
    expect(body.containers.find((c: any) => c.name === 'sonarr').url).toBe('http://192.168.1.2:8989');
  });
  it('Docker unavailable → available:false, no 500', async () => {
    const d = demoDocker();
    d.available = false;
    const { app } = await withUsers();
    const { app: app2, deps } = await makeApp({ docker: d });
    await createUser(deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const cookie = await loginCookie(app2, 'ana', FAMILY_PASS);
    const r = await app2.inject({ method: 'GET', url: '/api/server/containers', headers: { cookie } });
    expect(r.statusCode).toBe(200);
    expect(r.json().available).toBe(false);
    void app;
  });
});
