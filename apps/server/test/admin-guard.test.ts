import { describe, it, expect } from 'vitest';
import { withUsers, loginCookie, FAMILY_PASS, ADMIN_PASS } from './auth-helpers.js';
import { adminRoutes } from '../src/app.js';

describe('routes /api/admin/*', () => {
  it('admin routes are registered', async () => {
    const { app } = await withUsers();
    expect(adminRoutes(app).length).toBeGreaterThan(0);
  });

  it('family users get 403 forbidden on all of them', async () => {
    const { app } = await withUsers();
    const cookie = await loginCookie(app, 'ana', FAMILY_PASS);
    for (const r of adminRoutes(app)) {
      const url = r.url.replace(/:(\w+)/g, '1');
      const res = await app.inject({ method: r.method as any, url, headers: { cookie }, payload: {} });
      expect(res.statusCode, `${r.method} ${url}`).toBe(403);
      expect(res.json(), `${r.method} ${url}`).toEqual({ error: 'forbidden' });
    }
  });

  it('admin mid-TOTP gets 403 totp_required on all of them', async () => {
    const { app } = await withUsers();
    const cookie = await loginCookie(app, 'admin', ADMIN_PASS);
    for (const r of adminRoutes(app)) {
      const url = r.url.replace(/:(\w+)/g, '1');
      const res = await app.inject({ method: r.method as any, url, headers: { cookie }, payload: {} });
      expect(res.statusCode, `${r.method} ${url}`).toBe(403);
      expect(res.json()).toEqual({ error: 'totp_required' });
    }
  });

  it('no session: 401', async () => {
    const { app } = await withUsers();
    for (const r of adminRoutes(app)) {
      const res = await app.inject({ method: r.method as any, url: r.url.replace(/:(\w+)/g, '1'), payload: {} });
      expect(res.statusCode).toBe(401);
    }
  });
});
