import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { findUserByUsername } from '../src/users/repo.js';

describe('first admin setup', () => {
  it('needsSetup is true with an empty DB', async () => {
    const { app } = await makeApp();
    const res = await app.inject({ method: 'GET', url: '/api/setup/status' });
    expect(res.json()).toEqual({ needsSetup: true, language: 'en' });
  });

  it('creates the admin and does not allow repeating it', async () => {
    const { app, deps } = await makeApp();
    const r1 = await app.inject({ method: 'POST', url: '/api/setup', payload: { username: 'admin', password: 'contraseña-larga' } });
    expect(r1.statusCode).toBe(201);
    expect(r1.json()).toMatchObject({ username: 'admin', role: 'admin', totpEnabled: false });
    expect(r1.json()).not.toHaveProperty('passwordHash');
    const u = findUserByUsername(deps.db, 'admin')!;
    expect(u.passwordHash).not.toBe('contraseña-larga');
    const r2 = await app.inject({ method: 'POST', url: '/api/setup', payload: { username: 'otro', password: 'contraseña-larga' } });
    expect(r2.statusCode).toBe(409);
    const st = await app.inject({ method: 'GET', url: '/api/setup/status' });
    expect(st.json()).toEqual({ needsSetup: false, language: 'en' });
  });

  it('the first admin starts with the default theme (graphite)', async () => {
    const { app } = await makeApp();
    const r = await app.inject({ method: 'POST', url: '/api/setup', payload: { username: 'admin', password: 'contraseña-larga' } });
    expect(r.json()).toMatchObject({ theme: 'grafito' });
  });

  it('rejects passwords shorter than 10 characters', async () => {
    const { app } = await makeApp();
    const r = await app.inject({ method: 'POST', url: '/api/setup', payload: { username: 'admin', password: '123456789' } });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'password_too_short' });
  });
});

describe('setup only from home', () => {
  it('from a public IP → 403', async () => {
    const { app } = await makeApp();
    const r = await app.inject({ method: 'POST', url: '/api/setup', headers: { 'x-forwarded-for': '203.0.113.5' }, payload: { username: 'admin', password: 'contraseña-larga' } });
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: 'setup_requires_lan' });
  });
});
