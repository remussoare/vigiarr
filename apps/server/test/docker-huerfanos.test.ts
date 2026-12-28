import { describe, it, expect, beforeEach } from 'vitest';
import { makeApp } from './helpers.js';
import { demoDocker } from './docker-fixtures.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, ADMIN_PASS } from './auth-helpers.js';
import { updateBackups } from '../src/db/schema.js';
import { reconcileOrphans, removeKeepingData, tuning } from '../src/server/docker/leftovers.js';
import { eq } from 'drizzle-orm';
import { listAudit } from '../src/audit/log.js';
import { pruneExpiredBackups } from '../src/server/docker/update-run.js';
import { sweepTasks } from '../src/server/docker/sweeps.js';
import { activityFeed } from '../src/server/activity/store.js';

beforeEach(() => {
  tuning.retryDelayMs = 0;
});

async function setup(extra: (d: ReturnType<typeof demoDocker>) => void = () => undefined) {
  let now = 50_000_000;
  const docker = demoDocker();
  docker.self = 'ddd444ddd444';
  extra(docker);
  const ctx = await makeApp({ docker, clock: () => now });
  await createUser(ctx.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
  const cookie = await adminCookie(ctx.app);
  const req = (method: string, url: string, payload?: unknown) => ctx.app.inject({ method: method as 'GET', url, headers: { cookie }, payload: payload as object });
  const byName = (n: string) => [...docker.containers.values()].filter((c) => c.name === n);
  const calls = (m: string) => docker.calls.filter((c) => c.method === m);
  return { ...ctx, docker, req, byName, calls, advance: (ms: number) => (now += ms), now: () => now };
}

describe('C3: going back during an update in progress', () => {
  it('with the lock busy it responds busy without touching anything (nor deleting the "-vigiarr-old")', async () => {
    const s = await setup((d) => {
      d.add({ id: 'old000old000', name: 'sonarr-vigiarr-old', image: 'linuxserver/sonarr:latest', state: 'exited' });
    });
    const row = { container: 'sonarr', imageRef: 'vigiarr-backup/sonarr:1', imageId: 'sha256:x', createdAt: s.now() };
    s.deps.db.insert(updateBackups).values(row).run();
    s.deps.dockerLocks!.add('sonarr'); // another operation on sonarr is in progress
    const r = await s.req('POST', '/api/admin/docker/containers/sonarr/rollback');
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'busy' });
    expect(s.calls('removeContainer')).toHaveLength(0);
    expect(s.byName('sonarr-vigiarr-old')).toHaveLength(1);
    expect(s.byName('sonarr')).toHaveLength(1);
  });
});

const OLD_NAME = (n: string) => `${n}-vigiarr-old`;
const hex = (c: string) => c.repeat(64);

describe('C2: reconciling the "-vigiarr-old" with no operation in progress', () => {
  it('the new one is running and healthy: deletes the old one, without volumes', async () => {
    const s = await setup((d) => d.add({ id: 'old000old000', name: OLD_NAME('sonarr'), image: 'linuxserver/sonarr:latest', state: 'exited' }));
    const r = await reconcileOrphans(s.deps as never);
    expect(r).toEqual({ restored: [], removed: ['sonarr'], pending: [] });
    expect(s.byName(OLD_NAME('sonarr'))).toHaveLength(0);
    expect(s.byName('sonarr')[0].id).toBe('aaa111aaa111');
    const rm = s.calls('removeContainer');
    expect(rm).toHaveLength(1);
    expect(rm[0].args[1]).toEqual({ force: true });
  });

  it('the new one stayed in "created": deletes it, gives the name back to the original and starts it', async () => {
    const s = await setup((d) => {
      d.containers.delete('aaa111aaa111');
      d.add({ id: 'old000old000', name: OLD_NAME('sonarr'), image: 'linuxserver/sonarr:latest', state: 'exited' });
      d.add({ id: 'new000new000', name: 'sonarr', image: 'linuxserver/sonarr:latest', state: 'created' });
    });
    const r = await reconcileOrphans(s.deps as never);
    expect(r.restored).toEqual(['sonarr']);
    const [c] = s.byName('sonarr');
    expect(s.byName('sonarr')).toHaveLength(1);
    expect(c.id).toBe('old000old000');
    expect(c.state).toBe('running');
    expect(s.byName(OLD_NAME('sonarr'))).toHaveLength(0);
  });

  it('the new one worked and then stopped (by hand or from a failure): the old one is not restored, it stays in "Leftovers"', async () => {
    const s = await setup((d) => {
      d.containers.delete('aaa111aaa111');
      d.add({ id: 'old000old000', name: OLD_NAME('sonarr'), image: 'linuxserver/sonarr:3', state: 'exited' });
      // Updated, it did start and is now stopped: this is not a half-done update.
      d.add({ id: 'new000new000', name: 'sonarr', image: 'linuxserver/sonarr:4', state: 'exited' });
    });
    const r = await reconcileOrphans(s.deps as never);
    expect(r.restored).toEqual([]);
    expect(r.pending).toEqual(['sonarr']);
    expect(s.byName('sonarr')[0]).toMatchObject({ id: 'new000new000', state: 'exited' });
    expect(s.byName(OLD_NAME('sonarr'))).toHaveLength(1);
    // By hand from "Leftovers" it can be restored.
    const list = await s.req('GET', '/api/admin/docker/leftovers');
    expect(JSON.stringify(list.json())).toContain('restore');
  });

  it('the new one does not exist: renames the old one and starts it', async () => {
    const s = await setup((d) => {
      d.containers.delete('aaa111aaa111');
      d.add({ id: 'old000old000', name: OLD_NAME('sonarr'), image: 'linuxserver/sonarr:latest', state: 'exited' });
    });
    expect((await reconcileOrphans(s.deps as never)).restored).toEqual(['sonarr']);
    expect(s.byName('sonarr')[0]).toMatchObject({ id: 'old000old000', state: 'running' });
  });

  it('the new one is starting (unchecked) or with an operation in progress: touches nothing', async () => {
    const s = await setup((d) => {
      d.add({ id: 'old000old000', name: OLD_NAME('sonarr'), image: 'x', state: 'exited' });
      d.add({ id: 'old111old111', name: OLD_NAME('radarr'), image: 'x', state: 'exited' });
      d.containers.get('aaa111aaa111')!.health = 'starting';
    });
    s.deps.dockerLocks!.add('radarr');
    const r = await reconcileOrphans(s.deps as never);
    expect(r).toEqual({ restored: [], removed: [], pending: ['sonarr'] });
    expect(s.calls('removeContainer')).toHaveLength(0);
    expect(s.calls('renameContainer')).toHaveLength(0);
  });

  it('never touches the "-vigiarr-old" of Vigiarr itself', async () => {
    const s = await setup((d) => d.add({ id: 'old000old000', name: OLD_NAME('vigiarr'), image: 'x', state: 'exited', labels: { 'vigiarr.self': 'true' } }));
    const r = await reconcileOrphans(s.deps as never);
    expect(r).toEqual({ restored: [], removed: [], pending: [] });
    expect(s.byName(OLD_NAME('vigiarr'))).toHaveLength(1);
  });

  it('if it cannot delete the current one half-way, it does not rename (it would clash) and leaves it noted', async () => {
    const s = await setup((d) => {
      d.containers.delete('aaa111aaa111');
      d.add({ id: 'old000old000', name: OLD_NAME('sonarr'), image: 'x', state: 'exited' });
      d.add({ id: 'new000new000', name: 'sonarr', image: 'x', state: 'created' });
    });
    const orig = s.docker.removeContainer.bind(s.docker);
    s.docker.removeContainer = async () => { throw new Error('no se deja'); };
    const r = await reconcileOrphans(s.deps as never);
    s.docker.removeContainer = orig;
    expect(r.pending).toEqual(['sonarr']);
    expect(s.calls('renameContainer')).toHaveLength(0);
    expect(s.byName(OLD_NAME('sonarr'))).toHaveLength(1);
  });

  it('it is recorded in Activity with Spanish text', async () => {
    const s = await setup((d) => {
      d.containers.delete('aaa111aaa111');
      d.add({ id: 'old000old000', name: OLD_NAME('sonarr'), image: 'x', state: 'exited' });
    });
    await reconcileOrphans(s.deps as never);
    const feed = activityFeed(s.deps, 'admin', { historyLimit: 10 });
    expect(feed.history[0]).toMatchObject({ title: 'sonarr · Restored after an interrupted update', status: 'passed' });
  });
});

describe('C1: the old one that could not be deleted after a successful update', () => {
  it('retries the deletion and succeeds', async () => {
    const s = await setup();
    s.docker.failNext('removeContainer');
    const r = await s.req('POST', '/api/admin/docker/containers/sonarr/update');
    expect(r.statusCode).toBe(204);
    expect(s.byName(OLD_NAME('sonarr'))).toHaveLength(0);
    expect(s.calls('removeContainer').length).toBe(2);
  });

  it('if it does not succeed, it is noted and the reconciliation cleans it up', async () => {
    const s = await setup();
    const orig = s.docker.removeContainer.bind(s.docker);
    s.docker.removeContainer = async () => { throw new Error('ocupado'); };
    expect((await s.req('POST', '/api/admin/docker/containers/sonarr/update')).statusCode).toBe(204);
    expect(s.byName(OLD_NAME('sonarr'))).toHaveLength(1);
    s.docker.removeContainer = orig;
    const rec = await reconcileOrphans(s.deps as never);
    expect(rec.removed).toEqual(['sonarr']);
    expect(s.byName(OLD_NAME('sonarr'))).toHaveLength(0);
    expect(s.byName('sonarr')).toHaveLength(1);
  });
});

describe('C4: the new one does not start and cannot be deleted either', () => {
  it('does not rename, leaves the original running and gives the exact name of what remains', async () => {
    const s = await setup();
    s.docker.failNext('start'); // the new one does not start
    const orig = s.docker.removeContainer.bind(s.docker);
    s.docker.removeContainer = async () => { throw new Error('ocupado'); };
    const r = await s.req('POST', '/api/admin/docker/containers/sonarr/update');
    s.docker.removeContainer = orig;
    expect(r.statusCode).toBe(502);
    expect(r.json()).toMatchObject({ error: 'restore_incomplete', stuck: 'sonarr', original: OLD_NAME('sonarr') });
    expect(r.json().detail).toContain('«sonarr»');
    expect(r.json().detail).toContain('«sonarr-vigiarr-old»');
    // The rename back would have clashed: it is not attempted.
    expect(s.calls('renameContainer').filter((c) => c.args[1] === 'sonarr')).toHaveLength(0);
    expect(s.byName(OLD_NAME('sonarr'))[0]).toMatchObject({ id: 'aaa111aaa111', state: 'running' });
    // The reconciliation resolves it afterwards: the new one is in "created".
    const rec = await reconcileOrphans(s.deps as never);
    expect(rec.restored).toEqual(['sonarr']);
    expect(s.byName('sonarr')).toHaveLength(1);
    expect(s.byName('sonarr')[0].id).toBe('aaa111aaa111');
  });

  it('if deleting the new one fails once, it retries and goes back normally', async () => {
    const s = await setup();
    s.docker.failNext('start');
    // First removeContainer (the new one's) fails once: the retry deletes it.
    const orig = s.docker.removeContainer.bind(s.docker);
    let n = 0;
    s.docker.removeContainer = async (id, o) => { if (n++ === 0) throw new Error('ocupado'); return orig(id, o); };
    const r = await s.req('POST', '/api/admin/docker/containers/sonarr/update');
    expect(r.statusCode).toBe(502);
    expect(s.byName('sonarr')).toHaveLength(1);
    expect(s.byName('sonarr')[0]).toMatchObject({ id: 'aaa111aaa111', state: 'running' });
  });
});

describe('Volumes in an update', () => {
  const anon = hex('a');
  const withVolumes = (d: ReturnType<typeof demoDocker>) => {
    const sonarr = d.containers.get('aaa111aaa111')!;
    sonarr.inspect = {
      HostConfig: { Binds: ['sonarr_config:/config'] },
      Mounts: [
        { Type: 'volume', Name: 'sonarr_config', Source: '/v/sonarr_config', Destination: '/config', RW: true },
        { Type: 'volume', Name: anon, Source: `/v/${anon}`, Destination: '/anon', RW: true },
      ],
    };
    d.volumes.set('sonarr_config', { Name: 'sonarr_config', UsageData: { Size: 1, RefCount: 1 } });
    d.volumes.set(anon, { Name: anon, UsageData: { Size: 1, RefCount: 1 } });
    d.volumes.set('otro_proyecto_datos', { Name: 'otro_proyecto_datos', UsageData: { Size: 1, RefCount: 0 } });
  };

  it('the new one mounts the same volumes, anonymous ones included, and none is deleted or pruned', async () => {
    const s = await setup(withVolumes);
    expect((await s.req('POST', '/api/admin/docker/containers/sonarr/update')).statusCode).toBe(204);
    const created = s.calls('createContainer')[0].args[0] as { HostConfig: { Binds?: string[]; Mounts?: { Source: string; Target: string }[] } };
    expect(created.HostConfig.Binds).toEqual(['sonarr_config:/config']);
    expect(created.HostConfig.Mounts).toEqual([{ Type: 'volume', Source: anon, Target: '/anon' }]);
    expect(s.calls('pruneVolumes')).toHaveLength(0);
    expect(s.calls('removeVolume')).toHaveLength(0);
    expect(s.docker.volumes.has(anon)).toBe(true);
    expect(s.docker.volumes.has('otro_proyecto_datos')).toBe(true);
    expect(s.calls('removeContainer').every((c) => !(c.args[1] as { volumes?: boolean }).volumes)).toBe(true);
  });

  it('going back and the leftovers cleanup also do not ask to delete volumes', async () => {
    const s = await setup((d) => {
      withVolumes(d);
      d.add({ id: 'old000old000', name: OLD_NAME('sonarr'), image: 'x', state: 'exited' });
    });
    await s.req('POST', '/api/admin/docker/containers/sonarr/update');
    await s.req('POST', '/api/admin/docker/containers/sonarr/rollback');
    expect(s.calls('removeContainer').every((c) => !(c.args[1] as { volumes?: boolean }).volumes)).toBe(true);
    expect(s.calls('pruneVolumes')).toHaveLength(0);
  });

  it('only deletes the old one\'s anonymous volumes that the new one does not mount, never the named ones', async () => {
    const viejo = { Id: 'v', Mounts: [{ Type: 'volume', Name: hex('a'), Destination: '/a' }, { Type: 'volume', Name: hex('c'), Destination: '/c' }, { Type: 'volume', Name: 'datos', Destination: '/d' }, { Type: 'bind', Source: '/srv', Destination: '/s' }] };
    const nuevo = { Id: 'n', Mounts: [{ Type: 'volume', Name: hex('a'), Destination: '/a' }] };
    const removed: string[] = [];
    const d = {
      inspectContainer: async (id: string) => (id === 'v' ? viejo : nuevo),
      removeContainer: async () => undefined,
      removeVolume: async (n: string) => void removed.push(n),
    };
    await removeKeepingData(d as never, 'v', 'n');
    expect(removed).toEqual([hex('c')]);
    removed.length = 0;
    await removeKeepingData(d as never, 'v'); // without knowing who is still around, it deletes no volumes
    expect(removed).toEqual([]);
  });
});

describe('C7: vigiarr-backup image copies', () => {
  const tags = (s: Awaited<ReturnType<typeof setup>>) => [...s.docker.images.values()].flatMap((i) => i.RepoTags).filter((t) => t.startsWith('vigiarr-backup/'));
  const row = (s: Awaited<ReturnType<typeof setup>>, container: string) => s.deps.db.select().from(updateBackups).where(eq(updateBackups.container, container)).get();

  it('when creating a new backup it removes the tag of the previous one of the same container', async () => {
    const s = await setup();
    await s.req('POST', '/api/admin/docker/containers/sonarr/update');
    const first = row(s, 'sonarr')!.imageRef;
    s.advance(1000);
    await s.req('POST', '/api/admin/docker/containers/sonarr/update');
    const second = row(s, 'sonarr')!.imageRef;
    expect(second).not.toBe(first);
    expect(tags(s)).toEqual([second]);
  });

  it('does not remove the tag if it is the current backup of another container', async () => {
    const s = await setup();
    await s.req('POST', '/api/admin/docker/containers/sonarr/update');
    const first = row(s, 'sonarr')!.imageRef;
    s.deps.db.insert(updateBackups).values({ container: 'otro', imageRef: first, imageId: row(s, 'sonarr')!.imageId, createdAt: s.now() }).run();
    s.advance(1000);
    await s.req('POST', '/api/admin/docker/containers/sonarr/update');
    expect(tags(s)).toContain(first);
  });

  it('deletes rows older than 14 days and their tags; keeps the recent ones', async () => {
    const s = await setup();
    await s.req('POST', '/api/admin/docker/containers/sonarr/update');
    const old = row(s, 'sonarr')!.imageRef;
    s.deps.db.insert(updateBackups).values({ container: 'radarr', imageRef: 'vigiarr-backup/radarr:9', imageId: 'sha256:r', createdAt: s.now() + 20 * 24 * 3600_000 }).run();
    s.docker.images.set('sha256:r', { Id: 'sha256:r', RepoTags: ['vigiarr-backup/radarr:9'], RepoDigests: [], Size: 1, Created: 0 });
    s.advance(15 * 24 * 3600_000);
    await pruneExpiredBackups(s.deps as never);
    expect(row(s, 'sonarr')).toBeUndefined();
    expect(tags(s)).not.toContain(old);
    expect(row(s, 'radarr')).toBeTruthy();
    expect(tags(s)).toContain('vigiarr-backup/radarr:9');
  });
});

describe('Forgotten tasks', () => {
  const task = (id: string, name: string, state: string, ageMin: number, nowMs: number) =>
    ({ id, name, image: 'vigiarr-tools', state, labels: { 'vigiarr.task': 'true' }, createdAt: Math.floor(nowMs / 1000) - ageMin * 60 });

  it('on startup deletes all the tasks except the running, recent self-update helper', async () => {
    const s = await setup();
    const t = s.now();
    s.docker.add(task('t1t1t1t1t1t1', 'vigiarr-task-1', 'exited', 1, t));
    s.docker.add(task('t2t2t2t2t2t2', 'vigiarr-update-111', 'running', 5, t)); // watches over the new panel
    s.docker.add(task('t3t3t3t3t3t3', 'vigiarr-update-222', 'running', 40, t)); // hung
    s.docker.add(task('t4t4t4t4t4t4', 'vigiarr-update-333', 'exited', 2, t)); // it already finished
    const removed = await sweepTasks(s.deps as never, 'boot');
    expect(removed.sort()).toEqual(['vigiarr-task-1', 'vigiarr-update-222', 'vigiarr-update-333']);
    expect(s.byName('vigiarr-update-111')).toHaveLength(1);
  });

  it('periodic: only those stopped for more than 10 min', async () => {
    const s = await setup();
    const t = s.now();
    s.docker.add(task('t1t1t1t1t1t1', 'vigiarr-task-1', 'exited', 30, t));
    s.docker.add(task('t2t2t2t2t2t2', 'vigiarr-task-2', 'created', 11, t));
    s.docker.add(task('t3t3t3t3t3t3', 'vigiarr-task-3', 'exited', 3, t));
    s.docker.add(task('t4t4t4t4t4t4', 'vigiarr-task-4', 'running', 90, t));
    const removed = await sweepTasks(s.deps as never, 'periodic');
    expect(removed.sort()).toEqual(['vigiarr-task-1', 'vigiarr-task-2']);
  });
});

describe('Leftovers: list and administrator actions', () => {
  const compose = (p: string, s: string) => ({ 'com.docker.compose.project': p, 'com.docker.compose.service': s });
  const lista = async (s: Awaited<ReturnType<typeof setup>>) => (await s.req('GET', '/api/admin/docker/leftovers')).json().items as { name: string; kind: string; actions: string[]; state: string; base?: string }[];

  it('lists the "-vigiarr-old", the stopped tasks and the compose leftovers, and nothing else', async () => {
    const s = await setup((d) => {
      d.add({ id: 'old000old000', name: OLD_NAME('sonarr'), image: 'x', state: 'exited' });
      d.add({ id: 't1t1t1t1t1t1', name: 'vigiarr-task-1', image: 'tools', state: 'exited', labels: { 'vigiarr.task': 'true' } });
      d.add({ id: 't2t2t2t2t2t2', name: 'vigiarr-update-5', image: 'tools', state: 'running', labels: { 'vigiarr.task': 'true' } });
      d.add({ id: 'c1c1c1c1c1c1', name: 'a1b2c3d4e5f6_radarr', image: 'x', state: 'exited', labels: compose('media', 'radarr') });
      d.add({ id: 'c2c2c2c2c2c2', name: 'deadbeef0000_otra', image: 'x', state: 'exited', labels: compose('media', 'otra') }); // no sibling: not a leftover
    });
    const items = await lista(s);
    expect(items.map((i) => `${i.kind}:${i.name}`).sort()).toEqual(['compose:a1b2c3d4e5f6_radarr', 'old:sonarr-vigiarr-old', 'task:vigiarr-task-1']);
    expect(items.find((i) => i.kind === 'old')!.actions).toEqual(['delete']); // the current one is healthy: delete only
    expect(items.find((i) => i.kind === 'compose')!.actions).toEqual([]); // only to review by hand
  });

  it('offers to restore when the current one is not running, and restores it', async () => {
    const s = await setup((d) => {
      d.containers.get('aaa111aaa111')!.state = 'created';
      d.add({ id: 'old000old000', name: OLD_NAME('sonarr'), image: 'x', state: 'exited' });
    });
    expect((await lista(s)).find((i) => i.kind === 'old')!.actions).toEqual(['delete', 'restore']);
    expect((await s.req('POST', `/api/admin/docker/leftovers/${OLD_NAME('sonarr')}/restore`)).statusCode).toBe(204);
    expect(s.byName('sonarr')[0]).toMatchObject({ id: 'old000old000', state: 'running' });
    expect(s.byName(OLD_NAME('sonarr'))).toHaveLength(0);
  });

  it('deletes a "-vigiarr-old" and a task; does not do what is not offered; respects the lock', async () => {
    const s = await setup((d) => {
      d.add({ id: 'old000old000', name: OLD_NAME('sonarr'), image: 'x', state: 'exited' });
      d.add({ id: 't1t1t1t1t1t1', name: 'vigiarr-task-1', image: 'tools', state: 'exited', labels: { 'vigiarr.task': 'true' } });
    });
    // The current one is healthy: restoring is not offered.
    expect((await s.req('POST', `/api/admin/docker/leftovers/${OLD_NAME('sonarr')}/restore`)).json()).toEqual({ error: 'not_allowed' });
    // Any container is not a leftover.
    expect((await s.req('POST', '/api/admin/docker/leftovers/radarr/delete')).statusCode).toBe(404);
    // Operation in progress on sonarr: nothing is touched.
    s.deps.dockerLocks!.add('sonarr');
    expect((await s.req('POST', `/api/admin/docker/leftovers/${OLD_NAME('sonarr')}/delete`)).json()).toEqual({ error: 'busy' });
    expect(s.byName(OLD_NAME('sonarr'))).toHaveLength(1);
    s.deps.dockerLocks!.delete('sonarr');
    expect((await s.req('POST', `/api/admin/docker/leftovers/${OLD_NAME('sonarr')}/delete`)).statusCode).toBe(204);
    expect((await s.req('POST', '/api/admin/docker/leftovers/vigiarr-task-1/delete')).statusCode).toBe(204);
    expect(s.byName(OLD_NAME('sonarr'))).toHaveLength(0);
    expect(s.byName('vigiarr-task-1')).toHaveLength(0);
    expect(s.byName('sonarr')).toHaveLength(1);
    const rmCalls = s.calls('removeContainer');
    expect(rmCalls.filter((c) => c.args[0] !== 'vigiarr-task-1').every((c) => !(c.args[1] as { volumes?: boolean }).volumes)).toBe(true);
    expect(rmCalls.find((c) => c.args[0] === 'vigiarr-task-1')?.args[1]).toMatchObject({ volumes: true });
    expect(listAudit(s.deps.db, { limit: 5 }).filter((a) => a.action === 'docker.recover' && a.userId)).toHaveLength(2);
  });

  it('administrator only', async () => {
    const s = await setup();
    const r = await s.app.inject({ method: 'GET', url: '/api/admin/docker/leftovers' });
    expect([401, 403]).toContain(r.statusCode);
  });
});
