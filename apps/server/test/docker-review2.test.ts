import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { demoDocker } from './docker-fixtures.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, ADMIN_PASS } from './auth-helpers.js';
import { cloneOptions } from '../src/server/docker/update-run.js';
import type { ContainerInspect } from '../src/server/docker/port.js';

async function setup(prep?: (d: ReturnType<typeof demoDocker>) => void) {
  const docker = demoDocker();
  docker.self = 'ddd444ddd444';
  prep?.(docker);
  const ctx = await makeApp({ docker });
  await createUser(ctx.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
  const cookie = await adminCookie(ctx.app);
  const req = (method: string, url: string, payload?: unknown) => ctx.app.inject({ method: method as any, url, headers: { cookie }, payload: payload as any });
  const byName = (n: string) => [...docker.containers.values()].filter((c) => c.name === n);
  return { ...ctx, docker, req, byName };
}
const ins = (over: Partial<ContainerInspect> & { Config?: any; HostConfig?: any }): ContainerInspect => ({
  Id: 'abcdefabcdef0000', Name: '/app', Image: 'sha256:old', Created: '', RestartCount: 0,
  State: { Status: 'running', Running: true, Restarting: false, StartedAt: '', FinishedAt: '', ExitCode: 0, OOMKilled: false },
  Config: { Image: 'app:1', Env: ['A=1'], Labels: {} }, HostConfig: {}, NetworkSettings: { Networks: { bridge: { Aliases: null } } }, Mounts: [], ...over,
} as ContainerInspect);

describe('review T10–T11', () => {
  it('I1: if a "-vigiarr-old" from before is left and the current one is not healthy, nothing is touched and a warning is raised', async () => {
    const s = await setup((d) => {
      d.add({ id: 'old000old000', name: 'sonarr-vigiarr-old', image: 'linuxserver/sonarr:latest', state: 'exited' });
      d.containers.get('aaa111aaa111')!.health = 'starting';
    });
    const r = await s.req('POST', '/api/admin/docker/containers/sonarr/update');
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'leftover_old' });
    expect(s.byName('sonarr')[0].state).toBe('running');
    expect(s.byName('sonarr-vigiarr-old')).toHaveLength(1);
  });
  it('I1: if the current one is running and healthy, the "-vigiarr-old" from before is deleted and the update continues', async () => {
    const s = await setup((d) => d.add({ id: 'old000old000', name: 'sonarr-vigiarr-old', image: 'linuxserver/sonarr:latest', state: 'exited' }));
    const r = await s.req('POST', '/api/admin/docker/containers/sonarr/update');
    expect(r.statusCode).toBe(204);
    expect(s.byName('sonarr-vigiarr-old')).toHaveLength(0);
    expect(s.byName('sonarr')[0].state).toBe('running');
  });
  it('I1: if the rename fails, the original starts again', async () => {
    const s = await setup();
    s.docker.failNext('renameContainer');
    expect((await s.req('POST', '/api/admin/docker/containers/sonarr/update')).statusCode).toBe(502);
    expect(s.byName('sonarr')[0]).toMatchObject({ id: 'aaa111aaa111', state: 'running' });
    expect(s.deps.panelActions!.has('sonarr')).toBe(false);
  });
  it('I2: the "-vigiarr-old" cannot be deleted while updating', async () => {
    const s = await setup((d) => d.add({ id: 'old000old000', name: 'radarr-vigiarr-old', image: 'x', state: 'exited' }));
    s.deps.dockerLocks!.add('radarr');
    expect((await s.req('DELETE', '/api/admin/docker/containers/radarr-vigiarr-old?force=1')).json()).toEqual({ error: 'busy' });
  });
  it('I3: container network mode: does not copy hostname, domain, exposed ports or MAC', () => {
    const o = cloneOptions(ins({ HostConfig: { NetworkMode: 'container:gluetun' }, Config: { Image: 'qbit', Hostname: 'gluetun', Domainname: 'x', ExposedPorts: { '8080/tcp': {} }, MacAddress: 'aa' }, NetworkSettings: { Networks: {} } }), 'qbit', 'qbit', null);
    for (const k of ['Hostname', 'Domainname', 'ExposedPorts', 'MacAddress']) expect(o.create).not.toHaveProperty(k);
  });
  it('I3: a container that others depend on through network or volumes is not updated', async () => {
    const s = await setup((d) => d.add({ id: 'qqq777qqq777', name: 'qbit', image: 'qbit', inspect: { HostConfig: { NetworkMode: 'container:sonarr' } } }));
    const r = await s.req('POST', '/api/admin/docker/containers/sonarr/update');
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'has_dependents', dependents: ['qbit'] });
  });
  it('I4: does not carry over the default values of the old image', () => {
    const o = cloneOptions(
      ins({ Config: { Image: 'app:1', Env: ['APP_VERSION=1.0', 'PATH=/old', 'TZ=Europe/Madrid'], Cmd: ['run-old'], Entrypoint: ['/init'], Labels: { 'org.opencontainers.image.version': '1.0', 'com.docker.compose.project': 'x' }, ExposedPorts: { '80/tcp': {} } } }),
      'app', 'app:1',
      { Env: ['APP_VERSION=1.0', 'PATH=/old'], Cmd: ['run-old'], Entrypoint: ['/init'], Labels: { 'org.opencontainers.image.version': '1.0' }, ExposedPorts: { '80/tcp': {} } },
    );
    expect(o.create.Env).toEqual(['TZ=Europe/Madrid']);
    expect(o.create).not.toHaveProperty('Cmd');
    expect(o.create).not.toHaveProperty('Entrypoint');
    expect(o.create).not.toHaveProperty('ExposedPorts');
    expect(o.create.Labels).toEqual({ 'com.docker.compose.project': 'x' });
  });
  it('I5: anonymous volumes are kept', () => {
    const o = cloneOptions(ins({ HostConfig: { Binds: ['/srv/a:/config'] }, Mounts: [{ Type: 'bind', Source: '/srv/a', Destination: '/config', RW: true }, { Type: 'volume', Name: 'f00ba4', Source: '/var/lib/docker/volumes/f00ba4/_data', Destination: '/var/lib/postgresql/data', RW: true }] }), 'db', 'db', null);
    expect((o.create.HostConfig as any).Mounts).toEqual([{ Type: 'volume', Source: 'f00ba4', Target: '/var/lib/postgresql/data' }]);
  });
  it('I6: the main network is the NetworkMode one', () => {
    const o = cloneOptions(ins({ HostConfig: { NetworkMode: 'media_default' }, NetworkSettings: { Networks: { proxy: { Aliases: ['a'] }, media_default: { Aliases: ['b'] } } } }), 'app', 'app', null);
    expect(Object.keys((o.create.NetworkingConfig as any).EndpointsConfig)).toEqual(['media_default']);
    expect(o.extraNetworks.map(([n]) => n)).toEqual(['proxy']);
  });
  it('I7: cleaning uses the container list to know which images are in use (Containers: -1)', async () => {
    const s = await setup((d) => d.images.set('sha256:unused', { Id: 'sha256:unused', RepoTags: ['old:1'], RepoDigests: [], Size: 10, Created: 0 }));
    const orig = s.docker.listImages.bind(s.docker);
    s.docker.listImages = async () => (await orig()).map((i) => ({ ...i, Containers: -1 }));
    const r = (await s.req('POST', '/api/admin/docker/clean')).json();
    expect(r.removedImages).toEqual(['sha256:unused']);
  });
  it('I8: odd ids and names are rejected before reaching Docker', async () => {
    const s = await setup((d) => d.volumes.set('v1', { Name: 'v1' }));
    expect((await s.req('DELETE', '/api/admin/docker/images/abc%3Fforce%3D1')).statusCode).toBe(404);
    expect((await s.req('DELETE', '/api/admin/docker/volumes/v1%3Fforce%3D1', { confirm: 'v1?force=1' })).statusCode).toBe(404);
    expect(s.docker.calls.some((c) => c.method === 'removeImage' || c.method === 'removeVolume')).toBe(false);
  });
  it('I9: names with capital letters can be backed up; after going back it can be updated again', async () => {
    const s = await setup((d) => d.add({ id: 'ppp000ppp000', name: 'Plex_', image: 'plexinc/pms:latest' }));
    expect((await s.req('POST', '/api/admin/docker/containers/Plex_/update')).statusCode).toBe(204);
    const tag = s.docker.calls.filter((c) => c.method === 'tagImage').at(-1)!.args[1] as string;
    expect(tag).toMatch(/^vigiarr-backup\/plex$/);
    expect((await s.req('POST', '/api/admin/docker/containers/Plex_/rollback')).statusCode).toBe(204);
    expect((await s.req('POST', '/api/admin/docker/containers/Plex_/update')).statusCode).toBe(204);
    expect(s.docker.calls.filter((c) => c.method === 'pull').at(-1)!.args[0]).toBe('plexinc/pms:latest');
  });
  it('I10: the com.docker.compose.image label points to the new image', () => {
    const o = cloneOptions(ins({ Config: { Image: 'app:1', Labels: { 'com.docker.compose.image': 'sha256:old' } } }), 'app', 'app:1', null, 'sha256:new');
    expect((o.create.Labels as any)['com.docker.compose.image']).toBe('sha256:new');
  });
});
