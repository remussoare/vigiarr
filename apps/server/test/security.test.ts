import { describe, it, expect } from 'vitest';
import { generate } from 'otplib';
import { randomBytes } from 'node:crypto';
import { makeApp } from './helpers.js';
import { createUser } from '../src/users/repo.js';
import { cookieOf, ADMIN_PASS, FAMILY_PASS } from './auth-helpers.js';
import { makeLimiter } from '../src/auth/passwords.js';

async function ctx(trustedProxies: string[] = []) {
  let now = 5_000_000;
  const c = await makeApp({ config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies, lanCidrs: [] }, clock: () => now });
  await createUser(c.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
  await createUser(c.deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
  const login = (u: string, p: string, headers: Record<string, string> = {}) =>
    c.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: u, password: p }, headers });
  return { ...c, login, advance: (ms: number) => (now += ms) };
}

describe('C1: client IP that cannot be spoofed', () => {
  it('without trusted proxies, X-Forwarded-For does not avoid the lockout', async () => {
    const { login } = await ctx();
    for (let i = 0; i < 5; i++) await login('ana', 'mala-mala-mala', { 'x-forwarded-for': `10.0.0.${i}` });
    const r = await login('ana', FAMILY_PASS, { 'x-forwarded-for': '10.0.0.99' });
    expect(r.statusCode).toBe(429);
  });
  it('with a trusted proxy the IP added by the proxy is used, not those sent by the client', async () => {
    const { login } = await ctx(['127.0.0.1']);
    for (let i = 0; i < 5; i++) await login('ana', 'mala-mala-mala', { 'x-forwarded-for': `6.6.6.${i}, 203.0.113.9` });
    const r = await login('ana', FAMILY_PASS, { 'x-forwarded-for': '6.6.6.200, 203.0.113.9' });
    expect(r.statusCode).toBe(429);
  });
});

describe('I1: per-user limit from outside the home', () => {
  it('20 failures from different public IPs lock the user outside the home, but not on the LAN', async () => {
    const { login } = await ctx(['127.0.0.1']);
    for (let i = 0; i < 20; i++) await login('ana', 'mala-mala-mala', { 'x-forwarded-for': `203.0.113.${i}` });
    const pub = await login('ana', FAMILY_PASS, { 'x-forwarded-for': '198.51.100.7' });
    expect(pub.statusCode).toBe(429);
    const lan = await login('ana', FAMILY_PASS, { 'x-forwarded-for': '192.168.1.20' });
    expect(lan.statusCode).toBe(200);
  });
});

describe('I2: simultaneous attempts', () => {
  it('10 parallel attempts do not exceed 5 password checks', async () => {
    const { login } = await ctx();
    const rs = await Promise.all(Array.from({ length: 10 }, () => login('ana', 'mala-mala-mala')));
    expect(rs.filter((r) => r.statusCode === 401).length).toBeLessThanOrEqual(5);
    expect(rs.filter((r) => r.statusCode === 429).length).toBeGreaterThanOrEqual(5);
  });
});

describe('I3: bounded argon2 cost', () => {
  it('rejects passwords longer than 1024 characters', async () => {
    const { login } = await ctx();
    expect((await login('ana', 'x'.repeat(1025))).statusCode).toBe(400);
  });
  it('the limiter runs no more than N at a time and rejects if the queue is full', async () => {
    const lim = makeLimiter(2, 1);
    let running = 0, peak = 0;
    const job = () => lim(async () => { running++; peak = Math.max(peak, running); await new Promise((r) => setTimeout(r, 20)); running--; return 1; });
    const rs = await Promise.allSettled([job(), job(), job(), job()]);
    expect(peak).toBe(2);
    expect(rs.filter((r) => r.status === 'rejected')).toHaveLength(1);
  });
});

describe('I4: session pending two-factor', () => {
  it('expires after 10 minutes', async () => {
    const { app, login, advance } = await ctx();
    const cookie = cookieOf(await login('admin', ADMIN_PASS));
    const s = await app.inject({ method: 'POST', url: '/api/auth/totp/setup', headers: { cookie } });
    advance(11 * 60 * 1000);
    const code = await generate({ secret: new URL(s.json().otpauthUrl).searchParams.get('secret')! });
    const v = await app.inject({ method: 'POST', url: '/api/auth/totp/verify', headers: { cookie }, payload: { code } });
    expect(v.statusCode).toBe(401);
  });
  it('on completing two-factor a new session is issued and the pending one stops being valid', async () => {
    const { app, login } = await ctx();
    const pending = cookieOf(await login('admin', ADMIN_PASS));
    const s = await app.inject({ method: 'POST', url: '/api/auth/totp/setup', headers: { cookie: pending } });
    const code = await generate({ secret: new URL(s.json().otpauthUrl).searchParams.get('secret')! });
    const v = await app.inject({ method: 'POST', url: '/api/auth/totp/verify', headers: { cookie: pending }, payload: { code } });
    const full = cookieOf(v);
    expect(full).not.toBe('');
    expect(full).not.toBe(pending);
    expect((await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: full } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: pending } })).statusCode).toBe(401);
  });
  it('enrolling two-factor is only allowed from home', async () => {
    const { app, login } = await ctx(['127.0.0.1']);
    const h = { 'x-forwarded-for': '203.0.113.50' };
    const cookie = cookieOf(await login('admin', ADMIN_PASS, h));
    const s = await app.inject({ method: 'POST', url: '/api/auth/totp/setup', headers: { cookie, ...h } });
    expect(s.statusCode).toBe(403);
    expect(s.json()).toEqual({ error: 'totp_setup_requires_lan' });
  });
});

describe('I5: CSRF', () => {
  it('rejects POST with a foreign Origin or Sec-Fetch-Site same-site', async () => {
    const { login } = await ctx();
    expect((await login('ana', FAMILY_PASS, { origin: 'http://192.168.1.10:7878' })).json()).toEqual({ error: 'csrf' });
    expect((await login('ana', FAMILY_PASS, { 'sec-fetch-site': 'same-site' })).statusCode).toBe(403);
  });
  it('accepts a same-origin POST', async () => {
    const { login } = await ctx();
    expect((await login('ana', FAMILY_PASS, { origin: 'http://localhost:80', 'sec-fetch-site': 'same-origin' })).statusCode).toBe(200);
  });
});

describe('Minor', () => {
  it('M2: the session id is not stored in clear text', async () => {
    const { deps, login } = await ctx();
    const sid = cookieOf(await login('ana', FAMILY_PASS)).split('=')[1];
    const ids = (deps.db.$client.prepare('select id from sessions').all() as { id: string }[]).map((r) => r.id);
    expect(ids).toHaveLength(1);
    expect(ids).not.toContain(sid);
  });
  it('M3: logging in again with an open session closes the previous one', async () => {
    const { app, login } = await ctx();
    const first = cookieOf(await login('ana', FAMILY_PASS));
    await login('ana', FAMILY_PASS, { cookie: first });
    expect((await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: first } })).statusCode).toBe(401);
  });
  it('M4: the username is case-insensitive', async () => {
    const { login } = await ctx();
    expect((await login('Ana', FAMILY_PASS)).statusCode).toBe(200);
  });
  it('M1: the cookie is renewed if it has gone more than a day without renewal', async () => {
    const { app, login, advance } = await ctx();
    const cookie = cookieOf(await login('ana', FAMILY_PASS));
    advance(2 * 24 * 3600 * 1000);
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
    expect(me.cookies.find((c) => c.name === 'vigiarr_sid')?.value).toBe(cookie.split('=')[1]);
  });
});
