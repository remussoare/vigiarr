import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { FakeDocker } from '../src/server/docker/fake.js';
import { demoDocker } from './docker-fixtures.js';
import { createUser } from '../src/users/repo.js';
import { loginCookie, FAMILY_PASS } from './auth-helpers.js';
import { startDockerWatcher } from '../src/server/docker/watcher.js';
import { listEvents } from '../src/events/store.js';
import { listAudit } from '../src/audit/log.js';
import { selfIdFromMountinfo } from '../src/server/docker/dockerode.js';

async function famApp(docker: FakeDocker) {
  const ctx = await makeApp({ docker });
  await createUser(ctx.deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
  const cookie = await loginCookie(ctx.app, 'ana', FAMILY_PASS);
  return { ...ctx, post: (u: string) => ctx.app.inject({ method: 'POST', url: u, headers: { cookie } }) };
}

describe('review T4–T6', () => {
  it('I1: cannot act on task containers, the old one of an update or a blocked one', async () => {
    const d = demoDocker();
    d.add({ id: 'ttt999ttt999', name: 'vigiarr-task-1', image: 'vigiarr-tools', labels: { 'vigiarr.task': 'true' } });
    d.add({ id: 'ooo888ooo888', name: 'sonarr-vigiarr-old', image: 'linuxserver/sonarr', state: 'exited' });
    const s = await famApp(d);
    for (const n of ['vigiarr-task-1', 'sonarr-vigiarr-old']) {
      const r = await s.post(`/api/server/containers/${n}/start`);
      expect(r.statusCode, n).toBe(409);
      expect(r.json()).toEqual({ error: 'protected' });
    }
    s.deps.dockerLocks!.add('radarr');
    expect((await s.post('/api/server/containers/radarr/restart')).json()).toEqual({ error: 'busy' });
  });

  it('I2: the vigiarr.self label protects even without HOSTNAME; and the id is detected from mountinfo', async () => {
    const d = demoDocker();
    d.containers.get('ddd444ddd444')!.labels!['vigiarr.self'] = 'true';
    const s = await famApp(d);
    expect((await s.post('/api/server/containers/vigiarr/stop')).statusCode).toBe(409);
    const id = 'a'.repeat(64);
    expect(selfIdFromMountinfo(`1 2 0:3 /var/lib/docker/containers/${id}/hostname /etc/hostname rw - ext4 /dev/x rw`)).toBe(id);
    expect(selfIdFromMountinfo('nada que ver')).toBeNull();
  });

  it('I3: stopping one that is already stopped responds 204; if it disappears, 404; the stack audits even if it fails half-way', async () => {
    const d = demoDocker();
    const s = await famApp(d);
    d.failNext('stop', Object.assign(new Error('container already stopped'), { statusCode: 304 }));
    expect((await s.post('/api/server/containers/sonarr/stop')).statusCode).toBe(204);
    d.failNext('stop', Object.assign(new Error('no such container'), { statusCode: 404 }));
    expect((await s.post('/api/server/containers/sonarr/stop')).statusCode).toBe(404);
    d.failNext('restart', Object.assign(new Error('boom'), { statusCode: 500 }));
    const r = await s.post('/api/server/stacks/media/restart');
    expect(r.statusCode).toBe(502);
    expect(listAudit(s.deps.db, { limit: 5 }).find((a) => a.action === 'docker.stack_restart')).toBeTruthy();
  });

  it('I5: task containers and exits with code 0 do not generate crashes', async () => {
    const d = demoDocker();
    const { deps } = await makeApp({ docker: d });
    const w = startDockerWatcher(deps, { publishDelayMs: 5 });
    d.emit({ Action: 'create', Actor: { ID: 'x', Attributes: { name: 'vigiarr-task-2', 'vigiarr.task': 'true' } } });
    d.emit({ Action: 'die', Actor: { ID: 'x', Attributes: { name: 'vigiarr-task-2', 'vigiarr.task': 'true', exitCode: '1' } } });
    d.emit({ Action: 'die', Actor: { ID: 'y', Attributes: { name: 'sonarr', exitCode: '0' } } });
    await new Promise((r) => setTimeout(r, 20));
    expect(listEvents(deps.db, { limit: 10 }).map((e) => e.type)).not.toContain('container.died');
    expect(listEvents(deps.db, { limit: 10 }).map((e) => e.type)).not.toContain('container.new');
    w.stop();
  });

  it('minor: an action that fails does not flag a panel action', async () => {
    const d = demoDocker();
    const s = await famApp(d);
    d.failNext('stop', Object.assign(new Error('boom'), { statusCode: 500 }));
    await s.post('/api/server/containers/sonarr/stop');
    expect(s.deps.panelActions!.has('sonarr')).toBe(false);
  });
});
