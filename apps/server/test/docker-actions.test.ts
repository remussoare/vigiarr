import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { demoDocker } from './docker-fixtures.js';
import { createUser } from '../src/users/repo.js';
import { loginCookie, FAMILY_PASS } from './auth-helpers.js';
import { listAudit } from '../src/audit/log.js';

async function setup() {
  const docker = demoDocker();
  docker.self = 'ddd444ddd444';
  const ctx = await makeApp({ docker });
  const ana = await createUser(ctx.deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
  const cookie = await loginCookie(ctx.app, 'ana', FAMILY_PASS);
  const post = (url: string) => ctx.app.inject({ method: 'POST', url, headers: { cookie } });
  return { ...ctx, docker, ana, post };
}

describe('container actions', () => {
  it('family users can stop and start, and it is audited', async () => {
    const s = await setup();
    expect((await s.post('/api/server/containers/sonarr/stop')).statusCode).toBe(204);
    expect(s.docker.containers.get('aaa111aaa111')!.state).toBe('exited');
    expect((await s.post('/api/server/containers/sonarr/start')).statusCode).toBe(204);
    expect(s.docker.containers.get('aaa111aaa111')!.state).toBe('running');
    expect((await s.post('/api/server/containers/sonarr/restart')).statusCode).toBe(204);
    const a = listAudit(s.deps.db, { limit: 5 });
    expect(a.map((x) => x.action)).toEqual(['docker.restart', 'docker.start', 'docker.stop']);
    expect(a[0]).toMatchObject({ userId: s.ana.id, target: 'container:sonarr' });
    expect(s.deps.panelActions!.get('sonarr')?.action).toBe('restart');
  });
  it('Vigiarr itself cannot be stopped or restarted', async () => {
    const s = await setup();
    for (const a of ['stop', 'restart']) {
      const r = await s.post(`/api/server/containers/vigiarr/${a}`);
      expect(r.statusCode).toBe(409);
      expect(r.json()).toEqual({ error: 'self_protected' });
    }
    expect(s.docker.containers.get('ddd444ddd444')!.state).toBe('running');
  });
  it('restarting a stack only touches its containers', async () => {
    const s = await setup();
    expect((await s.post('/api/server/stacks/media/restart')).statusCode).toBe(204);
    const restarted = s.docker.calls.filter((c) => c.method === 'restart').map((c) => c.args[0]);
    expect(restarted.sort()).toEqual(['aaa111aaa111', 'bbb222bbb222']);
    expect((await s.post('/api/server/stacks/vigiarr/restart')).statusCode).toBe(204);
    expect(s.docker.calls.filter((c) => c.method === 'restart')).toHaveLength(2);
  });
  it('unknown → 404; invalid action → 404; Docker down → 503', async () => {
    const s = await setup();
    expect((await s.post('/api/server/containers/nada/stop')).statusCode).toBe(404);
    expect((await s.post('/api/server/containers/sonarr/delete')).statusCode).toBe(404);
    s.docker.available = false;
    const r = await s.post('/api/server/containers/sonarr/stop');
    expect(r.statusCode).toBe(503);
    expect(r.json()).toEqual({ error: 'docker_unavailable' });
  });
});
