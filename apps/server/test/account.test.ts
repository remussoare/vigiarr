import { describe, it, expect } from 'vitest';
import { withUsers, loginCookie, adminCookie, FAMILY_PASS } from './auth-helpers.js';

describe('My account', () => {
  it('lists its sessions and closes another of its own', async () => {
    const { app } = await withUsers();
    const a = await loginCookie(app, 'ana', FAMILY_PASS);
    const b = await loginCookie(app, 'ana', FAMILY_PASS);
    const list = await app.inject({ method: 'GET', url: '/api/account/sessions', headers: { cookie: a } });
    expect(list.json()).toHaveLength(2);
    const other = list.json().find((s: any) => !s.current);
    expect(list.json().filter((s: any) => s.current)).toHaveLength(1);
    const d = await app.inject({ method: 'DELETE', url: `/api/account/sessions/${other.id}`, headers: { cookie: a } });
    expect(d.statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: b } })).statusCode).toBe(401);
  });

  it('cannot close another user\'s sessions', async () => {
    const { app } = await withUsers();
    const adm = await adminCookie(app);
    const fam = await loginCookie(app, 'ana', FAMILY_PASS);
    const admSessions = await app.inject({ method: 'GET', url: '/api/account/sessions', headers: { cookie: adm } });
    const d = await app.inject({ method: 'DELETE', url: `/api/account/sessions/${admSessions.json()[0].id}`, headers: { cookie: fam } });
    expect(d.statusCode).toBe(404);
  });

  it('changes the password after checking the current one', async () => {
    const { app } = await withUsers();
    const c = await loginCookie(app, 'ana', FAMILY_PASS);
    const bad = await app.inject({ method: 'POST', url: '/api/account/password', headers: { cookie: c }, payload: { current: 'mala-mala-mala', next: 'otra-contraseña-1' } });
    expect(bad.statusCode).toBe(401);
    const ok = await app.inject({ method: 'POST', url: '/api/account/password', headers: { cookie: c }, payload: { current: FAMILY_PASS, next: 'otra-contraseña-1' } });
    expect(ok.statusCode).toBe(204);
    expect(await loginCookie(app, 'ana', 'otra-contraseña-1')).not.toBe('');
  });
});
