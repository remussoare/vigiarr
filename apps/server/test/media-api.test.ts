import { describe, it, expect } from 'vitest';
import { withUsers, adminCookie } from './auth-helpers.js';

describe('Media REST API', () => {
  it('GET /api/media/overview returns full dashboard data', async () => {
    const { app } = await withUsers();
    const cookie = await adminCookie(app);
    const res = await app.inject({
      method: 'GET',
      url: '/api/media/overview',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.downloads).toBeDefined();
    expect(body.calendar).toBeDefined();
    expect(body.recentlyAdded).toBeDefined();
    expect(body.trending).toBeDefined();
    expect(body.cleanuparr).toBeDefined();
  });

  it('GET /api/media/search returns dual search results', async () => {
    const { app } = await withUsers();
    const cookie = await adminCookie(app);
    const res = await app.inject({
      method: 'GET',
      url: '/api/media/search?q=Dune',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.library).toBeDefined();
    expect(body.seerr).toBeDefined();
  });

  it('POST /api/media/downloads/:id/pause updates item state', async () => {
    const { app } = await withUsers();
    const cookie = await adminCookie(app);
    const res = await app.inject({
      method: 'POST',
      url: '/api/media/downloads/dl-item-1/pause',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('paused');
  });

  it('POST /api/media/downloads/:id/priority updates item priority', async () => {
    const { app } = await withUsers();
    const cookie = await adminCookie(app);
    const res = await app.inject({
      method: 'POST',
      url: '/api/media/downloads/dl-item-1/priority',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ priority: 'low' }),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().priority).toBe('low');
  });

  it('DELETE /api/media/downloads/:id removes item', async () => {
    const { app } = await withUsers();
    const cookie = await adminCookie(app);
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/media/downloads/dl-item-2',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().success).toBe(true);
  });

  it('POST /api/media/requests submits a request', async () => {
    const { app } = await withUsers();
    const cookie = await adminCookie(app);
    const res = await app.inject({
      method: 'POST',
      url: '/api/media/requests',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ tmdbId: 933260, mediaType: 'movie' }),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().success).toBe(true);
  });

  it('POST /api/media/watched/:id toggles watched status', async () => {
    const { app } = await withUsers();
    const cookie = await adminCookie(app);
    const res = await app.inject({
      method: 'POST',
      url: '/api/media/watched/rec-1',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().isWatched).toBe(true);
  });

  it('POST /api/media/requests accepts seasons array and all', async () => {
    const { app } = await withUsers();
    const cookie = await adminCookie(app);
    const res = await app.inject({
      method: 'POST',
      url: '/api/media/requests',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ tmdbId: 100088, mediaType: 'tv', seasons: [1, 2] }),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().success).toBe(true);
  });

  it('GET /api/media/stream/:id redirects or streams video', async () => {
    const { app } = await withUsers();
    const cookie = await adminCookie(app);
    const res = await app.inject({
      method: 'GET',
      url: '/api/media/stream/rec-1',
      headers: { cookie },
    });
    // In mock mode without jellyfin, it redirects to sample video
    expect([200, 206, 302]).toContain(res.statusCode);
  });

  it('GET /api/media/discover/:section returns paginated section items', async () => {
    const { app } = await withUsers();
    const cookie = await adminCookie(app);
    const res = await app.inject({
      method: 'GET',
      url: '/api/media/discover/trending?page=1',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const items = res.json();
    expect(Array.isArray(items)).toBe(true);
    expect(items.length).toBeGreaterThan(0);
  });

  it('DELETE /api/media/library/:id excludes item from recentlyAdded immediately', async () => {
    const { app } = await withUsers();
    const cookie = await adminCookie(app);

    // Initial check: rec-1 exists
    const before = await app.inject({
      method: 'GET',
      url: '/api/media/overview',
      headers: { cookie },
    });
    expect(before.json().recentlyAdded.some((m: any) => m.id === 'rec-1')).toBe(true);

    // Delete rec-1
    const del = await app.inject({
      method: 'DELETE',
      url: '/api/media/library/rec-1?deleteFiles=true',
      headers: { cookie },
    });
    expect(del.statusCode).toBe(200);
    expect(del.json().success).toBe(true);

    // Overview after deletion: rec-1 is filtered out immediately
    const after = await app.inject({
      method: 'GET',
      url: '/api/media/overview',
      headers: { cookie },
    });
    expect(after.json().recentlyAdded.some((m: any) => m.id === 'rec-1')).toBe(false);
  });

  it('GET /api/media/seerr/tv/:tmdbId/seasons returns real or fallback seasons', async () => {
    const { app } = await withUsers();
    const cookie = await adminCookie(app);
    const res = await app.inject({
      method: 'GET',
      url: '/api/media/seerr/tv/100088/seasons',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const seasons = res.json();
    expect(Array.isArray(seasons)).toBe(true);
    expect(seasons.length).toBeGreaterThan(0);
    expect(seasons[0]).toHaveProperty('seasonNumber');
  });

  it('DELETE /api/media/requests/:tmdbId cancels request and reverts status to not_requested', async () => {
    const { app } = await withUsers();
    const cookie = await adminCookie(app);

    // 1. Request an item
    const reqRes = await app.inject({
      method: 'POST',
      url: '/api/media/requests',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ tmdbId: 933260, mediaType: 'movie' }),
    });
    expect(reqRes.statusCode).toBe(200);

    // 2. Check overview shows requested
    const over1 = await app.inject({
      method: 'GET',
      url: '/api/media/overview',
      headers: { cookie },
    });
    const item1 = over1.json().popular.find((p: any) => p.tmdbId === 933260);
    if (item1) expect(item1.status).toBe('requested');

    // 3. Cancel request
    const delRes = await app.inject({
      method: 'DELETE',
      url: '/api/media/requests/933260?mediaType=movie',
      headers: { cookie },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().success).toBe(true);

    // 4. Check overview shows not_requested
    const over2 = await app.inject({
      method: 'GET',
      url: '/api/media/overview',
      headers: { cookie },
    });
    const item2 = over2.json().popular.find((p: any) => p.tmdbId === 933260);
    if (item2) expect(item2.status).toBe('not_requested');
  });

  it('GET /api/media/overview reads the container ports when they are not configured in connections', async () => {
    const { FakeDocker } = await import('../src/server/docker/fake.js');
    const { makeApp } = await import('./helpers.js');
    const fake = new FakeDocker([
      { id: 'jf1', name: 'jellyfin', image: 'jellyfin/jellyfin:latest', ports: [{ private: 8096, public: 18096 }] },
      { id: 'rad1', name: 'radarr', image: 'linuxserver/radarr:latest', ports: [{ private: 7878, public: 17878 }] },
    ]);
    const { app, deps } = await makeApp({ docker: fake });
    const { createUser } = await import('../src/users/repo.js');
    const { saveSettings } = await import('../src/settings/store.js');
    saveSettings(deps.db, { serverLanHost: '192.168.1.100' });
    await createUser(deps.db, { username: 'admin', password: 'password-largo', role: 'admin' });
    const cookie = await adminCookie(app, 'admin', 'password-largo');

    const res = await app.inject({
      method: 'GET',
      url: '/api/media/overview',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.jellyfinUrl).toBe('http://192.168.1.100:18096');
    expect(body.radarrUrl).toBe('http://192.168.1.100:17878');
  });

  it('the panel media actions are recorded in Activity (family users see them by default)', async () => {
    const { app, deps } = await withUsers();
    const cookie = await adminCookie(app);
    const call = (method: 'POST' | 'DELETE', url: string, body?: unknown) =>
      app.inject({ method, url, headers: body ? { cookie, 'content-type': 'application/json' } : { cookie }, ...(body ? { body: JSON.stringify(body) } : {}) });
    await call('POST', '/api/media/downloads/dl-item-1/pause');
    await call('POST', '/api/media/downloads/dl-item-1/resume');
    await call('POST', '/api/media/requests', { tmdbId: 933260, mediaType: 'movie' });
    const { activityFeed } = await import('../src/server/activity/store.js');
    const fam = activityFeed(deps, 'family', { historyLimit: 20 });
    expect(fam.history.map((h) => h.title).reverse()).toEqual(['Pause download', 'Resume download', 'Request a movie in Seerr']);
    expect(fam.history.every((h) => h.kind === 'media' && h.status === 'passed' && h.by === 'admin')).toBe(true);
  });

  it('includes the movie/series title in Activity when provided', async () => {
    const { app, deps } = await withUsers();
    const cookie = await adminCookie(app);
    const call = (method: 'POST' | 'DELETE', url: string, body?: unknown) =>
      app.inject({ method, url, headers: body ? { cookie, 'content-type': 'application/json' } : { cookie }, ...(body ? { body: JSON.stringify(body) } : {}) });
    await call('POST', '/api/media/requests', { tmdbId: 933260, mediaType: 'movie', title: 'Dune' });
    await call('DELETE', '/api/media/requests/933260?mediaType=movie&title=Dune');
    await call('DELETE', '/api/media/library/item-1?title=Dune');
    await call('POST', '/api/media/downloads/dl-item-1/pause?title=Dune');
    const { activityFeed } = await import('../src/server/activity/store.js');
    const fam = activityFeed(deps, 'family', { historyLimit: 20 });
    expect(fam.history.map((h) => h.title).reverse()).toEqual([
      'Request movie: Dune',
      'Cancel request: Dune',
      'Delete from library: Dune',
      'Pause download: Dune',
    ]);
  });
});
