import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { makeApp } from './helpers.js';
import { createUser } from '../src/users/repo.js';

const PASS = 'contraseña-familia';

async function setup() {
  let now = 1_000_000;
  const ctx = await makeApp({ clock: () => now, config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: ['127.0.0.1'], lanCidrs: [] } });
  await createUser(ctx.deps.db, { username: 'ana', password: PASS, role: 'family' });
  return { ...ctx, advance: (ms: number) => (now += ms) };
}

function cookieOf(res: { cookies: { name: string; value: string }[] }) {
  const c = res.cookies.find((c) => c.name === 'vigiarr_sid');
  return c ? `vigiarr_sid=${c.value}` : '';
}

describe('login', () => {
  it('family user logs in with next=done and /api/me works', async () => {
    const { app } = await setup();
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ana', password: PASS } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ next: 'done' });
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: cookieOf(r) } });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ username: 'ana', role: 'family' });
  });

  it('cookie without Secure over HTTP and with Secure behind HTTPS', async () => {
    const { app } = await setup();
    const http = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ana', password: PASS } });
    const c1 = http.cookies.find((c) => c.name === 'vigiarr_sid')!;
    expect(c1.secure).toBeFalsy();
    expect(c1.httpOnly).toBe(true);
    const https = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-forwarded-proto': 'https' }, payload: { username: 'ana', password: PASS } });
    expect(https.cookies.find((c) => c.name === 'vigiarr_sid')!.secure).toBe(true);
  });

  it('wrong credentials or nonexistent user → 401 invalid_credentials', async () => {
    const { app } = await setup();
    const a = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ana', password: 'mala-mala-mala' } });
    const b = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'nadie', password: PASS } });
    expect(a.statusCode).toBe(401);
    expect(a.json()).toEqual({ error: 'invalid_credentials' });
    expect(b.statusCode).toBe(401);
    expect(b.json()).toEqual({ error: 'invalid_credentials' });
  });

  it('after 5 failures it locks for 15 min even if the password is right', async () => {
    const { app, advance } = await setup();
    for (let i = 0; i < 5; i++) {
      await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ana', password: 'mala-mala-mala' } });
      advance(1000);
    }
    const locked = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ana', password: PASS } });
    expect(locked.statusCode).toBe(429);
    expect(locked.json()).toEqual({ error: 'locked' });
    advance(15 * 60 * 1000);
    const ok = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ana', password: PASS } });
    expect(ok.statusCode).toBe(200);
  });

  it('logout invalidates the session', async () => {
    const { app } = await setup();
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ana', password: PASS } });
    const cookie = cookieOf(r);
    await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
    expect(me.statusCode).toBe(401);
  });

  it('without a cookie /api/me → 401 unauthenticated', async () => {
    const { app } = await setup();
    const me = await app.inject({ method: 'GET', url: '/api/me' });
    expect(me.statusCode).toBe(401);
    expect(me.json()).toEqual({ error: 'unauthenticated' });
  });
});
