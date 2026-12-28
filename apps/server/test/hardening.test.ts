import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { makeApp } from './helpers.js';
import { createUser } from '../src/users/repo.js';
import { cookieOf, FAMILY_PASS } from './auth-helpers.js';
import { sessionIdleMs, DEFAULT_SESSION_IDLE_DAYS } from '../src/auth/sessions.js';

const DAY = 24 * 60 * 60 * 1000;

describe('session expiry through inactivity', () => {
  async function setup() {
    let now = 1_000_000;
    const ctx = await makeApp({ clock: () => now });
    await createUser(ctx.deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const login = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ana', password: FAMILY_PASS } });
    return { ...ctx, cookie: cookieOf(login), advance: (ms: number) => (now += ms) };
  }
  const me = (app: any, cookie: string) => app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });

  it('defaults to 30 days and is configured with VIGIARR_SESSION_IDLE_DAYS', () => {
    expect(DEFAULT_SESSION_IDLE_DAYS).toBe(30);
    expect(sessionIdleMs({})).toBe(30 * DAY);
    expect(sessionIdleMs({ VIGIARR_SESSION_IDLE_DAYS: '7' })).toBe(7 * DAY);
    expect(sessionIdleMs({ VIGIARR_SESSION_IDLE_DAYS: 'abc' })).toBe(30 * DAY);
    expect(sessionIdleMs({ VIGIARR_SESSION_IDLE_DAYS: '-3' })).toBe(30 * DAY);
  });

  it('a session used daily does not expire even if more than 30 days pass in total', async () => {
    const s = await setup();
    for (let i = 0; i < 40; i++) {
      s.advance(DAY);
      expect((await me(s.app, s.cookie)).statusCode).toBe(200);
    }
  });

  it('after more than 30 days unused the server invalidates and deletes it', async () => {
    const s = await setup();
    s.advance(29 * DAY);
    expect((await me(s.app, s.cookie)).statusCode).toBe(200);
    s.advance(31 * DAY);
    expect((await me(s.app, s.cookie)).statusCode).toBe(401);
    // it can no longer be reused even if the clock is "rejuvenated"
    s.advance(-30 * DAY);
    expect((await me(s.app, s.cookie)).statusCode).toBe(401);
  });
});

describe('security headers', () => {
  it('HSTS only when the request arrives over https through a trusted proxy', async () => {
    const { app } = await makeApp({ config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: ['127.0.0.1'], lanCidrs: [] } });
    const http = await app.inject({ method: 'GET', url: '/api/health' });
    expect(http.headers['strict-transport-security']).toBeUndefined();
    const https = await app.inject({ method: 'GET', url: '/api/health', headers: { 'x-forwarded-proto': 'https' } });
    expect(https.headers['strict-transport-security']).toMatch(/max-age=\d+/);
  });

  it('without a trusted proxy, X-Forwarded-Proto does not enable HSTS', async () => {
    const { app } = await makeApp({ config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [] } });
    const r = await app.inject({ method: 'GET', url: '/api/health', headers: { 'x-forwarded-proto': 'https' } });
    expect(r.headers['strict-transport-security']).toBeUndefined();
  });
});
