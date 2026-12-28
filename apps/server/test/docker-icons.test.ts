import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIconStore } from '../src/server/docker/icons.js';
import { demoDocker } from './docker-fixtures.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, loginCookie, FAMILY_PASS } from './auth-helpers.js';
import { makeApp } from './helpers.js';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>';
const TREE = { svg: ['sonarr.svg', 'radarr.svg', 'jellyfin.svg', 'sonarr-dark.svg', 'draw-io.svg'] };
const PNGBYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

/** Simulated dashboard-icons CDN. */
const cdn = (async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.endsWith('/tree.json')) return new Response(JSON.stringify(TREE), { status: 200 });
  if (url.endsWith('/metadata.json')) return new Response(JSON.stringify({ sonarr: { aliases: ['Sonarr'], categories: ['media'] } }), { status: 200 });
  if (url.endsWith('.svg')) return new Response(SVG, { status: 200, headers: { 'content-type': 'image/svg+xml' } });
  if (url.endsWith('.png')) return new Response(PNGBYTES, { status: 200, headers: { 'content-type': 'image/png' } });
  return new Response('{}', { status: 404 });
}) as unknown as typeof fetch;

const tmp = () => mkdtempSync(join(tmpdir(), 'vigiarr-icons-'));

describe('icon store', () => {
  it('searches the catalog and resolves the image slug', async () => {
    const store = createIconStore({ dataDir: tmp(), fetchImpl: cdn });
    const hits = await store.search('sonarr');
    expect(hits.map((h) => h.slug)).toEqual(['sonarr', 'sonarr-dark']);
    expect(hits[0].url).toContain('/svg/sonarr.svg');
    expect(await store.search('Sonarr')).toHaveLength(2); // by alias
    expect(await store.search('')).toEqual([]);
    expect(store.localUrl('linuxserver/sonarr:latest')).toBeNull();
  });

  it('search ignores separators and tolerates subsequences (drawio → draw-io)', async () => {
    const store = createIconStore({ dataDir: tmp(), fetchImpl: cdn });
    const slugs = async (q: string) => (await store.search(q)).map((h) => h.slug);
    expect(await slugs('drawio')).toContain('draw-io');
    expect(await slugs('draw io')).toContain('draw-io');
    expect(await slugs('DRAW-IO')).toContain('draw-io');
    expect(await slugs('drio')).toContain('draw-io'); // subsequence
  });

  it('downloads a catalog icon and serves it; deletes the file name', async () => {
    const dir = tmp();
    const store = createIconStore({ dataDir: dir, fetchImpl: cdn });
    const file = await store.downloadSlug('sonarr');
    expect(file).toBe('sonarr.svg');
    expect(store.localUrl('sonarr')).toBe('/api/server/icons/sonarr.svg');
    expect(store.file('sonarr.svg')).toMatchObject({ type: 'image/svg+xml' });
    expect(store.file('../../secret.key')).toBeNull();
    expect(store.file('sonarr.txt')).toBeNull();
    await expect(store.downloadSlug('../evil')).rejects.toThrow('icon_slug');
  });

  it('downloads an http(s) URL with a derived name and validates the type', async () => {
    const store = createIconStore({ dataDir: tmp(), fetchImpl: cdn });
    const file = await store.downloadUrl('https://example.test/logo.png');
    expect(file).toMatch(/^u-[0-9a-f]{12}\.png$/);
    expect(store.file(file)?.type).toBe('image/png');
    await expect(store.downloadUrl('file:///etc/passwd')).rejects.toThrow();
  });

  it('in offline mode it neither queries nor downloads', async () => {
    const store = createIconStore({ dataDir: tmp(), fetchImpl: cdn, offline: true });
    expect(await store.search('sonarr')).toEqual([]);
    await expect(store.downloadSlug('sonarr')).rejects.toThrow('offline');
  });

  it('ensure downloads the derived icon in the background', async () => {
    const store = createIconStore({ dataDir: tmp(), fetchImpl: cdn });
    store.ensure('ghcr.io/linuxserver/sonarr:latest');
    for (let i = 0; i < 50 && !store.localUrl('sonarr'); i++) await new Promise((r) => setTimeout(r, 20));
    expect(store.localUrl('sonarr')).toBe('/api/server/icons/sonarr.svg');
  });
});

describe('icons: API', () => {
  it('the admin assigns a catalog icon and it is served; family users see it', async () => {
    const dir = tmp();
    const { app, deps } = await makeApp({ docker: demoDocker(), iconFetch: cdn, config: { secretKey: Buffer.alloc(32, 1), dataDir: dir, port: 0, trustedProxies: [], lanCidrs: [] } });
    await createUser(deps.db, { username: 'admin', password: 'contraseña-admin-1', role: 'admin' });
    await createUser(deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const admin = await adminCookie(app);
    const family = await loginCookie(app, 'ana', FAMILY_PASS);

    const search = await app.inject({ method: 'GET', url: '/api/admin/docker/icons/search?q=sonarr', headers: { cookie: admin } });
    expect(search.statusCode).toBe(200);
    expect(search.json().results[0].slug).toBe('sonarr');

    const assign = await app.inject({ method: 'POST', url: '/api/admin/docker/containers/sonarr/icon', headers: { cookie: admin }, payload: { slug: 'sonarr' } });
    expect(assign.statusCode).toBe(200);
    expect(assign.json().icon).toBe('/api/server/icons/sonarr.svg');

    const served = await app.inject({ method: 'GET', url: '/api/server/icons/sonarr.svg', headers: { cookie: family } });
    expect(served.statusCode).toBe(200);
    expect(served.headers['content-type']).toContain('image/svg+xml');

    const auto = await app.inject({ method: 'POST', url: '/api/admin/docker/containers/sonarr/icon', headers: { cookie: admin }, payload: { auto: true } });
    expect(auto.json()).toEqual({ icon: null });

    const denied = await app.inject({ method: 'POST', url: '/api/admin/docker/containers/sonarr/icon', headers: { cookie: family }, payload: { slug: 'sonarr' } });
    expect(denied.statusCode).toBe(403);
  });

  it('the derived icon is served locally after listing (invisible download)', async () => {
    const dir = tmp();
    const { app, deps } = await makeApp({ docker: demoDocker(), iconFetch: cdn, config: { secretKey: Buffer.alloc(32, 1), dataDir: dir, port: 0, trustedProxies: [], lanCidrs: [] } });
    await createUser(deps.db, { username: 'admin', password: 'contraseña-admin-1', role: 'admin' });
    const admin = await adminCookie(app);
    await app.inject({ method: 'GET', url: '/api/server/containers', headers: { cookie: admin } });
    let res = await app.inject({ method: 'GET', url: '/api/server/containers', headers: { cookie: admin } });
    for (let i = 0; i < 50 && res.json().containers.find((c: { name: string }) => c.name === 'sonarr').icon.startsWith('https'); i++) {
      await new Promise((r) => setTimeout(r, 20));
      res = await app.inject({ method: 'GET', url: '/api/server/containers', headers: { cookie: admin } });
    }
    expect(res.json().containers.find((c: { name: string }) => c.name === 'sonarr').icon).toBe('/api/server/icons/sonarr.svg');
  });
});
