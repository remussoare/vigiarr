import { describe, it, expect } from 'vitest';
import { withUsers, adminCookie, loginCookie, FAMILY_PASS } from './auth-helpers.js';
import { listAudit } from '../src/audit/log.js';

describe('user management (admin)', () => {
  it('creates a family user, changes theme and Seerr user, and is audited', async () => {
    const { app, deps } = await withUsers();
    const cookie = await adminCookie(app);
    const c = await app.inject({ method: 'POST', url: '/api/admin/users', headers: { cookie }, payload: { username: 'abuela', password: 'contraseña-abuela', role: 'family' } });
    expect(c.statusCode).toBe(201);
    const id = c.json().id;
    const p = await app.inject({ method: 'PATCH', url: `/api/admin/users/${id}`, headers: { cookie }, payload: { theme: 'noche', seerrUserId: 3 } });
    expect(p.json()).toMatchObject({ theme: 'noche', seerrUserId: 3, role: 'family' });
    const list = await app.inject({ method: 'GET', url: '/api/admin/users', headers: { cookie } });
    expect(list.json().map((u: any) => u.username)).toEqual(['admin', 'ana', 'abuela']);
    expect(listAudit(deps.db, { limit: 10 }).map((a) => a.action)).toEqual(expect.arrayContaining(['user.create', 'user.update']));
  });

  it('the last admin cannot be demoted', async () => {
    const { app, admin } = await withUsers();
    const cookie = await adminCookie(app);
    const r = await app.inject({ method: 'PATCH', url: `/api/admin/users/${admin.id}`, headers: { cookie }, payload: { role: 'family' } });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'last_admin' });
  });

  it('resetting a password closes the user sessions', async () => {
    const { app, family } = await withUsers();
    const cookie = await adminCookie(app);
    const fam = await loginCookie(app, 'ana', FAMILY_PASS);
    const r = await app.inject({ method: 'POST', url: `/api/admin/users/${family.id}/reset-password`, headers: { cookie }, payload: { password: 'nueva-contraseña-1' } });
    expect(r.statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: fam } })).statusCode).toBe(401);
    expect(await loginCookie(app, 'ana', 'nueva-contraseña-1')).not.toBe('');
  });

  it('the admin sees and closes another user\'s sessions', async () => {
    const { app, family } = await withUsers();
    const cookie = await adminCookie(app);
    const fam = await loginCookie(app, 'ana', FAMILY_PASS);
    const s = await app.inject({ method: 'GET', url: `/api/admin/users/${family.id}/sessions`, headers: { cookie } });
    expect(s.json()).toHaveLength(1);
    const d = await app.inject({ method: 'DELETE', url: `/api/admin/sessions/${s.json()[0].id}`, headers: { cookie } });
    expect(d.statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: fam } })).statusCode).toBe(401);
  });
});

describe('default theme', () => {
  it('new users get the default theme from Settings', async () => {
    const { app } = await withUsers();
    const cookie = await adminCookie(app);
    await app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { cookie }, payload: { defaultTheme: 'noche' } });
    const c = await app.inject({ method: 'POST', url: '/api/admin/users', headers: { cookie }, payload: { username: 'tio', password: 'contraseña-tio-1', role: 'family' } });
    expect(c.json().theme).toBe('noche');
  });
});

describe('new themes', () => {
  it('accepts the available themes', async () => {
    const { app, family } = await withUsers();
    const cookie = await adminCookie(app);
    for (const theme of ['nordic', 'soft-ui', 'ambar', 'tesla-negro', 'grafito']) {
      const r = await app.inject({ method: 'PATCH', url: `/api/admin/users/${family.id}`, headers: { cookie }, payload: { theme } });
      expect(r.json().theme).toBe(theme);
    }
  });
});
