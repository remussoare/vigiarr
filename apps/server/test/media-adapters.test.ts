import { describe, it, expect } from 'vitest';
import { createMediaService } from '../src/media/service.js';
import { makeApp } from './helpers.js';
import { saveConnection } from '../src/connections/store.js';

describe('MediaService', () => {
  it('returns fallback mock data when services are not configured', async () => {
    const { deps } = await makeApp();
    const service = createMediaService(deps);
    const overview = await service.getOverview();
    expect(overview.downloads.length).toBeGreaterThan(0);
    expect(overview.calendar.length).toBeGreaterThan(0);
    expect(overview.recentlyAdded.length).toBeGreaterThan(0);
    expect(overview.trending.length).toBeGreaterThan(0);
    expect(overview.popular.length).toBeGreaterThan(0);
  });

  it('pauses and resumes a download item in mock mode', async () => {
    const { deps } = await makeApp();
    const service = createMediaService(deps);
    const paused = await service.pauseDownload('dl-item-1');
    expect(paused.status).toBe('paused');
    const resumed = await service.resumeDownload('dl-item-1');
    expect(resumed.status).toBe('downloading');
  });

  it('updates priority on a download item in mock mode', async () => {
    const { deps } = await makeApp();
    const service = createMediaService(deps);
    const updated = await service.setPriority('dl-item-1', 'low');
    expect(updated.priority).toBe('low');
  });

  it('searches library and seerr simultaneously in mock mode', async () => {
    const { deps } = await makeApp();
    const service = createMediaService(deps);
    const res = await service.search('Dune');
    expect(res.library.length).toBeGreaterThan(0);
    expect(res.seerr.length).toBeGreaterThan(0);
  });

  it('toggles watched status on a media item in mock mode', async () => {
    const { deps } = await makeApp();
    const service = createMediaService(deps);
    const res1 = await service.toggleWatched('rec-1');
    expect(res1.isWatched).toBe(true);
    const res2 = await service.toggleWatched('rec-1');
    expect(res2.isWatched).toBe(false);
  });

  it('cancels a download item in mock mode', async () => {
    const { deps } = await makeApp();
    const service = createMediaService(deps);
    const ok = await service.cancelDownload('dl-item-3');
    expect(ok).toBe(true);
    const overview = await service.getOverview();
    expect(overview.downloads.some((d) => d.id === 'dl-item-3')).toBe(false);
  });

  it('fetches real Radarr queue and calendar when Radarr is configured', async () => {
    const { deps } = await makeApp();
    saveConnection(deps.db, deps.config.secretKey, 'radarr', {
      url: 'http://radarr.local:7878',
      apiKey: 'radarr-api-key-123',
    });

    const mockFetch: typeof fetch = async (input, init) => {
      const urlStr = String(input);
      const headers = (init?.headers as Record<string, string>) || {};

      expect(headers['X-Api-Key']).toBe('radarr-api-key-123');

      if (urlStr.includes('/api/v3/queue')) {
        return new Response(
          JSON.stringify({
            page: 1,
            pageSize: 50,
            totalRecords: 1,
            records: [
              {
                id: 42,
                title: 'Oppenheimer.2023.2160p...',
                size: 50000000000,
                sizeleft: 10000000000,
                timeleft: '00:05:00',
                status: 'Downloading',
                trackedDownloadState: 'Downloading',
                movie: {
                  title: 'Oppenheimer',
                  year: 2023,
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (urlStr.includes('/api/v3/calendar')) {
        return new Response(
          JSON.stringify([
            {
              id: 99,
              title: 'Avatar 3',
              year: 2025,
              inCinemas: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString(),
              hasFile: false,
              images: [{ coverType: 'poster', remoteUrl: 'https://tmdb.org/poster.jpg' }],
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      return new Response('not found', { status: 404 });
    };

    const service = createMediaService(deps, mockFetch);
    const overview = await service.getOverview();

    // Verify real Radarr queue mapping
    expect(overview.downloads).toHaveLength(1);
    expect(overview.downloads[0]).toMatchObject({
      id: 'radarr:42',
      title: 'Oppenheimer (2023)',
      client: 'radarr',
      progress: 80,
      status: 'downloading',
    });
    expect(overview.downloads[0].speedBytesPerSec).toBeGreaterThan(0);

    // Verify real Radarr calendar mapping
    expect(overview.calendar).toHaveLength(1);
    expect(overview.calendar[0]).toMatchObject({
      id: 'radarr-cal-99',
      title: 'Avatar 3',
      client: 'radarr',
      thumb: 'https://tmdb.org/poster.jpg',
      inLibrary: false,
    });
  });

  it('includes past broadcasts in the calendar when calendarShowPastDays is enabled', async () => {
    const { deps } = await makeApp();
    const { saveSettings } = await import('../src/settings/store.js');
    saveConnection(deps.db, deps.config.secretKey, 'radarr', {
      url: 'http://radarr.local:7878',
      apiKey: 'radarr-key',
    });

    const fourDaysAgo = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString();
    const threeDaysAhead = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();

    const mockFetch: typeof fetch = async (input) => {
      const urlStr = String(input);
      if (urlStr.includes('/api/v3/queue')) {
        return new Response(JSON.stringify({ records: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (urlStr.includes('/api/v3/calendar')) {
        return new Response(
          JSON.stringify([
            { id: 10, title: 'Película Pasada', year: 2024, digitalRelease: fourDaysAgo, hasFile: false, images: [] },
            { id: 11, title: 'Película Futura', year: 2024, inCinemas: threeDaysAhead, hasFile: false, images: [] },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    };

    const service = createMediaService(deps, mockFetch);

    // 1. By default (disabled): only the future movie appears
    const over1 = await service.getOverview();
    expect(over1.calendar.map((c) => c.title)).toContain('Película Futura');
    expect(over1.calendar.map((c) => c.title)).not.toContain('Película Pasada');

    // 2. Enabled: both movies appear
    saveSettings(deps.db, { calendarShowPastDays: true, calendarPastDays: 7 });
    const over2 = await service.getOverview();
    expect(over2.calendar.map((c) => c.title)).toContain('Película Futura');
    expect(over2.calendar.map((c) => c.title)).toContain('Película Pasada');
  });

  it('cancels a real Radarr download and invokes Radarr DELETE queue endpoint', async () => {
    const { deps } = await makeApp();
    saveConnection(deps.db, deps.config.secretKey, 'radarr', {
      url: 'http://radarr.local:7878',
      apiKey: 'radarr-api-key-123',
    });

    let deleteCalled = false;
    const mockFetch: typeof fetch = async (input, init) => {
      const urlStr = String(input);
      if (init?.method === 'DELETE' && urlStr.includes('/api/v3/queue/42')) {
        deleteCalled = true;
        return new Response(null, { status: 200 });
      }
      return new Response(JSON.stringify({ records: [] }), { status: 200 });
    };

    const service = createMediaService(deps, mockFetch);
    const ok = await service.cancelDownload('radarr:42');
    expect(ok).toBe(true);
    expect(deleteCalled).toBe(true);
  });

  it('fetches real Seerr discover and forwards media requests', async () => {
    const { deps } = await makeApp();
    saveConnection(deps.db, deps.config.secretKey, 'seerr', {
      url: 'http://seerr.local:5055',
      apiKey: 'seerr-key-456',
    });

    let requestBody: any = null;
    const mockFetch: typeof fetch = async (input, init) => {
      const urlStr = String(input);
      const headers = (init?.headers as Record<string, string>) || {};
      expect(headers['X-Api-Key']).toBe('seerr-key-456');

      if (urlStr.includes('/api/v1/discover/trending')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: 1022789,
                mediaType: 'movie',
                title: 'Inside Out 2',
                overview: 'Riley is a teenager now.',
                releaseDate: '2024-06-11',
                posterPath: '/vpnVM9B6NMmQpWeZvzLvDESb2QY.jpg',
                voteAverage: 7.6,
                mediaInfo: { status: 5 },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (urlStr.includes('/api/v1/discover/')) {
        return new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (init?.method === 'POST' && urlStr.includes('/api/v1/request')) {
        requestBody = JSON.parse(init.body as string);
        return new Response(JSON.stringify({ id: 1 }), { status: 201 });
      }

      return new Response('not found', { status: 404 });
    };

    const service = createMediaService(deps, mockFetch);
    const overview = await service.getOverview();

    expect(overview.trending).toHaveLength(1);
    expect(overview.trending[0]).toMatchObject({
      id: 'seerr-movie-1022789',
      tmdbId: 1022789,
      title: 'Inside Out 2',
      year: 2024,
      status: 'available',
      poster: 'https://image.tmdb.org/t/p/w500/vpnVM9B6NMmQpWeZvzLvDESb2QY.jpg',
    });

    const res = await service.requestSeerr(1022789, 'movie');
    expect(res.success).toBe(true);
    expect(requestBody).toEqual({ mediaType: 'movie', mediaId: 1022789 });
  });

  it('fetches real Jellyfin recently added items with media specs and auth image', async () => {
    const { deps } = await makeApp();
    saveConnection(deps.db, deps.config.secretKey, 'jellyfin', {
      url: 'http://jellyfin.local:8096',
      apiKey: 'jellyfin-token-xyz',
    });

    const mockFetch: typeof fetch = async (input, init) => {
      const urlStr = String(input);
      const headers = (init?.headers as Record<string, string>) || {};
      expect(headers.Authorization).toBe('MediaBrowser Token="jellyfin-token-xyz"');

      if (urlStr.includes('/Items/item-jf-1/Images/Primary')) {
        expect((init?.headers as Record<string, string>)?.Authorization).toContain('jellyfin-token-xyz');
        return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }

      if (urlStr.includes('/Items')) {
        return new Response(
          JSON.stringify({
            Items: [
              {
                Id: 'item-jf-1',
                Name: 'Furiosa: A Mad Max Saga',
                ProductionYear: 2024,
                Type: 'Movie',
                CommunityRating: 7.8,
                UserData: { Played: true },
                MediaStreams: [
                  { Type: 'Video', Codec: 'hevc', Width: 3840, Height: 2160 },
                  { Type: 'Audio', Codec: 'truehd', DisplayTitle: 'Dolby Atmos 7.1' },
                ],
                MediaSources: [{ Size: 48000000000 }],
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    };

    const service = createMediaService(deps, mockFetch);
    const overview = await service.getOverview();

    expect(overview.recentlyAdded).toHaveLength(1);
    expect(overview.recentlyAdded[0]).toMatchObject({
      id: 'jellyfin-item-jf-1',
      title: 'Furiosa: A Mad Max Saga',
      year: 2024,
      type: 'movie',
      rating: 7.8,
      isWatched: true,
      specs: {
        resolution: '2160p 4K',
        codec: 'HEVC',
        audio: 'Dolby Atmos 7.1',
      },
    });
    expect(overview.recentlyAdded[0].poster).toBe('/api/media/poster/jellyfin/item-jf-1');
    expect(overview.recentlyAdded[0].poster).not.toContain('jellyfin-token-xyz');
    const posterImg = await service.fetchPoster?.('jellyfin', 'item-jf-1');
    expect(posterImg?.contentType).toBe('image/jpeg');
    expect(posterImg?.bytes.length).toBe(4);
  });

  it('handles service errors gracefully without failing overview', async () => {
    const { deps } = await makeApp();
    saveConnection(deps.db, deps.config.secretKey, 'radarr', {
      url: 'http://offline-radarr:7878',
      apiKey: 'bad-key',
    });

    const mockFetch: typeof fetch = async () => {
      throw new Error('Network timeout');
    };

    const service = createMediaService(deps, mockFetch);
    const overview = await service.getOverview();

    // Should not throw, should return safe empty arrays for failing service
    expect(overview.downloads).toEqual([]);
    expect(overview.calendar).toEqual([]);
  });

  it('maps torrent seeding status correctly for completed queue items', async () => {
    const { deps } = await makeApp();
    saveConnection(deps.db, deps.config.secretKey, 'radarr', {
      url: 'http://radarr.local:7878',
      apiKey: 'radarr-key',
    });

    const mockFetch: typeof fetch = async (input) => {
      const urlStr = String(input);
      if (urlStr.includes('/api/v3/queue')) {
        return new Response(
          JSON.stringify([
            {
              id: 88,
              title: 'Dune.Part.Two.2024.UHD',
              size: 54000000000,
              sizeleft: 0,
              timeleft: '00:00:00',
              status: 'Completed',
              trackedDownloadState: 'Imported',
              protocol: 'torrent',
              movie: { title: 'Dune: Part Two', year: 2024 },
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    };

    const service = createMediaService(deps, mockFetch);
    const overview = await service.getOverview();

    expect(overview.downloads).toHaveLength(1);
    expect(overview.downloads[0].status).toBe('seeding');
    expect(overview.downloads[0].progress).toBe(100);
    expect(overview.downloads[0].protocol).toBe('torrent');
    expect(overview.downloads[0].sizeFormatted).toBeDefined();
  });

  it('maps addedLabel and webUrl for recently added items', async () => {
    const { deps } = await makeApp();
    const service = createMediaService(deps);
    const overview = await service.getOverview();

    expect(overview.recentlyAdded.length).toBeGreaterThan(0);
    const item = overview.recentlyAdded[0];
    expect(item.addedLabel).toBeDefined();
    expect(item.addedLabel).toMatch(/Added/);
    expect(item.webUrl).toBeDefined();
  });

  it('resolves trailer by title using YouTube search fallback', async () => {
    const { deps } = await makeApp();
    const mockFetch: typeof fetch = async (input) => {
      const urlStr = String(input);
      if (urlStr.includes('youtube.com/results')) {
        return new Response('<html><script>var ytInitialData = {"videoId":"xyz123abc99"};</script></html>', {
          status: 200,
        });
      }
      return new Response('not found', { status: 404 });
    };

    const service = createMediaService(deps, mockFetch);
    const key = await service.getTrailer(undefined, 'movie', 'Inception', 2010);
    expect(key).toBe('xyz123abc99');
  });

  it('filters out items by genre and keywords configured in settings', async () => {
    const { deps } = await makeApp();
    const { saveSettings } = await import('../src/settings/store.js');
    saveSettings(deps.db, { discoverExcludedKeywords: 'horror, satanic' });

    const mockFetch: typeof fetch = async (input) => {
      const urlStr = String(input);
      if (urlStr.includes('/api/v1/discover/')) {
        return new Response(
          JSON.stringify({
            results: [
              { id: 101, title: 'Insidious', overview: 'A haunted family story.', genre_ids: [27] },
              { id: 102, title: 'Toy Story', overview: 'Toys that come to life.', genre_ids: [16, 35] },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 200 });
    };

    saveConnection(deps.db, deps.config.secretKey, 'seerr', { url: 'http://localhost:5055', apiKey: 'test' });
    const service = createMediaService(deps, mockFetch);
    const overview = await service.getOverview();

    expect(overview.trending.some((t) => t.title === 'Insidious')).toBe(false);
    expect(overview.trending.some((t) => t.title === 'Toy Story')).toBe(true);
  });

  it('deduplicates downloads: prefers Transmission over Radarr/Sonarr for same torrent', async () => {
    const { deps } = await makeApp();

    const mockFetch: typeof fetch = async (input, init) => {
      const urlStr = String(input);
      // Transmission RPC
      if (urlStr.includes('/transmission/rpc')) {
        return new Response(
          JSON.stringify({
            result: 'success',
            arguments: {
              torrents: [
                {
                  id: 42,
                  name: 'Dark.Matter.2024.S02E01.1080p.WEBRip.x264',
                  hashString: 'aabbccdd11223344',
                  status: 4,
                  percentDone: 0.75,
                  rateDownload: 15000000,
                  rateUpload: 500000,
                  eta: 120,
                  sizeWhenDone: 2147483648,
                },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      // Sonarr queue
      if (urlStr.includes('/api/v3/queue')) {
        return new Response(
          JSON.stringify({
            records: [
              {
                id: 101,
                title: 'Dark.Matter.2024.S02E01.1080p.WEBRip.x264',
                downloadId: 'AABBCCDD11223344',
                size: 2147483648,
                sizeleft: 536870912,
                timeleft: '00:02:00',
                status: 'Downloading',
                series: { title: 'Dark Matter' },
                episode: { seasonNumber: 2, episodeNumber: 1, title: 'Episode 1' },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    };

    saveConnection(deps.db, deps.config.secretKey, 'transmission', { url: 'http://localhost:9091' });
    saveConnection(deps.db, deps.config.secretKey, 'sonarr', { url: 'http://localhost:8989', apiKey: 'test' });

    const service = createMediaService(deps, mockFetch);
    const overview = await service.getOverview();

    // Should only have 1 download (Transmission), not 2!
    expect(overview.downloads.length).toBe(1);
    expect(overview.downloads[0].client).toBe('transmission');
    expect(overview.downloads[0].progress).toBe(75);
    expect(overview.downloads[0].title).toBe('Dark Matter • S02E01 "Episode 1"');
  });

  it('persists requested status across getOverview, search, and discoverSection', async () => {
    const { deps } = await makeApp();
    const service = createMediaService(deps);

    // Initial state: tmdbId 933260 in trending is not_requested
    const initialOverview = await service.getOverview();
    const item = initialOverview.trending.find((p) => p.tmdbId === 933260);
    expect(item?.status).toBe('not_requested');

    // Request it
    await service.requestSeerr(933260, 'movie');

    // Overview should now return requested
    const overview = await service.getOverview();
    const itemReq = overview.trending.find((p) => p.tmdbId === 933260);
    expect(itemReq?.status).toBe('requested');

    // Search should also report it as requested
    const searchRes = await service.search('sustancia');
    const searchMatch = searchRes.seerr.find((s) => s.tmdbId === 933260);
    if (searchMatch) {
      expect(searchMatch.status).toBe('requested');
    }

    // Discover section should also report it as requested
    const discoverSection = await service.getDiscoverSection('trending', 1);
    const discMatch = discoverSection.find((s) => s.tmdbId === 933260);
    if (discMatch) {
      expect(discMatch.status).toBe('requested');
    }

    // Now cancel request
    await service.cancelSeerrRequest(933260, 'movie');
    const overviewAfterCancel = await service.getOverview();
    const itemCancelled = overviewAfterCancel.trending.find((p) => p.tmdbId === 933260);
    expect(itemCancelled?.status).toBe('not_requested');
  });

  describe('toggleAllDownloads with configured services', () => {
    const rpc = (calls: Array<{ method: string; args: unknown }>, result = 'success'): typeof fetch => async (input, init) => {
      const urlStr = String(input);
      if (urlStr.includes('/transmission/rpc')) {
        const body = JSON.parse(String(init?.body));
        calls.push({ method: body.method, args: body.arguments });
        return new Response(JSON.stringify({ result, arguments: { torrents: [] } }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    };

    it('really pauses and resumes in Transmission', async () => {
      const { deps } = await makeApp();
      saveConnection(deps.db, deps.config.secretKey, 'transmission', { url: 'http://localhost:9091' });
      const calls: Array<{ method: string; args: unknown }> = [];
      const service = createMediaService(deps, rpc(calls));
      await service.toggleAllDownloads(true);
      await service.toggleAllDownloads(false);
      const orders = calls.filter((c) => c.method === 'torrent-stop' || c.method === 'torrent-start');
      expect(orders.map((c) => c.method)).toEqual(['torrent-stop', 'torrent-start']);
      expect(orders[0].args).toEqual({});
    });

    it('propagates the error if Transmission rejects the command', async () => {
      const { deps } = await makeApp();
      saveConnection(deps.db, deps.config.secretKey, 'transmission', { url: 'http://localhost:9091' });
      const service = createMediaService(deps, rpc([], 'error'));
      await expect(service.toggleAllDownloads(true)).rejects.toThrow(/Could not pause the downloads \(Transmission/);
    });

    it('propagates the error if Transmission does not respond', async () => {
      const { deps } = await makeApp();
      saveConnection(deps.db, deps.config.secretKey, 'transmission', { url: 'http://localhost:9091' });
      const down: typeof fetch = async (input) => {
        if (String(input).includes('/transmission/rpc')) throw new Error('ECONNREFUSED');
        return new Response('[]', { status: 200 });
      };
      const service = createMediaService(deps, down);
      await expect(service.toggleAllDownloads(false)).rejects.toThrow(/Could not resume the downloads \(Transmission: Transmission did not respond/);
    });
  });

  describe('Transmission live downloads', () => {
    it('normalizes /transmission/web/ URLs to /transmission/rpc and reports upload speed when seeding', async () => {
      const { deps } = await makeApp();
      const requestedUrls: string[] = [];
      const mockFetch: typeof fetch = async (input) => {
        const urlStr = String(input);
        requestedUrls.push(urlStr);
        if (urlStr === 'http://localhost:9091/transmission/rpc') {
          return new Response(
            JSON.stringify({
              result: 'success',
              arguments: {
                torrents: [
                  {
                    id: 1,
                    name: 'Ubuntu.24.04.iso',
                    hashString: 'aaa111',
                    status: 4,
                    percentDone: 0.42,
                    rateDownload: 12_500_000,
                    rateUpload: 100_000,
                    eta: 90,
                    sizeWhenDone: 4_000_000_000,
                  },
                  {
                    id: 2,
                    name: 'Debian.12.iso',
                    hashString: 'bbb222',
                    status: 6,
                    percentDone: 1,
                    rateDownload: 0,
                    rateUpload: 3_200_000,
                    eta: -1,
                    sizeWhenDone: 1_000_000_000,
                  },
                ],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response('Not Found', { status: 404 });
      };

      saveConnection(deps.db, deps.config.secretKey, 'transmission', { url: 'http://localhost:9091/transmission/web/' });
      const service = createMediaService(deps, mockFetch);
      const downloads = await service.getDownloads();

      expect(requestedUrls).toContain('http://localhost:9091/transmission/rpc');
      expect(downloads).toHaveLength(2);
      expect(downloads[0]).toMatchObject({
        id: 'transmission:1',
        status: 'downloading',
        progress: 42,
        speedBytesPerSec: 12_500_000,
      });
      expect(downloads[1]).toMatchObject({
        id: 'transmission:2',
        status: 'seeding',
        progress: 100,
        speedBytesPerSec: 3_200_000,
      });
    });

    it('trusts live Transmission status instead of stale local pause flags', async () => {
      const { deps } = await makeApp();
      let liveStatus = 0; // paused initially
      const mockFetch: typeof fetch = async (input) => {
        if (String(input).includes('/transmission/rpc')) {
          return new Response(
            JSON.stringify({
              result: 'success',
              arguments: {
                torrents: [
                  {
                    id: 7,
                    name: 'Live.Torrent',
                    hashString: 'ccc333',
                    status: liveStatus,
                    percentDone: 0.5,
                    rateDownload: liveStatus === 4 ? 8_000_000 : 0,
                    rateUpload: 0,
                    eta: 60,
                    sizeWhenDone: 1_000_000_000,
                  },
                ],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response('[]', { status: 200 });
      };

      saveConnection(deps.db, deps.config.secretKey, 'transmission', { url: 'http://localhost:9091' });
      const service = createMediaService(deps, mockFetch);
      await service.toggleAllDownloads(true);

      // Torrent is resumed directly in Transmission
      liveStatus = 4;
      const downloads = await service.getDownloads();
      expect(downloads[0].status).toBe('downloading');
      expect(downloads[0].speedBytesPerSec).toBe(8_000_000);
    });

    it('only pauses torrents on the affected mount when disk threshold triggers pause', async () => {
      const { deps } = await makeApp();
      const stopCalls: unknown[] = [];
      const mockFetch: typeof fetch = async (input, init) => {
        if (String(input).includes('/transmission/rpc')) {
          const body = JSON.parse(String(init?.body ?? '{}'));
          if (body.method === 'torrent-get') {
            return new Response(
              JSON.stringify({
                result: 'success',
                arguments: {
                  torrents: [
                    { id: 10, name: 'On8TB', downloadDir: '/mnt/8tb/movies', status: 4, percentDone: 0.5, rateDownload: 5_000_000 },
                    { id: 20, name: 'OnOtherDisk', downloadDir: '/mnt/downloads/series', status: 4, percentDone: 0.2, rateDownload: 9_000_000 },
                  ],
                },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          if (body.method === 'torrent-stop') {
            stopCalls.push(body.arguments);
            return new Response(JSON.stringify({ result: 'success' }), { status: 200 });
          }
        }
        return new Response('[]', { status: 200 });
      };

      saveConnection(deps.db, deps.config.secretKey, 'transmission', { url: 'http://localhost:9091' });
      const service = createMediaService(deps, mockFetch);

      // 8TB disk is full -> only torrent 10 (/mnt/8tb/movies) is paused, NOT torrent 20 (/mnt/downloads/series)
      await service.toggleAllDownloads(true, { mount: '/mnt/8tb', knownMounts: ['/', '/mnt/8tb', '/mnt/downloads'] });
      expect(stopCalls).toEqual([{ ids: [10] }]);

      // If another disk (/mnt/other) is full and no torrents download there -> no torrent-stop call at all
      stopCalls.length = 0;
      await service.toggleAllDownloads(true, { mount: '/mnt/other', knownMounts: ['/', '/mnt/8tb', '/mnt/downloads', '/mnt/other'] });
      expect(stopCalls).toEqual([]);
    });
  });
});
