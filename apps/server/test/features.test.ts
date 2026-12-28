import { describe, it, expect } from 'vitest';
import { withUsers, adminCookie, loginCookie, FAMILY_PASS } from './auth-helpers.js';
import { saveConnection } from '../src/connections/store.js';
import type { DockerPort } from '../src/server/docker/port.js';

const docker = (ok: boolean) => ({ ping: async () => ok, listContainers: async () => [] }) as unknown as DockerPort;

describe('GET /api/features', () => {
  it('requires a session', async () => {
    const { app } = await withUsers();
    expect((await app.inject({ method: 'GET', url: '/api/features' })).statusCode).toBe(401);
  });

  it('without connections or Docker: everything hidden', async () => {
    const { app, deps } = await withUsers();
    deps.docker = docker(false); // CI runners have a real Docker; never depend on the host's
    const cookie = await loginCookie(app, 'ana', FAMILY_PASS);
    const r = await app.inject({ method: 'GET', url: '/api/features', headers: { cookie } });
    expect(r.json()).toMatchObject({ docker: false, servidor: false, casa: false, multimedia: false });
  });

  it('Docker responds: Docker and Server visible', async () => {
    const ctx = await withUsers();
    ctx.deps.docker = docker(true);
    const cookie = await loginCookie(ctx.app, 'ana', FAMILY_PASS);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/features', headers: { cookie } })).json()).toMatchObject({ docker: true, servidor: true, casa: false, multimedia: false });
  });

  it('Docker down (ping fails or throws): hidden', async () => {
    const ctx = await withUsers();
    ctx.deps.docker = { ping: async () => { throw new Error('sin socket'); } } as unknown as DockerPort;
    const cookie = await loginCookie(ctx.app, 'ana', FAMILY_PASS);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/features', headers: { cookie } })).json().docker).toBe(false);
  });

  it('Glances configured: Server visible even without Docker', async () => {
    const ctx = await withUsers();
    ctx.deps.docker = docker(false);
    saveConnection(ctx.deps.db, ctx.deps.config.secretKey, 'glances', { url: 'http://glances:61208' });
    const cookie = await loginCookie(ctx.app, 'ana', FAMILY_PASS);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/features', headers: { cookie } })).json()).toMatchObject({ docker: false, servidor: true });
  });

  it('Home Assistant configured: Home visible', async () => {
    const ctx = await withUsers();
    saveConnection(ctx.deps.db, ctx.deps.config.secretKey, 'homeassistant', { url: 'http://ha:8123', apiKey: 'x' });
    const cookie = await loginCookie(ctx.app, 'ana', FAMILY_PASS);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/features', headers: { cookie } })).json().casa).toBe(true);
  });

  it('any media service configured: Media visible; the AI does not count', async () => {
    const ctx = await withUsers();
    saveConnection(ctx.deps.db, ctx.deps.config.secretKey, 'ollama', { url: 'http://ollama:11434' });
    const cookie = await adminCookie(ctx.app);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/features', headers: { cookie } })).json().multimedia).toBe(false);
    saveConnection(ctx.deps.db, ctx.deps.config.secretKey, 'radarr', { url: 'http://radarr:7878', apiKey: 'k' });
    expect((await ctx.app.inject({ method: 'GET', url: '/api/features', headers: { cookie } })).json().multimedia).toBe(true);
  });

  it('demo mode: everything visible', async () => {
    const ctx = await withUsers();
    ctx.deps.demo = true;
    const cookie = await loginCookie(ctx.app, 'ana', FAMILY_PASS);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/features', headers: { cookie } })).json()).toEqual({ docker: true, servidor: true, casa: true, multimedia: true });
  });
});
