import { describe, it, expect, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { resolveArrPoster } from '../src/media/adapters/arr-common.js';
import {
  approveSeerrRequest,
  declineSeerrRequest,
  fetchSeerrRequests,
  fetchSeerrUsers,
  requestSeerrMedia,
} from '../src/media/adapters/seerr.js';
import {
  clearQbittorrentSessionCache,
  deleteQbittorrentTorrent,
  fetchQbittorrentTorrents,
  pauseQbittorrentTorrent,
  resumeQbittorrentTorrent,
  setQbittorrentTorrentsForMount,
} from '../src/media/adapters/qbittorrent.js';
import {
  deleteSabnzbdItem,
  fetchSabnzbdQueue,
  pauseSabnzbdItem,
  resumeSabnzbdItem,
  setAllSabnzbdQueue,
} from '../src/media/adapters/sabnzbd.js';
import { fetchProwlarrIndexerIssues } from '../src/media/adapters/prowlarr.js';
import { createMediaService } from '../src/media/service.js';
import { saveConnection } from '../src/connections/store.js';
import { probe } from '../src/connections/probes.js';
import { evaluateAlerts } from '../src/alerts/engine.js';
import { users } from '../src/db/schema.js';
import { createUser } from '../src/users/repo.js';
import { makeApp } from './helpers.js';
import { withUsers, adminCookie, loginCookie, ADMIN_PASS, FAMILY_PASS } from './auth-helpers.js';

describe('Wave 1 — LOG-09 arr-common', () => {
  it('resolveArrPoster proxies /MediaCover/ safely without exposing apiKey', () => {
    expect(
      resolveArrPoster(
        [{ coverType: 'poster', url: '/radarr/MediaCover/5/poster.jpg?apikey=secret' }],
        'http://radarr:7878',
        'radarr',
      ),
    ).toBe('/api/media/poster/radarr?path=%2FMediaCover%2F5%2Fposter.jpg');
    expect(
      resolveArrPoster(
        { coverType: 'poster', url: '/MediaCover/9/poster.jpg' },
        'http://sonarr:8989',
        'sonarr',
      ),
    ).toBe('/api/media/poster/sonarr?path=%2FMediaCover%2F9%2Fposter.jpg');
    expect(resolveArrPoster([{ coverType: 'poster', url: '/other/img.jpg' }], 'http://r', 'radarr')).toBe('');
  });
});

describe('Wave 1 — A1 Multi-user Seerr, watched persistence & Transmission priority', () => {
  it('requestSeerrMedia sends X-Api-User header and userId body when seerrUserId is provided', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: any }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      calls.push({
        url: String(input),
        headers: (init?.headers as Record<string, string>) ?? {},
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return new Response(JSON.stringify({ id: 10 }), { status: 201 });
    };

    const conn = { url: 'http://seerr.local:5055', apiKey: 'seerr-secret' };
    const ok1 = await requestSeerrMedia(conn, 550, 'movie', undefined, mockFetch, 7);
    expect(ok1).toBe(true);
    expect(calls[0].headers['X-Api-User']).toBe('7');
    expect(calls[0].headers['X-Api-Key']).toBe('seerr-secret');
    expect(calls[0].body).toEqual({ mediaType: 'movie', mediaId: 550, userId: 7 });

    const ok2 = await requestSeerrMedia(conn, 551, 'movie', undefined, mockFetch, null);
    expect(ok2).toBe(true);
    expect(calls[1].headers['X-Api-User']).toBeUndefined();
    expect(calls[1].body).toEqual({ mediaType: 'movie', mediaId: 551 });
  });

  it('fetches Seerr users/requests and approves or declines requests', async () => {
    const called: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      called.push(`${method} ${url}`);
      if (url.includes('/api/v1/user?take=100')) {
        return new Response(
          JSON.stringify({
            results: [
              { id: 1, displayName: 'Admin', email: 'admin@home.arpa' },
              { id: 4, username: 'ana', avatar: '/a.png' },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/request?take=50')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: 101,
                status: 1,
                type: 'movie',
                createdAt: '2026-10-10T10:00:00.000Z',
                media: { tmdbId: 603, mediaType: 'movie' },
                requestedBy: { id: 4, displayName: 'Ana' },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/movie/603')) {
        return new Response(
          JSON.stringify({
            title: 'The Matrix',
            releaseDate: '1999-03-30',
            posterPath: '/matrix.jpg',
          }),
          { status: 200 },
        );
      }
      if (method === 'POST' && (url.endsWith('/approve') || url.endsWith('/decline'))) {
        return new Response(JSON.stringify({ status: 2 }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const conn = { url: 'http://seerr.local:5055', apiKey: 'k' };
    const usersList = await fetchSeerrUsers(conn, mockFetch);
    expect(usersList).toEqual([
      { id: 1, displayName: 'Admin', email: 'admin@home.arpa' },
      { id: 4, displayName: 'ana', avatar: '/a.png' },
    ]);

    const requests = await fetchSeerrRequests(conn, mockFetch);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      id: 101,
      status: 1,
      mediaType: 'movie',
      tmdbId: 603,
      title: 'The Matrix',
      year: 1999,
      poster: 'https://image.tmdb.org/t/p/w500/matrix.jpg',
      requestedBy: { id: 4, displayName: 'Ana' },
    });

    expect(await approveSeerrRequest(conn, 101, mockFetch)).toBe(true);
    expect(await declineSeerrRequest(conn, 101, mockFetch)).toBe(true);
    expect(called).toContain('POST http://seerr.local:5055/api/v1/request/101/approve');
    expect(called).toContain('POST http://seerr.local:5055/api/v1/request/101/decline');
  });

  it('persists watched state per user in SQLite user_media_state across service instances', async () => {
    const { deps } = await withUsers();
    const allUsers = deps.db.select().from(users).all();
    const adminUser = allUsers.find((u) => u.role === 'admin')!;
    const familyUser = allUsers.find((u) => u.role === 'family')!;

    const svc1 = createMediaService(deps);
    const t1 = await svc1.toggleWatched('rec-1', adminUser.id);
    expect(t1.isWatched).toBe(true);

    // Fresh MediaService instance reads persisted watched state from SQLite
    const svc2 = createMediaService(deps);
    const adminOverview = await svc2.getOverview({ userId: adminUser.id, role: 'admin' });
    const familyOverview = await svc2.getOverview({ userId: familyUser.id, role: 'family' });

    expect(adminOverview.recentlyAdded.find((m) => m.id === 'rec-1')?.isWatched).toBe(true);
    expect(familyOverview.recentlyAdded.find((m) => m.id === 'rec-1')?.isWatched).toBe(false);

    // Toggle off for admin
    const t2 = await svc2.toggleWatched('rec-1', adminUser.id);
    expect(t2.isWatched).toBe(false);
    const adminAfter = await svc2.getOverview({ userId: adminUser.id, role: 'admin' });
    expect(adminAfter.recentlyAdded.find((m) => m.id === 'rec-1')?.isWatched).toBe(false);
  });

  it('enforces admin guard on approve/decline and allows family to cancel only own pending requests', async () => {
    const deletedIds: number[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/v1/user?take=100')) {
        return new Response(JSON.stringify({ results: [{ id: 9, displayName: 'Ana' }] }), { status: 200 });
      }
      if (url.includes('/api/v1/request?take=50')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: 50,
                status: 1,
                type: 'movie',
                createdAt: '2026-10-10T10:00:00.000Z',
                media: { tmdbId: 100, mediaType: 'movie', title: 'Ana Pending' },
                requestedBy: { id: 9, displayName: 'Ana' },
              },
              {
                id: 51,
                status: 1,
                type: 'movie',
                createdAt: '2026-10-10T10:00:00.000Z',
                media: { tmdbId: 101, mediaType: 'movie', title: 'Admin Pending' },
                requestedBy: { id: 1, displayName: 'Admin' },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (method === 'POST' && url.includes('/approve')) return new Response('{}', { status: 200 });
      if (method === 'POST' && url.includes('/decline')) return new Response('{}', { status: 200 });
      if (method === 'DELETE' && url.includes('/api/v1/request/')) {
        const id = parseInt(url.split('/').pop()!, 10);
        deletedIds.push(id);
        return new Response(null, { status: 204 });
      }
      return new Response('{}', { status: 200 });
    };

    const { app, deps } = await makeApp({ iconFetch: mockFetch });
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const familyUser = await createUser(deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    saveConnection(deps.db, deps.config.secretKey, 'seerr', { url: 'http://seerr.local:5055', apiKey: 'k' });
    deps.db.update(users).set({ seerrUserId: 9 }).where(eq(users.id, familyUser.id)).run();

    const admin = await adminCookie(app);
    const fam = await loginCookie(app, 'ana', FAMILY_PASS);

    // Admin sees Seerr users
    const suRes = await app.inject({ method: 'GET', url: '/api/admin/users/seerr-users', headers: { cookie: admin } });
    expect(suRes.statusCode).toBe(200);
    expect(suRes.json()).toEqual({ connected: true, users: [{ id: 9, displayName: 'Ana' }] });

    // Family cannot approve/decline
    const famApprove = await app.inject({ method: 'POST', url: '/api/media/requests/50/approve', headers: { cookie: fam } });
    expect(famApprove.statusCode).toBe(403);
    const famDecline = await app.inject({ method: 'POST', url: '/api/media/requests/50/decline', headers: { cookie: fam } });
    expect(famDecline.statusCode).toBe(403);

    // Admin can approve
    const admApprove = await app.inject({ method: 'POST', url: '/api/media/requests/50/approve', headers: { cookie: admin } });
    expect(admApprove.statusCode).toBe(200);
    expect(admApprove.json().success).toBe(true);

    // Family listRequests marks own pending request as canCancel=true, other's as canCancel=false
    const famList = await app.inject({ method: 'GET', url: '/api/media/requests', headers: { cookie: fam } });
    expect(famList.statusCode).toBe(200);
    const reqs = famList.json().requests;
    expect(reqs.find((r: any) => r.id === 50).canCancel).toBe(true);
    expect(reqs.find((r: any) => r.id === 51).canCancel).toBe(false);

    // Family cannot cancel admin's request -> 403
    const cancelOther = await app.inject({ method: 'POST', url: '/api/media/requests/51/cancel', headers: { cookie: fam } });
    expect(cancelOther.statusCode).toBe(403);

    // Family can cancel own pending request -> 200
    const cancelOwn = await app.inject({ method: 'POST', url: '/api/media/requests/50/cancel', headers: { cookie: fam } });
    expect(cancelOwn.statusCode).toBe(200);
    expect(deletedIds).toContain(50);

    await app.close();
  });

  it('sends torrent-set bandwidthPriority RPC to Transmission on setPriority', async () => {
    const { deps } = await makeApp();
    saveConnection(deps.db, deps.config.secretKey, 'transmission', { url: 'http://localhost:9091' });

    const rpcCalls: Array<{ method: string; arguments: any }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      if (String(input).includes('/transmission/rpc')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        rpcCalls.push(body);
        if (body.method === 'torrent-get') {
          return new Response(
            JSON.stringify({
              result: 'success',
              arguments: {
                torrents: [
                  { id: 7, name: 'Test.iso', hashString: 'abc', status: 4, percentDone: 0.5, rateDownload: 1000, sizeWhenDone: 10000 },
                ],
              },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ result: 'success' }), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    };

    const service = createMediaService(deps, mockFetch);
    await service.setPriority('transmission:7', 'high');
    await service.setPriority('transmission:7', 'low');
    await service.setPriority('transmission:7', 'normal');

    const setCalls = rpcCalls.filter((c) => c.method === 'torrent-set');
    expect(setCalls.map((c) => c.arguments)).toEqual([
      { ids: [7], bandwidthPriority: 1 },
      { ids: [7], bandwidthPriority: -1 },
      { ids: [7], bandwidthPriority: 0 },
    ]);
  });
});

describe('Wave 1 — B2 qBittorrent, SABnzbd & Prowlarr adapters', () => {
  beforeEach(() => {
    clearQbittorrentSessionCache();
  });

  it('fetchQbittorrentTorrents authenticates SID cookie, maps states, and pause/resume fall back from v4 to v5 on 404', async () => {
    const calls: Array<{ url: string; method: string; cookie?: string; body?: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const headers = (init?.headers as Record<string, string>) ?? {};
      calls.push({ url, method, cookie: headers.Cookie, body: init?.body ? String(init.body) : undefined });

      if (url.endsWith('/api/v2/auth/login')) {
        return new Response('Ok.', {
          status: 200,
          headers: { 'set-cookie': 'SID=qbit-sid-123; HttpOnly; Path=/' },
        });
      }
      if (url.endsWith('/api/v2/torrents/info')) {
        return new Response(
          JSON.stringify([
            { hash: 'h1', name: 'Movie.A', state: 'downloading', progress: 0.4, dlspeed: 5_000_000, upspeed: 0, eta: 120, size: 1_000_000_000, downloaded: 400_000_000, save_path: '/mnt/data/movies' },
            { hash: 'h2', name: 'Movie.B', state: 'stoppedDL', progress: 0.2, dlspeed: 0, upspeed: 0, eta: 8640000, size: 500_000_000, downloaded: 100_000_000, save_path: '/mnt/other/movies' },
            { hash: 'h3', name: 'Movie.C', state: 'queuedDL', progress: 0, dlspeed: 0, upspeed: 0, eta: 8640000, size: 500_000_000, downloaded: 0, save_path: '/mnt/data/tv' },
            { hash: 'h4', name: 'Movie.D', state: 'stalledUP', progress: 1, dlspeed: 0, upspeed: 250_000, eta: 8640000, size: 800_000_000, downloaded: 800_000_000, save_path: '/mnt/data/movies' },
          ]),
          { status: 200 },
        );
      }
      // Simulate qBittorrent v5: /pause and /resume return 404, /stop and /start return 200
      if (url.endsWith('/api/v2/torrents/pause') || url.endsWith('/api/v2/torrents/resume')) {
        return new Response('Not Found', { status: 404 });
      }
      if (url.endsWith('/api/v2/torrents/stop') || url.endsWith('/api/v2/torrents/start') || url.endsWith('/api/v2/torrents/delete')) {
        return new Response('', { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const conn = { url: 'http://qbit.local:8080', apiKey: 'admin:secretpass' };
    const items = await fetchQbittorrentTorrents(conn, mockFetch);
    expect(items).toHaveLength(4);
    expect(items[0]).toMatchObject({ id: 'qbittorrent:h1', client: 'qbittorrent', status: 'downloading', progress: 40, speedBytesPerSec: 5_000_000, downloadId: 'h1' });
    expect(items[1]).toMatchObject({ id: 'qbittorrent:h2', status: 'paused', etaSeconds: 0 });
    expect(items[2]).toMatchObject({ id: 'qbittorrent:h3', status: 'queued' });
    expect(items[3]).toMatchObject({ id: 'qbittorrent:h4', status: 'seeding', speedBytesPerSec: 250_000 });

    // SID cookie was sent to /torrents/info
    expect(calls.find((c) => c.url.endsWith('/api/v2/torrents/info'))?.cookie).toBe('SID=qbit-sid-123');

    // v4 -> v5 fallback
    expect(await pauseQbittorrentTorrent(conn, 'h1', mockFetch)).toBe(true);
    expect(calls.some((c) => c.url.endsWith('/api/v2/torrents/pause'))).toBe(true);
    expect(calls.some((c) => c.url.endsWith('/api/v2/torrents/stop') && c.body === 'hashes=h1')).toBe(true);

    expect(await resumeQbittorrentTorrent(conn, 'h1', mockFetch)).toBe(true);
    expect(calls.some((c) => c.url.endsWith('/api/v2/torrents/resume'))).toBe(true);
    expect(calls.some((c) => c.url.endsWith('/api/v2/torrents/start') && c.body === 'hashes=h1')).toBe(true);

    expect(await deleteQbittorrentTorrent(conn, 'h1', false, mockFetch)).toBe(true);

    // Mount-scoped pause only targets hashes under /mnt/data
    const pausedCount = await setQbittorrentTorrentsForMount(conn, '/mnt/data', true, ['/', '/mnt/data', '/mnt/other'], mockFetch);
    expect(pausedCount).toBe(3);
    const stopForMount = calls.filter((c) => c.url.endsWith('/api/v2/torrents/stop')).at(-1);
    expect(stopForMount?.body).toBe('hashes=h1%7Ch3%7Ch4');
  });

  it('deduplicates qBittorrent torrents against Radarr queue in MediaService', async () => {
    const { deps } = await makeApp();
    saveConnection(deps.db, deps.config.secretKey, 'qbittorrent', { url: 'http://qbit.local:8080', apiKey: null });
    saveConnection(deps.db, deps.config.secretKey, 'radarr', { url: 'http://radarr.local:7878', apiKey: 'rk' });

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/api/v2/torrents/info')) {
        return new Response(
          JSON.stringify([
            { hash: 'deadbeef1234', name: 'Dune.2024.2160p', state: 'downloading', progress: 0.6, dlspeed: 20_000_000, eta: 90, size: 10_000_000_000, downloaded: 6_000_000_000 },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/api/v3/queue')) {
        return new Response(
          JSON.stringify({
            records: [
              { id: 1, title: 'Dune.2024.2160p', downloadId: 'DEADBEEF1234', size: 10_000_000_000, sizeleft: 4_000_000_000, movie: { title: 'Dune: Part Two', year: 2024 } },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('[]', { status: 200 });
    };

    const service = createMediaService(deps, mockFetch);
    const downloads = await service.getDownloads();
    expect(downloads).toHaveLength(1);
    expect(downloads[0]).toMatchObject({
      id: 'qbittorrent:deadbeef1234',
      client: 'qbittorrent',
      title: 'Dune: Part Two (2024)',
      progress: 60,
    });
  });

  it('fetchSabnzbdQueue maps usenet slots and pause/resume/delete/toggleAll hit right endpoints', async () => {
    const urls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('mode=queue') && !url.includes('name=')) {
        return new Response(
          JSON.stringify({
            queue: {
              paused: false,
              kbpersec: '12000',
              slots: [
                {
                  nzo_id: 'SABnzbd_nzo_abc123',
                  filename: 'Interstellar.2014.2160p',
                  status: 'Downloading',
                  percentage: '50',
                  mb: '1000',
                  mbleft: '500',
                  timeleft: '00:05:00',
                  priority: 'High',
                },
                {
                  nzo_id: 'SABnzbd_nzo_def456',
                  filename: 'Arrival.2016.1080p',
                  status: 'Paused',
                  percentage: '25',
                  mb: '800',
                  mbleft: '600',
                  timeleft: '00:10:00',
                  priority: 'Low',
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status: true }), { status: 200 });
    };

    const conn = { url: 'http://sab.local:8080', apiKey: 'sab-key' };
    const items = await fetchSabnzbdQueue(conn, mockFetch);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      id: 'sabnzbd:SABnzbd_nzo_abc123',
      client: 'sabnzbd',
      protocol: 'usenet',
      progress: 50,
      status: 'downloading',
      priority: 'high',
      etaSeconds: 300,
    });
    expect(items[0].speedBytesPerSec).toBeGreaterThan(0);
    expect(items[0].downloadedBytes).toBe(500 * 1024 * 1024);
    expect(items[0].totalBytes).toBe(1000 * 1024 * 1024);
    expect(items[1]).toMatchObject({
      id: 'sabnzbd:SABnzbd_nzo_def456',
      status: 'paused',
      priority: 'low',
      etaSeconds: 0,
    });

    expect(await pauseSabnzbdItem(conn, 'SABnzbd_nzo_abc123', mockFetch)).toBe(true);
    expect(await resumeSabnzbdItem(conn, 'SABnzbd_nzo_abc123', mockFetch)).toBe(true);
    expect(await deleteSabnzbdItem(conn, 'SABnzbd_nzo_abc123', mockFetch)).toBe(true);
    await setAllSabnzbdQueue(conn, true, mockFetch);
    expect(urls.some((u) => u.includes('mode=pause') && u.includes('apikey=sab-key'))).toBe(true);
  });

  it('fetchProwlarrIndexerIssues detects failing indexers and evaluateAlerts emits media:prowlarr:indexers with 60s cache', async () => {
    let prowlarrCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/indexerstatus')) {
        prowlarrCalls += 1;
        return new Response(
          JSON.stringify([
            {
              indexerId: 12,
              disabledTill: new Date(Date.now() + 3600_000).toISOString(),
              mostRecentFailure: new Date().toISOString(),
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/indexer')) {
        return new Response(JSON.stringify([{ id: 12, name: '1337x', enable: true }]), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    };

    const issues = await fetchProwlarrIndexerIssues({ url: 'http://prowlarr.local:9696', apiKey: 'pk' }, mockFetch);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ id: 12, name: '1337x' });

    // Alerts integration with 60s cache
    prowlarrCalls = 0;
    let now = 20_000_000;
    const { deps } = await makeApp({
      clock: () => now,
      iconFetch: mockFetch,
      monitor: { latest: () => ({ raid: [], disks: [] }), tick: async () => undefined } as never,
    });
    saveConnection(deps.db, deps.config.secretKey, 'prowlarr', { url: 'http://prowlarr.local:9696', apiKey: 'pk' });

    const res1 = await evaluateAlerts(deps);
    const alert = res1.alerts.find((a) => a.id === 'media:prowlarr:indexers');
    expect(alert).toBeDefined();
    expect(alert?.level).toBe('aviso');
    expect(alert?.detail).toContain('1337x');
    expect(prowlarrCalls).toBe(1);

    // Within 60s cache window: no extra HTTP call
    now += 15_000;
    const res2 = await evaluateAlerts(deps);
    expect(res2.alerts.some((a) => a.id === 'media:prowlarr:indexers')).toBe(true);
    expect(prowlarrCalls).toBe(1);
  });

  it('probes prowlarr, sabnzbd and qbittorrent connections accurately', async () => {
    const prowlarrFetch: typeof fetch = async (url, init) => {
      expect(String(url)).toBe('http://p:9696/api/v1/system/status');
      expect((init?.headers as Record<string, string>)['X-Api-Key']).toBe('pk');
      return new Response(JSON.stringify({ version: '1.25.0' }), { status: 200 });
    };
    expect(await probe('prowlarr', { url: 'http://p:9696', apiKey: 'pk' }, prowlarrFetch)).toEqual({
      ok: true,
      detail: '1.25.0',
    });

    const sabFetch: typeof fetch = async (url) => {
      expect(String(url)).toContain('/api?mode=version&output=json&apikey=sk');
      return new Response(JSON.stringify({ version: '4.3.2' }), { status: 200 });
    };
    expect(await probe('sabnzbd', { url: 'http://s:8080', apiKey: 'sk' }, sabFetch)).toEqual({
      ok: true,
      detail: 'SABnzbd 4.3.2',
    });

    const qbitFetch: typeof fetch = async (url) => {
      if (String(url).endsWith('/api/v2/auth/login')) {
        return new Response('Ok.', { status: 200, headers: { 'set-cookie': 'SID=abc999; Path=/' } });
      }
      if (String(url).endsWith('/api/v2/app/version')) {
        return new Response('v5.0.1', { status: 200 });
      }
      return new Response('', { status: 404 });
    };
    expect(await probe('qbittorrent', { url: 'http://q:8080', apiKey: 'admin:pass' }, qbitFetch)).toEqual({
      ok: true,
      detail: 'v5.0.1',
    });
  });
});
