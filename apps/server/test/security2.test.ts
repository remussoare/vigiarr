import { describe, it, expect } from 'vitest';
import { generate } from 'otplib';
import { randomBytes } from 'node:crypto';
import { makeApp } from './helpers.js';
import { createUser } from '../src/users/repo.js';
import { cookieOf, ADMIN_PASS, FAMILY_PASS, adminCookie } from './auth-helpers.js';
import { getConnection, saveConnection, listConnections } from '../src/connections/store.js';
import { reserveAttempt } from '../src/auth/rate-limit.js';
import { listAudit } from '../src/audit/log.js';

async function ctx(trustedProxies: string[] = [], publicUrl?: string) {
  let now = 9_000_000;
  const c = await makeApp({ config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies, publicUrl, lanCidrs: [] }, clock: () => now });
  return { ...c, advance: (ms: number) => (now += ms), now: () => now };
}

describe('C1: without a trusted proxy, what arrives through the tunnel does not count as "home"', () => {
  it('setup with Cloudflare headers and no trusted proxies → 403', async () => {
    const { app } = await ctx([]);
    const r = await app.inject({ method: 'POST', url: '/api/setup', headers: { 'cf-connecting-ip': '203.0.113.7', 'cf-ray': 'abc' }, payload: { username: 'x', password: 'contraseña-larga' } });
    expect(r.statusCode).toBe(403);
  });
  it('TOTP enrolment with X-Forwarded-For and no trusted proxies → 403', async () => {
    const { app, deps } = await ctx([]);
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const h = { 'x-forwarded-for': '203.0.113.7' };
    const cookie = cookieOf(await app.inject({ method: 'POST', url: '/api/auth/login', headers: h, payload: { username: 'admin', password: ADMIN_PASS } }));
    const s = await app.inject({ method: 'POST', url: '/api/auth/totp/setup', headers: { cookie, ...h } });
    expect(s.statusCode).toBe(403);
  });
});

describe('I1: the saved key cannot be sent to another server', () => {
  it('changing the host without a new key deletes the saved key', async () => {
    const { deps } = await ctx();
    const k = deps.config.secretKey;
    saveConnection(deps.db, k, 'radarr', { url: 'http://192.168.1.10:7878', apiKey: 'abcdef1234' });
    saveConnection(deps.db, k, 'radarr', { url: 'http://192.168.1.10:7878/' });
    expect(getConnection(deps.db, k, 'radarr')!.apiKey).toBe('abcdef1234');
    saveConnection(deps.db, k, 'radarr', { url: 'https://atacante.example' });
    expect(getConnection(deps.db, k, 'radarr')!.apiKey).toBeNull();
  });
});

describe('I2: the attempts table does not grow endlessly', () => {
  it('deletes expired attempts of any key', async () => {
    const { deps, now } = await ctx();
    for (let i = 0; i < 50; i++) reserveAttempt(deps.db, `basura${i}|1.2.3.4`, now() - 25 * 3600 * 1000);
    reserveAttempt(deps.db, 'nueva', now());
    const n = (deps.db.$client.prepare('select count(*) n from login_attempts').get() as { n: number }).n;
    expect(n).toBe(1);
  });
});

describe('I3: two-factor', () => {
  async function adminPending(c: Awaited<ReturnType<typeof ctx>>) {
    await createUser(c.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = cookieOf(await c.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: ADMIN_PASS } }));
    const s = await c.app.inject({ method: 'POST', url: '/api/auth/totp/setup', headers: { cookie } });
    return { cookie, secret: new URL(s.json().otpauthUrl).searchParams.get('secret')! };
  }
  it('a code already used is not valid again', async () => {
    const c = await ctx();
    const { cookie, secret } = await adminPending(c);
    const code = await generate({ secret });
    expect((await c.app.inject({ method: 'POST', url: '/api/auth/totp/verify', headers: { cookie }, payload: { code } })).statusCode).toBe(200);
    const again = cookieOf(await c.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: ADMIN_PASS } }));
    const r = await c.app.inject({ method: 'POST', url: '/api/auth/totp/verify', headers: { cookie: again }, payload: { code } });
    expect(r.statusCode).toBe(401);
  });
  it('wrong codes are left in the audit log', async () => {
    const c = await ctx();
    const { cookie } = await adminPending(c);
    await c.app.inject({ method: 'POST', url: '/api/auth/totp/verify', headers: { cookie }, payload: { code: '000000' } });
    expect(listAudit(c.deps.db, { limit: 5 }).map((a) => a.action)).toContain('auth.totp_failed');
  });
  it('failures from outside do not block two-factor from home', async () => {
    const c = await ctx();
    const { cookie, secret } = await adminPending(c);
    const out = { 'x-forwarded-for': '203.0.113.9' };
    for (let i = 0; i < 6; i++) await c.app.inject({ method: 'POST', url: '/api/auth/totp/verify', headers: { cookie, ...out }, payload: { code: '000000' } });
    const r = await c.app.inject({ method: 'POST', url: '/api/auth/totp/verify', headers: { cookie }, payload: { code: await generate({ secret }) } });
    expect(r.statusCode).toBe(200);
  });
});

describe('I4: changing the password has an attempt limit', () => {
  it('after 5 wrong current passwords → 429', async () => {
    const c = await ctx();
    await createUser(c.deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const cookie = cookieOf(await c.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ana', password: FAMILY_PASS } }));
    for (let i = 0; i < 5; i++) await c.app.inject({ method: 'POST', url: '/api/account/password', headers: { cookie }, payload: { current: 'mala-mala-mala', next: 'otra-contraseña-1' } });
    const r = await c.app.inject({ method: 'POST', url: '/api/account/password', headers: { cookie }, payload: { current: FAMILY_PASS, next: 'otra-contraseña-1' } });
    expect(r.statusCode).toBe(429);
  });
});

describe('Minor', () => {
  it('M2: empty PATCH → 400', async () => {
    const c = await ctx();
    await createUser(c.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(c.app);
    expect((await c.app.inject({ method: 'PATCH', url: '/api/admin/users/1', headers: { cookie }, payload: {} })).statusCode).toBe(400);
  });
  it('M3: URL with user:password → 400', async () => {
    const c = await ctx();
    await createUser(c.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(c.app);
    const r = await c.app.inject({ method: 'PUT', url: '/api/admin/connections/glances', headers: { cookie }, payload: { url: 'http://u:secreto@g:61208' } });
    expect(r.statusCode).toBe(400);
  });
  it('M4: setup rejects a Host that is neither an IP nor the public URL (DNS rebinding)', async () => {
    const c = await ctx([], 'https://vigiarr.example.com');
    const bad = await c.app.inject({ method: 'POST', url: '/api/setup', headers: { host: 'evil.example' }, payload: { username: 'x', password: 'contraseña-larga' } });
    expect(bad.statusCode).toBe(403);
    const ok = await c.app.inject({ method: 'POST', url: '/api/setup', headers: { host: '192.168.1.5:8080' }, payload: { username: 'x', password: 'contraseña-larga' } });
    expect(ok.statusCode).toBe(201);
  });
  it('M7: a key that cannot be decrypted does not break the list', async () => {
    const c = await ctx();
    saveConnection(c.deps.db, c.deps.config.secretKey, 'radarr', { url: 'http://r:7878', apiKey: 'abcdef1234' });
    const list = listConnections(c.deps.db, randomBytes(32));
    expect(list.find((x) => x.service === 'radarr')).toMatchObject({ lastStatus: 'error', apiKeyHint: '••••?' });
  });
});
