import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { demoDocker } from './docker-fixtures.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, loginCookie, ADMIN_PASS, FAMILY_PASS } from './auth-helpers.js';

async function setup() {
  const docker = demoDocker();
  const ctx = await makeApp({ docker });
  await createUser(ctx.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
  await createUser(ctx.deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
  const admin = await adminCookie(ctx.app);
  const family = await loginCookie(ctx.app, 'ana', FAMILY_PASS);
  const req = (cookie: string, method: string, url: string, body?: any) =>
    ctx.app.inject({ method: method as any, url, headers: { cookie }, payload: body });
  const containerName = (id: string) => docker.containers.get(id)?.name;
  const audit = (action: string) => ctx.deps.db.$client.prepare('select target, details from audit_log where action = ?').all(action);
  return { ...ctx, docker, admin, family, req, containerName, audit };
}

describe('rename containers (POST /api/admin/docker/containers/:name/rename)', () => {
  it('the admin renames a standalone container; migrates container_meta and update_backups and records an audit entry', async () => {
    const s = await setup();
    // Insert previous records into container_meta and update_backups for foo_bar_1
    s.deps.db.$client.prepare('insert or replace into container_meta (name, status, icon, first_seen_at) values (?, ?, ?, ?)').run('foo_bar_1', 'visible', 'server', 1000);
    s.deps.db.$client.prepare('insert into update_backups (container, image_ref, image_id, created_at) values (?, ?, ?, ?)').run('foo_bar_1', 'foo:old', 'sha256:111', 1000);

    const res = await s.req(s.admin, 'POST', '/api/admin/docker/containers/foo_bar_1/rename', { name: 'mi-nginx' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, name: 'mi-nginx' });

    // Docker rename invoked
    expect(s.containerName('ccc333ccc333')).toBe('mi-nginx');

    // Metadata in SQLite migrated to the new name
    const meta = s.deps.db.$client.prepare('select name, icon from container_meta where name = ?').get('mi-nginx') as any;
    expect(meta).toEqual({ name: 'mi-nginx', icon: 'server' });
    expect(s.deps.db.$client.prepare('select name from container_meta where name = ?').get('foo_bar_1')).toBeUndefined();

    // Backups migrated to the new name
    const backup = s.deps.db.$client.prepare('select container, image_ref from update_backups where container = ?').get('mi-nginx') as any;
    expect(backup).toEqual({ container: 'mi-nginx', image_ref: 'foo:old' });
    expect(s.deps.db.$client.prepare('select container from update_backups where container = ?').get('foo_bar_1')).toBeUndefined();

    // Audit recorded
    const audits = s.audit('container.rename') as any[];
    expect(audits.length).toBe(1);
    expect(audits[0].target).toBe('container:mi-nginx');
    expect(JSON.parse(audits[0].details)).toEqual({ from: 'foo_bar_1', to: 'mi-nginx' });
  });

  it('blocks containers managed by Compose returning 409 managed_by_compose', async () => {
    const s = await setup();
    // sonarr has the com.docker.compose.project label
    const res = await s.req(s.admin, 'POST', '/api/admin/docker/containers/sonarr/rename', { name: 'nuevo-sonarr' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'managed_by_compose' });
    expect(s.containerName('aaa111aaa111')).toBe('sonarr');
  });

  it('rejects invalid names or ones with spaces returning 400 invalid_body', async () => {
    const s = await setup();
    for (const bad of ['nombre con espacios', '..', '', '/mal', 'a/b']) {
      const res = await s.req(s.admin, 'POST', '/api/admin/docker/containers/foo_bar_1/rename', { name: bad });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'invalid_body' });
    }
  });

  it('family users get 403 forbidden', async () => {
    const s = await setup();
    const res = await s.req(s.family, 'POST', '/api/admin/docker/containers/foo_bar_1/rename', { name: 'hacked' });
    expect(res.statusCode).toBe(403);
  });
});
