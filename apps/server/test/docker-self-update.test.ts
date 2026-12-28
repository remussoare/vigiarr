import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { demoDocker } from './docker-fixtures.js';
import { FakeDocker } from '../src/server/docker/fake.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, ADMIN_PASS } from './auth-helpers.js';
import { activityRuns, updateBackups } from '../src/db/schema.js';
import { reconcileActivityRuns, startActivityRun } from '../src/server/activity/store.js';
import { runSwapSteps, type SwapSpec } from '../src/server/self-update/swap.js';

const NOW = 50_000_000;
const A = `sha256:${'a'.repeat(64)}`;

function swapDocker() {
  const docker = new FakeDocker([{ id: 'oldid0000001', name: 'vigiarr', image: 'oldimg', ports: [] }]);
  docker.add({ id: 'helpid0000002', name: 'vigiarr-update-1', image: 'newimg' });
  return docker;
}
function swapSpec(): SwapSpec {
  return {
    oldId: 'oldid0000001', oldName: 'vigiarr', oldSuffix: '-vigiarr-old', image: 'newimg',
    create: { name: 'vigiarr', Image: 'newimg' }, extraNetworks: [], helperName: 'vigiarr-update-1', healthTimeoutMs: 1000,
  };
}
const names = (d: FakeDocker) => [...d.containers.values()].map((c) => c.name).sort();

describe('helper swap', () => {
  it('stops, renames, creates, starts and deletes itself; the old one stays stopped', async () => {
    const docker = swapDocker();
    const logs: string[] = [];
    await runSwapSteps(docker, swapSpec(), (m) => logs.push(m));
    expect(names(docker)).toEqual(['vigiarr', 'vigiarr-vigiarr-old']);
    const current = [...docker.containers.values()].find((c) => c.name === 'vigiarr')!;
    expect(current.state).toBe('running');
    expect(current.id).not.toBe('oldid0000001');
    expect(docker.containers.get('oldid0000001')!.state).toBe('exited');
    expect(logs[0]).toBe('Parar vigiarr');
    expect(logs.at(-1)).toBe('Listo');
  });

  it('if creating fails, it goes back on its own and the original keeps running', async () => {
    const docker = swapDocker();
    docker.failNext('createContainer');
    await expect(runSwapSteps(docker, swapSpec())).rejects.toThrow();
    // The helper is also deleted when it fails (before, it stayed stopped forever).
    expect(names(docker)).toEqual(['vigiarr']);
    const current = [...docker.containers.values()].find((c) => c.name === 'vigiarr')!;
    expect(current.id).toBe('oldid0000001');
    expect(current.state).toBe('running');
  });
});

describe('helper swap: orphans', () => {
  it('the old one stays stopped with the "no" policy; if it fails, it recovers its own', async () => {
    const docker = swapDocker();
    docker.containers.get('oldid0000001')!.restartPolicy = 'unless-stopped';
    const spec = { ...swapSpec(), create: { name: 'vigiarr', Image: 'newimg', HostConfig: { RestartPolicy: { Name: 'unless-stopped' } } } };
    await runSwapSteps(docker, spec);
    expect(docker.containers.get('oldid0000001')!.restartPolicy).toBe('no');

    const d2 = swapDocker();
    d2.containers.get('oldid0000001')!.restartPolicy = 'unless-stopped';
    d2.failNext('createContainer');
    await expect(runSwapSteps(d2, spec)).rejects.toThrow();
    expect(d2.containers.get('oldid0000001')!.restartPolicy).toBe('unless-stopped');
    expect(d2.containers.get('oldid0000001')!).toMatchObject({ name: 'vigiarr', state: 'running' });
  });

  it('if it already fails on stopping or renaming, the original starts again and the helper is deleted', async () => {
    const docker = swapDocker();
    docker.failNext('renameContainer');
    await expect(runSwapSteps(docker, swapSpec())).rejects.toThrow();
    expect(names(docker)).toEqual(['vigiarr']);
    expect(docker.containers.get('oldid0000001')!.state).toBe('running');
  });
});

async function launchApp() {
  const docker = demoDocker();
  docker.self = 'ddd444ddd444';
  const { app, deps } = await makeApp({ docker, clock: () => NOW });
  await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
  const cookie = await adminCookie(app);
  return { app, deps, docker, cookie };
}

describe('launch self-update', () => {
  it('update → 202, creates the helper and leaves the run in progress; second → busy', async () => {
    const { app, deps, docker, cookie } = await launchApp();
    const r = await app.inject({ method: 'POST', url: '/api/admin/self-update/update', headers: { cookie } });
    expect(r.statusCode).toBe(202);
    const helper = [...docker.containers.values()].find((c) => c.name.startsWith('vigiarr-update-'));
    expect(helper).toBeTruthy();
    expect(helper!.labels).toMatchObject({ 'vigiarr.task': 'true' });
    const run = deps.db.select().from(activityRuns).get()!;
    expect(run).toMatchObject({ kind: 'update', status: 'running', target: 'container:vigiarr', by: 'admin' });
    expect(run.steps!.map((s) => s.label)).toEqual(['Download the new image', 'Launch the helper', 'Waiting for the new panel']);
    // The current image is protected from cleanup.
    expect(deps.db.select().from(updateBackups).all().map((b) => b.container)).toContain('vigiarr');
    const busy = await app.inject({ method: 'POST', url: '/api/admin/self-update/update', headers: { cookie } });
    expect(busy.json()).toEqual({ error: 'busy' });
  });

  it('deletes the previous leftover when starting', async () => {
    const { app, docker, cookie } = await launchApp();
    docker.add({ id: 'oldid0000009', name: 'vigiarr-vigiarr-old', image: 'oldimg' });
    const r = await app.inject({ method: 'POST', url: '/api/admin/self-update/update', headers: { cookie } });
    expect(r.statusCode).toBe(202);
    expect(names(docker)).not.toContain('vigiarr-vigiarr-old');
  });

  it('rollback without a backup → 409', async () => {
    const { app, cookie } = await launchApp();
    const rb = await app.inject({ method: 'POST', url: '/api/admin/self-update/rollback', headers: { cookie } });
    expect(rb.statusCode).toBe(409);
    expect(rb.json()).toEqual({ error: 'no_backup' });
  });

  it('rollback with a backup → 202', async () => {
    const { app, deps, docker, cookie } = await launchApp();
    docker.images.set(A, { Id: A, RepoTags: ['prev:1'], RepoDigests: [], Size: 1, Created: 0, Architecture: 'amd64', Os: 'linux' });
    deps.db.insert(updateBackups).values({ container: 'vigiarr', imageRef: 'prev:1', imageId: A, createdAt: NOW }).run();
    const r = await app.inject({ method: 'POST', url: '/api/admin/self-update/rollback', headers: { cookie } });
    expect(r.statusCode).toBe(202);
    expect(r.json()).toEqual({ started: true });
  });

  it('restart → 202 and triggers docker.restart on the self container', async () => {
    const { app, docker, cookie } = await launchApp();
    let restartedId: string | null = null;
    const origRestart = docker.restart.bind(docker);
    docker.restart = async (id: string) => {
      restartedId = id;
      return origRestart(id);
    };
    const r = await app.inject({ method: 'POST', url: '/api/admin/self-update/restart', headers: { cookie } });
    expect(r.statusCode).toBe(202);
    expect(r.json()).toEqual({ started: true });
    await new Promise((res) => setTimeout(res, 350));
    expect(restartedId).toBe('ddd444ddd444');
  });
});

describe('reconciliation on startup', () => {
  it('self-update with expected digest → success; another run → interrupted', async () => {
    const docker = demoDocker();
    docker.self = 'ddd444ddd444';
    const { deps } = await makeApp({ docker, clock: () => NOW });
    docker.images.set(A, { Id: A, RepoTags: ['ghcr.io/vigiarr/vigiarr:latest'], RepoDigests: [], Size: 1, Created: 0, Architecture: 'amd64', Os: 'linux' });
    docker.containers.get('ddd444ddd444')!.imageId = A;
    const run = startActivityRun(deps, { kind: 'update', target: 'container:vigiarr', userId: 1, by: 'admin', details: { expectedDigest: A, fromDigest: `sha256:${'b'.repeat(64)}` } });
    run.step('Launch the helper');
    const other = startActivityRun(deps, { kind: 'clean', target: 'docker', userId: 1, by: 'admin' });
    other.step('Delete unused images');
    const { closed } = await reconcileActivityRuns({ ...deps, docker });
    expect(closed).toBe(2);
    const rows = new Map(deps.db.select().from(activityRuns).all().map((r) => [r.target + r.kind, r]));
    expect(rows.get('container:vigiarrupdate')).toMatchObject({ status: 'passed' });
    expect(rows.get('dockerclean')).toMatchObject({ status: 'failed', error: 'interrupted by restart' });
  });
});
