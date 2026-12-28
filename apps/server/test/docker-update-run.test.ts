import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { demoDocker } from './docker-fixtures.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, ADMIN_PASS } from './auth-helpers.js';
import { listAudit } from '../src/audit/log.js';
import { imageUpdates } from '../src/db/schema.js';
import { getUpdates } from '../src/server/docker/updates.js';

const PUBLISHED = `sha256:${'d'.repeat(64)}`;

async function setup() {
  let now = 50_000_000;
  const docker = demoDocker();
  docker.self = 'ddd444ddd444';
  docker.containers.get('aaa111aaa111')!.env = ['TZ=Europe/Madrid'];
  docker.containers.get('aaa111aaa111')!.networks = ['media_default', 'proxy'];
  const ctx = await makeApp({ docker, clock: () => now });
  await createUser(ctx.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
  const cookie = await adminCookie(ctx.app);
  const post = (u: string) => ctx.app.inject({ method: 'POST', url: u, headers: { cookie } });
  const byName = (n: string) => [...docker.containers.values()].filter((c) => c.name === n);
  return { ...ctx, docker, post, byName, advance: (ms: number) => (now += ms) };
}

describe('update', () => {
  it('recreates with the same configuration and leaves a backup', async () => {
    const s = await setup();
    const r = await s.post('/api/admin/docker/containers/sonarr/update');
    expect(r.statusCode).toBe(204);
    const [c] = s.byName('sonarr');
    expect(s.byName('sonarr')).toHaveLength(1);
    expect(c.id).not.toBe('aaa111aaa111');
    expect(c.state).toBe('running');
    expect(c.labels).toMatchObject({ 'com.docker.compose.project': 'media', 'com.docker.compose.service': 'sonarr' });
    expect(c.ports).toEqual([{ private: 8989, public: 8989, type: 'tcp' }]);
    expect(c.env).toEqual(['TZ=Europe/Madrid']);
    expect(c.networks!.sort()).toEqual(['media_default', 'proxy']);
    expect(s.byName('sonarr-vigiarr-old')).toHaveLength(0);
    const rmCall = s.docker.calls.find((x) => x.method === 'removeContainer' && x.args[0] === 'aaa111aaa111');
    // The volumes are mounted by the new one: they are neither requested with the deletion nor pruned in general.
    expect(rmCall?.args[1]).toEqual({ force: true });
    expect(s.docker.calls.some((x) => x.method === 'pruneVolumes')).toBe(false);
    expect(s.docker.calls.some((x) => x.method === 'pull' && x.args[0] === 'linuxserver/sonarr:latest')).toBe(true);
    expect(s.docker.calls.find((x) => x.method === 'tagImage')!.args[1]).toBe('vigiarr-backup/sonarr');
    expect(listAudit(s.deps.db, { limit: 3 })[0].action).toBe('docker.update');
  });

  it('if the new one does not start, the original is running again under its name', async () => {
    const s = await setup();
    s.docker.failNext('start');
    const r = await s.post('/api/admin/docker/containers/sonarr/update');
    expect(r.statusCode).toBe(502);
    const [c] = s.byName('sonarr');
    expect(s.byName('sonarr')).toHaveLength(1);
    expect(c.id).toBe('aaa111aaa111');
    expect(c.state).toBe('running');
    expect(s.byName('sonarr-vigiarr-old')).toHaveLength(0);
    expect(s.deps.dockerLocks!.has('sonarr')).toBe(false);
  });

  it('going back uses the backup image; without a current backup → 409', async () => {
    const s = await setup();
    await s.post('/api/admin/docker/containers/sonarr/update');
    const r = await s.post('/api/admin/docker/containers/sonarr/rollback');
    expect(r.statusCode).toBe(204);
    expect(String(s.byName('sonarr')[0].image)).toMatch(/^vigiarr-backup\/sonarr:/);
    s.advance(15 * 24 * 3600_000);
    const r2 = await s.post('/api/admin/docker/containers/sonarr/rollback');
    expect(r2.statusCode).toBe(409);
    expect(r2.json()).toEqual({ error: 'no_backup' });
    expect((await s.post('/api/admin/docker/containers/radarr/rollback')).json()).toEqual({ error: 'no_backup' });
  });

  it('after updating, the new-version alert disappears (local digest = published)', async () => {
    const s = await setup();
    // The registry published PUBLISHED; the local image was another one → there was an alert.
    s.deps.db.insert(imageUpdates).values({ image: 'linuxserver/sonarr:latest', localDigest: `sha256:${'a'.repeat(64)}`, remoteDigest: PUBLISHED, status: 'available', checkedAt: 1000 }).run();
    // After the pull, the new image is exactly the published one.
    s.docker.pull = async (ref: string) => {
      for (const img of s.docker.images.values()) img.RepoTags = img.RepoTags.filter((t) => t !== ref);
      s.docker.images.set(PUBLISHED, { Id: PUBLISHED, RepoTags: [ref], RepoDigests: [], Size: 120, Created: 1, Architecture: 'amd64', Os: 'linux' });
    };
    expect((await s.post('/api/admin/docker/containers/sonarr/update')).statusCode).toBe(204);
    expect(getUpdates(s.deps.db).get('linuxserver/sonarr:latest')?.status).toBe('up_to_date');
  });

  it('Vigiarr itself is not updated', async () => {
    const s = await setup();
    const r = await s.post('/api/admin/docker/containers/vigiarr/update');
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'self_protected' });
  });
});
