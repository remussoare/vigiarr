import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { demoDocker } from './docker-fixtures.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, ADMIN_PASS } from './auth-helpers.js';
import { updateBackups } from '../src/db/schema.js';
import { getMeta } from '../src/server/docker/meta.js';

const DAY = 24 * 3600_000;
async function setup() {
  const now = 100 * DAY;
  const docker = demoDocker();
  docker.self = 'ddd444ddd444';
  docker.images.set('sha256:unused', { Id: 'sha256:unused', RepoTags: ['old/app:1'], RepoDigests: [], Size: 500, Created: 0 });
  docker.images.set('sha256:bk-new', { Id: 'sha256:bk-new', RepoTags: ['vigiarr-backup/radarr:1'], RepoDigests: [], Size: 300, Created: 0 });
  docker.images.set('sha256:bk-old', { Id: 'sha256:bk-old', RepoTags: ['vigiarr-backup/sonarr:1'], RepoDigests: [], Size: 200, Created: 0 });
  docker.volumes.set('media_config', { Name: 'media_config', UsageData: { Size: 1000, RefCount: 1 } });
  docker.volumes.set('huerfano', { Name: 'huerfano', UsageData: { Size: 50, RefCount: 0 } });
  // The Id and the map key do not match on purpose (as in real Docker) to cover deletion by Id.
  docker.networks.set('media_default', { Id: 'a1b2c3d4e5f6', Name: 'media_default' });
  docker.buildCache = 4000;
  const ctx = await makeApp({ docker, clock: () => now });
  ctx.deps.db.insert(updateBackups).values([
    { container: 'radarr', imageRef: 'vigiarr-backup/radarr:1', imageId: 'sha256:bk-new', createdAt: now - 3 * DAY },
    { container: 'sonarr', imageRef: 'vigiarr-backup/sonarr:1', imageId: 'sha256:bk-old', createdAt: now - 20 * DAY },
  ]).run();
  await createUser(ctx.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
  const cookie = await adminCookie(ctx.app);
  const req = (method: string, url: string, payload?: unknown) => ctx.app.inject({ method: method as any, url, headers: { cookie }, payload: payload as any });
  return { ...ctx, docker, req };
}

describe('clean and delete', () => {
  it('space usage', async () => {
    const s = await setup();
    const u = (await s.req('GET', '/api/admin/docker/usage')).json();
    expect(u.buildCacheBytes).toBe(4000);
    expect(u.volumes).toEqual(expect.arrayContaining([{ name: 'huerfano', sizeBytes: 50, inUse: false, containers: [] }]));
    expect(u.networks).toEqual(expect.arrayContaining([
      { id: 'bridge', name: 'bridge', builtin: true, inUse: true },
      { id: 'a1b2c3d4e5f6', name: 'media_default', builtin: false, inUse: false },
    ]));
    expect(u.backups.map((b: any) => b.container).sort()).toEqual(['radarr', 'sonarr']);
  });
  it('clean: unused images and expired backups, never volumes or current backups', async () => {
    const s = await setup();
    const r = (await s.req('POST', '/api/admin/docker/clean')).json();
    expect(r.removedImages.sort()).toEqual(['sha256:bk-old', 'sha256:unused']);
    expect(r.freedBytes).toBe(500 + 200 + 4000);
    expect(s.docker.images.has('sha256:bk-new')).toBe(true);
    expect(s.docker.images.has('sha256:linuxserver/sonarr:latest')).toBe(true);
    expect(s.docker.calls.some((c) => c.method === 'removeVolume')).toBe(false);
  });
  it('deleting a volume requires the exact name', async () => {
    const s = await setup();
    const bad = await s.req('DELETE', '/api/admin/docker/volumes/huerfano', { confirm: 'huerfan' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ error: 'confirm_mismatch' });
    expect(s.docker.volumes.has('huerfano')).toBe(true);
    expect((await s.req('DELETE', '/api/admin/docker/volumes/huerfano', { confirm: 'huerfano' })).statusCode).toBe(204);
    expect(s.docker.volumes.has('huerfano')).toBe(false);
  });
  it('pruning orphan volumes removes all the unused ones at once', async () => {
    const s = await setup();
    expect(s.docker.volumes.has('huerfano')).toBe(true);
    const r = await s.req('POST', '/api/admin/docker/volumes/prune');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ deleted: ['huerfano'], freedBytes: 50 });
    expect(s.docker.volumes.has('huerfano')).toBe(false);
    expect(s.docker.volumes.has('media_config')).toBe(true);
  });
  it('delete container: not itself; another one yes', async () => {
    const s = await setup();
    expect((await s.req('DELETE', '/api/admin/docker/containers/vigiarr?force=1')).statusCode).toBe(409);
    expect((await s.req('DELETE', '/api/admin/docker/containers/foo_bar_1?force=1')).statusCode).toBe(204);
    expect([...s.docker.containers.values()].some((c) => c.name === 'foo_bar_1')).toBe(false);
  });
  it('built-in networks are not deleted; others are', async () => {
    const s = await setup();
    expect((await s.req('DELETE', '/api/admin/docker/networks/bridge')).json()).toEqual({ error: 'builtin_network' });
    expect((await s.req('DELETE', '/api/admin/docker/networks/media_default')).statusCode).toBe(204);
    expect(s.docker.networks.has('media_default')).toBe(false);
  });
  it('create volume and network; duplicate → 409; invalid name → 400', async () => {
    const s = await setup();
    expect((await s.req('POST', '/api/admin/docker/volumes', { name: 'nuevo_datos' })).statusCode).toBe(204);
    expect(s.docker.volumes.has('nuevo_datos')).toBe(true);
    expect((await s.req('POST', '/api/admin/docker/volumes', { name: 'nuevo_datos' })).json()).toEqual({ error: 'name_taken' });
    expect((await s.req('POST', '/api/admin/docker/volumes', { name: 'mal nombre!' })).statusCode).toBe(400);
    expect((await s.req('POST', '/api/admin/docker/networks', { name: 'nueva_red' })).statusCode).toBe(204);
    expect(s.docker.networks.has('nueva_red')).toBe(true);
    expect((await s.req('POST', '/api/admin/docker/networks', { name: 'bridge' })).json()).toEqual({ error: 'name_taken' });
    const u = (await s.req('GET', '/api/admin/docker/usage')).json();
    expect(u.volumes.map((v: any) => v.name)).toContain('nuevo_datos');
    expect(u.networks.map((n: any) => n.name)).toContain('nueva_red');
  });
  it('deleting an image in use → 409', async () => {
    const s = await setup();
    s.docker.failNext('removeImage', Object.assign(new Error('image is being used'), { statusCode: 409 }));
    expect((await s.req('DELETE', '/api/admin/docker/images/sha256:unused')).statusCode).toBe(409);
  });
  it('metadata: add, important, url http only', async () => {
    const s = await setup();
    expect((await s.req('PATCH', '/api/admin/docker/containers/sonarr/meta', { status: 'visible', important: true })).statusCode).toBe(204);
    expect(getMeta(s.deps.db).get('sonarr')).toMatchObject({ status: 'visible', important: true });
    expect((await s.req('PATCH', '/api/admin/docker/containers/sonarr/meta', { url: 'javascript:alert(1)' })).statusCode).toBe(400);
  });
  it('metadata: several links (the first is the main one), http only and at most 6', async () => {
    const s = await setup();
    expect((await s.req('PATCH', '/api/admin/docker/containers/sonarr/meta', { links: ['http://192.168.1.2:8989', 'https://sonarr.example.com'] })).statusCode).toBe(204);
    expect(getMeta(s.deps.db).get('sonarr')?.links).toEqual(['http://192.168.1.2:8989', 'https://sonarr.example.com']);
    expect((await s.req('PATCH', '/api/admin/docker/containers/sonarr/meta', { links: ['javascript:alert(1)'] })).statusCode).toBe(400);
    expect((await s.req('PATCH', '/api/admin/docker/containers/sonarr/meta', { links: Array.from({ length: 7 }, (_, i) => `http://h:${i + 1}`) })).statusCode).toBe(400);
    expect((await s.req('PATCH', '/api/admin/docker/containers/sonarr/meta', { links: null })).statusCode).toBe(204);
    expect(getMeta(s.deps.db).get('sonarr')?.links).toBeNull();
  });
});
