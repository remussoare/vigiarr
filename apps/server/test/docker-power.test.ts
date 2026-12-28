import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { demoDocker } from './docker-fixtures.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, loginCookie, ADMIN_PASS, FAMILY_PASS } from './auth-helpers.js';

async function setup() {
  const docker = demoDocker();
  docker.self = 'ddd444ddd444';
  const ctx = await makeApp({ docker });
  await createUser(ctx.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
  await createUser(ctx.deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
  const admin = await adminCookie(ctx.app);
  const family = await loginCookie(ctx.app, 'ana', FAMILY_PASS);
  const req = (cookie: string, method: string, url: string) => ctx.app.inject({ method: method as any, url, headers: { cookie } });
  const state = (name: string) => [...docker.containers.values()].find((c) => c.name === name)?.state;
  const audit = (action: string) => ctx.deps.db.$client.prepare('select target from audit_log where action = ?').all(action);
  return { ...ctx, docker, admin, family, req, state, audit };
}

describe('pause, resume, force stop and remove with volumes', () => {
  it('the admin pauses and resumes; it is recorded', async () => {
    const s = await setup();
    expect((await s.req(s.admin, 'POST', '/api/admin/docker/containers/sonarr/pause')).statusCode).toBe(204);
    expect(s.state('sonarr')).toBe('paused');
    expect((await s.req(s.admin, 'POST', '/api/admin/docker/containers/sonarr/unpause')).statusCode).toBe(204);
    expect(s.state('sonarr')).toBe('running');
    expect(s.audit('docker.pause')).toEqual([{ target: 'container:sonarr' }]);
    expect(s.audit('docker.unpause')).toEqual([{ target: 'container:sonarr' }]);
  });
  it('force stop (kill) stops the container', async () => {
    const s = await setup();
    expect((await s.req(s.admin, 'POST', '/api/admin/docker/containers/sonarr/kill')).statusCode).toBe(204);
    expect(s.state('sonarr')).toBe('exited');
    expect(s.docker.calls.some((c) => c.method === 'kill')).toBe(true);
  });
  it('family users cannot pause or force', async () => {
    const s = await setup();
    expect((await s.req(s.family, 'POST', '/api/admin/docker/containers/sonarr/pause')).statusCode).toBe(403);
    expect((await s.req(s.family, 'POST', '/api/server/containers/sonarr/kill')).statusCode).toBe(404);
  });
  it('never on Vigiarr itself', async () => {
    const s = await setup();
    expect((await s.req(s.admin, 'POST', '/api/admin/docker/containers/vigiarr/kill')).json()).toEqual({ error: 'self_protected' });
    expect((await s.req(s.admin, 'POST', '/api/admin/docker/containers/vigiarr/pause')).statusCode).toBe(409);
  });
  it('removing with volumes=1 also deletes anonymous volumes', async () => {
    const s = await setup();
    expect((await s.req(s.admin, 'DELETE', '/api/admin/docker/containers/sonarr?force=1&volumes=1')).statusCode).toBe(204);
    expect(s.docker.calls.find((c) => c.method === 'removeContainer')?.args[1]).toEqual({ force: true, volumes: true });
    expect((await s.req(s.admin, 'DELETE', '/api/admin/docker/containers/radarr?force=1')).statusCode).toBe(204);
    expect(s.docker.calls.filter((c) => c.method === 'removeContainer')[1]?.args[1]).toEqual({ force: true, volumes: false });
  });
});
