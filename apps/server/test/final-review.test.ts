import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { makeApp } from './helpers.js';
import { createUser } from '../src/users/repo.js';
import { cookieOf, FAMILY_PASS } from './auth-helpers.js';

const setup = (app: any, headers: Record<string, string>, remoteAddress?: string) =>
  app.inject({ method: 'POST', url: '/api/setup', headers, remoteAddress, payload: { username: 'x', password: 'contraseña-larga' } });

describe('I1: a request from the trusted proxy without a client IP is not "home"', () => {
  it('from cloudflared without X-Forwarded-For → 403', async () => {
    const { app } = await makeApp({ config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: ['172.30.0.2'], lanCidrs: [] } });
    const r = await setup(app, { 'cf-ray': 'x', 'x-forwarded-proto': 'https' }, '172.30.0.2');
    expect(r.statusCode).toBe(403);
  });
});

describe('I2: the Docker network gateway is not "home"', () => {
  it('requests from the bridge gateway → 403', async () => {
    const { app } = await makeApp({ config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], notHome: ['172.30.0.1'] } });
    expect((await setup(app, {}, '172.30.0.1')).statusCode).toBe(403);
  });
});

describe('I3: the cookie is renewed with daily use', () => {
  it('using the app every 6 h, the cookie is reissued', async () => {
    let now = 1_000_000;
    const { app, deps } = await makeApp({ clock: () => now });
    await createUser(deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const cookie = cookieOf(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ana', password: FAMILY_PASS } }));
    let refreshed = 0;
    for (let i = 0; i < 8; i++) {
      now += 6 * 3600 * 1000;
      const r = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
      if (r.cookies.some((c) => c.name === 'vigiarr_sid')) refreshed++;
    }
    expect(refreshed).toBeGreaterThan(0);
  });
});

describe('I5: security headers', () => {
  it('prevents another website from embedding the panel', async () => {
    const { app } = await makeApp();
    const r = await app.inject({ method: 'GET', url: '/api/health' });
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(String(r.headers['content-security-policy'])).toContain("frame-ancestors 'none'");
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['referrer-policy']).toBe('same-origin');
  });
});
