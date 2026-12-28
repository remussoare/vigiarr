import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { makeApp } from './helpers.js';
import { createUser } from '../src/users/repo.js';
import { loadConfig } from '../src/config.js';
import { cookieOf, ADMIN_PASS } from './auth-helpers.js';

describe('VIGIARR_ADMIN_TOTP', () => {
  it('by default the admin two-factor is mandatory', () => {
    expect(loadConfig({ VIGIARR_SECRET_KEY: randomBytes(32).toString('base64') }).adminTotp).toBe(true);
  });
  it('accepts false', () => {
    expect(loadConfig({ VIGIARR_SECRET_KEY: randomBytes(32).toString('base64'), VIGIARR_ADMIN_TOTP: 'false' }).adminTotp).toBe(false);
  });
  it('with false, the admin logs in directly', async () => {
    const { app, deps } = await makeApp({ config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], adminTotp: false } });
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: ADMIN_PASS } });
    expect(r.json()).toEqual({ next: 'done' });
    expect((await app.inject({ method: 'GET', url: '/api/admin/users', headers: { cookie: cookieOf(r) } })).statusCode).toBe(200);
  });
});
