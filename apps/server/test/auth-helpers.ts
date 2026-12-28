import { generate } from 'otplib';
import type { FastifyInstance } from 'fastify';
import { makeApp } from './helpers.js';
import { createUser } from '../src/users/repo.js';

export const ADMIN_PASS = 'contraseña-admin-1';
export const FAMILY_PASS = 'contraseña-familia';

export const cookieOf = (res: { cookies: { name: string; value: string }[] }) => {
  const c = res.cookies.find((c) => c.name === 'vigiarr_sid');
  return c ? `vigiarr_sid=${c.value}` : '';
};

/** Admin with TOTP completed → full session cookie. */
export async function adminCookie(app: FastifyInstance, username = 'admin', password = ADMIN_PASS): Promise<string> {
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
  const cookie = cookieOf(r);
  const s = await app.inject({ method: 'POST', url: '/api/auth/totp/setup', headers: { cookie } });
  const secret = new URL(s.json().otpauthUrl).searchParams.get('secret')!;
  const v = await app.inject({ method: 'POST', url: '/api/auth/totp/verify', headers: { cookie }, payload: { code: await generate({ secret }) } });
  return cookieOf(v);
}

export async function loginCookie(app: FastifyInstance, username: string, password: string): Promise<string> {
  return cookieOf(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } }));
}

export async function withUsers() {
  const ctx = await makeApp();
  const admin = await createUser(ctx.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
  const family = await createUser(ctx.deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
  return { ...ctx, admin, family };
}
