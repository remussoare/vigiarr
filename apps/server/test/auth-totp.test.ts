import { describe, it, expect } from 'vitest';
import { generate } from 'otplib';
import { makeApp } from './helpers.js';
import { createUser, findUserByUsername } from '../src/users/repo.js';

const PASS = 'contraseña-admin-1';
const cookieOf = (res: { cookies: { name: string; value: string }[] }) => {
  const c = res.cookies.find((c) => c.name === 'vigiarr_sid');
  return c ? `vigiarr_sid=${c.value}` : '';
};
const secretFrom = (otpauthUrl: string) => new URL(otpauthUrl).searchParams.get('secret')!;

async function setup() {
  const ctx = await makeApp();
  await createUser(ctx.deps.db, { username: 'admin', password: PASS, role: 'admin' });
  await createUser(ctx.deps.db, { username: 'ana', password: 'contraseña-familia', role: 'family' });
  const login = (u = 'admin', p = PASS) => ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: u, password: p } });
  return { ...ctx, login };
}

describe('admin two-factor', () => {
  it('admin without TOTP: mid-login cannot access anything protected', async () => {
    const { app, login } = await setup();
    const r = await login();
    expect(r.json()).toEqual({ next: 'totp_setup' });
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: cookieOf(r) } });
    expect(me.statusCode).toBe(403);
    expect(me.json()).toEqual({ error: 'totp_required' });
  });

  it('setup + verify enables TOTP and completes the login; the next login asks for totp', async () => {
    const { app, deps, login } = await setup();
    const cookie = cookieOf(await login());
    const s = await app.inject({ method: 'POST', url: '/api/auth/totp/setup', headers: { cookie } });
    expect(s.statusCode).toBe(200);
    const { otpauthUrl, qrDataUrl } = s.json();
    expect(otpauthUrl).toMatch(/^otpauth:\/\/totp\/.*issuer=Vigiarr/);
    expect(qrDataUrl).toMatch(/^data:image\/png;base64,/);
    const code = await generate({ secret: secretFrom(otpauthUrl) });
    const v = await app.inject({ method: 'POST', url: '/api/auth/totp/verify', headers: { cookie }, payload: { code } });
    expect(v.json()).toEqual({ next: 'done' });
    expect((await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: cookieOf(v) } })).statusCode).toBe(200);
    expect(findUserByUsername(deps.db, 'admin')!.totpEnabled).toBe(true);

    const r2 = await login();
    expect(r2.json()).toEqual({ next: 'totp' });
    const bad = await app.inject({ method: 'POST', url: '/api/auth/totp/verify', headers: { cookie: cookieOf(r2) }, payload: { code: '000000' } });
    expect(bad.statusCode).toBe(401);
    expect(bad.json()).toEqual({ error: 'invalid_code' });
    const again = await app.inject({ method: 'POST', url: '/api/auth/totp/setup', headers: { cookie: cookieOf(r2) } });
    expect(again.statusCode).toBe(409);
  });

  it('family user does not use TOTP', async () => {
    const { app, login } = await setup();
    const r = await login('ana', 'contraseña-familia');
    const s = await app.inject({ method: 'POST', url: '/api/auth/totp/setup', headers: { cookie: cookieOf(r) } });
    expect(s.statusCode).toBe(403);
  });

  it('without a session it cannot be verified', async () => {
    const { app } = await setup();
    const v = await app.inject({ method: 'POST', url: '/api/auth/totp/verify', payload: { code: '123456' } });
    expect(v.statusCode).toBe(401);
  });

  it('5 wrong codes block verification', async () => {
    const { app, login } = await setup();
    const cookie = cookieOf(await login());
    const s = await app.inject({ method: 'POST', url: '/api/auth/totp/setup', headers: { cookie } });
    for (let i = 0; i < 5; i++) await app.inject({ method: 'POST', url: '/api/auth/totp/verify', headers: { cookie }, payload: { code: '000000' } });
    const code = await generate({ secret: secretFrom(s.json().otpauthUrl) });
    const v = await app.inject({ method: 'POST', url: '/api/auth/totp/verify', headers: { cookie }, payload: { code } });
    expect(v.statusCode).toBe(429);
  });
});
