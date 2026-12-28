import { describe, it, expect } from 'vitest';
import { maskEnv, maskValue } from '../src/server/docker/inspect.js';
import { makeApp } from './helpers.js';
import { FakeDocker } from '../src/server/docker/fake.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, loginCookie, ADMIN_PASS, FAMILY_PASS } from './auth-helpers.js';

const ENV = ['DB_PASS=s3cr3t-db', 'api_key=s3cr3t-key', 'JWT_SECRET=s3cr3t-jwt', 'PLEX_CLAIM_TOKEN=s3cr3t-claim', 'SESSION_SECRET=s3cr3t-sess', 'TZ=Europe/Madrid', 'PUID=1000', 'DATABASE_URL=postgres://u:s3cr3t-url@h/db', 'EMPTY='];

describe('detail', () => {
  it('masks secrets', () => {
    const m = Object.fromEntries(maskEnv(ENV).map((e) => [e.key, e]));
    for (const k of ['DB_PASS', 'api_key', 'JWT_SECRET', 'PLEX_CLAIM_TOKEN', 'SESSION_SECRET']) expect(m[k]).toMatchObject({ value: '••••', masked: true });
    expect(m.TZ).toMatchObject({ value: 'Europe/Madrid', masked: false });
    expect(m.PUID.value).toBe('1000');
    expect(m.DATABASE_URL).toMatchObject({ value: 'postgres://u:••••@h/db', masked: true });
    expect(m.EMPTY.value).toBe('');
    expect(maskValue('X_TOKEN', 'abc')).toBe('••••');
  });
  it('the detail response contains no secret', async () => {
    const docker = new FakeDocker([{ id: 'abcabcabcabc', name: 'app', image: 'app:1', env: ENV, labels: { 'traefik.http.middlewares.auth.basicauth.users': 'admin:$apr1$s3cr3t-label', 'com.docker.compose.project': 'x' } }]);
    const { app, deps } = await makeApp({ docker });
    await createUser(deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const cookie = await loginCookie(app, 'ana', FAMILY_PASS);
    const r = await app.inject({ method: 'GET', url: '/api/server/containers/app/sheet', headers: { cookie } });
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toMatch(/s3cr3t/);
    expect(r.json()).toMatchObject({ image: 'app:1', restartPolicy: 'unless-stopped', networks: ['bridge'] });
    expect(r.json().labels['com.docker.compose.project']).toBe('x');
  });
});

describe('raw inspection', () => {
  it('admin only; returns the container JSON', async () => {
    const docker = new FakeDocker([{ id: 'abcabcabcabc', name: 'app', image: 'app:1', env: ENV }]);
    const { app, deps } = await makeApp({ docker });
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);
    const r = await app.inject({ method: 'GET', url: '/api/admin/docker/containers/app/inspect', headers: { cookie } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ Name: '/app', Config: { Image: 'app:1' } });

    await createUser(deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const fam = await loginCookie(app, 'ana', FAMILY_PASS);
    const rf = await app.inject({ method: 'GET', url: '/api/admin/docker/containers/app/inspect', headers: { cookie: fam } });
    expect(rf.statusCode).toBe(403);
  });
});
