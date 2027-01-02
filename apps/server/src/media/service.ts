import { and, eq } from 'drizzle-orm';
import type {
  CleanuparrNotice,
  DownloadItem,
  DownloadPriority,
  MediaItem,
  MediaOverviewResponse,
  MediaSearchResponse,
  SeerrDiscoverItem,
  SeerrRequestItem,
  ServiceId,
} from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { userMediaState } from '../db/schema.js';
import { getConnection } from '../connections/store.js';
import { getSettings } from '../settings/store.js';
import { detectServiceContainer } from '../server/docker/service-detector.js';
import type { IMediaService, MediaUserContext } from './types.js';
import { t } from '../i18n/index.js';
import { LANGUAGES } from '@vigiarr/shared';
import {
  createInitialMockCalendar,
  createInitialMockCleanuparr,
  createInitialMockDownloads,
  createInitialMockPopular,
  createInitialMockRecentlyAdded,
  createInitialMockTrending,
  createInitialMockUpcomingMovies,
  createInitialMockUpcomingSeries,
} from './mock-data.js';
import { Readable } from 'node:stream';
import {
  approveSeerrRequest,
  cleanUrl,
  declineSeerrRequest,
  deleteJellyfinItem,
  deleteQbittorrentTorrent,
  deleteRadarrMovie,
  deleteRadarrMovieByTmdb,
  deleteRadarrQueueItem,
  deleteSabnzbdItem,
  deleteSeerrRequest,
  deleteSeerrRequestById,
  deleteSonarrQueueItem,
  deleteSonarrSeries,
  deleteSonarrSeriesByTitleOrTmdb,
  deleteTransmissionTorrent,
  fetchCleanuparrNotice,
  fetchJellyfinItemMeta,
  fetchJellyfinRecentlyAdded,
  fetchPlexRecentlyAdded,
  fetchQbittorrentTorrents,
  fetchRadarrCalendar,
  fetchRadarrMovies,
  fetchRadarrQueue,
  fetchRadarrFailures,
  fetchSabnzbdQueue,
  fetchSeerrDiscover,
  fetchSeerrRequests,
  fetchSeerrSection,
  fetchSeerrTrailers,
  fetchSeerrTvDetails,
  fetchSonarrCalendar,
  fetchSonarrQueue,
  fetchSonarrFailures,
  fetchSonarrSeries,
  fetchSonarrSeriesSeasons,
  fetchTransmissionTorrents,
  monitorSonarrSeason,
  pauseQbittorrentTorrent,
  pauseSabnzbdItem,
  pauseTransmissionTorrent,
  setAllQbittorrentTorrents,
  setAllSabnzbdQueue,
  setAllTransmissionTorrents,
  setQbittorrentTorrentsForMount,
  setTransmissionPriority,
  setTransmissionTorrentsForMount,
  refreshJellyfinLibrary,
  requestSeerrMedia,
  resumeQbittorrentTorrent,
  resumeSabnzbdItem,
  resumeTransmissionTorrent,
  searchSeerr,
  type ConnectionConfig,
} from './adapters/index.js';

export function parseExcludedKeywords(input?: string | null): string[] {
  if (!input) return [];
  const rawList = input
    .toLowerCase()
    .split(/[,\n\r]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const result = new Set<string>();
  for (const item of rawList) {
    result.add(item);
    const words = item.split(/\s+/).map((w) => w.trim()).filter((w) => w.length >= 3);
    for (const w of words) {
      result.add(w);
    }
  }
  return Array.from(result);
}

export function safeNorm(s?: string): string {
  return (s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
}

export function isItemExcluded(
  item: { title?: string; overview?: string; genres?: string[] },
  keywords: string[],
): boolean {
  if (keywords.length === 0) return false;
  const genresStr = (item.genres || []).join(' ');
  const combined = `${item.title || ''} ${item.overview || ''} ${genresStr}`.toLowerCase();
  return keywords.some((kw) => combined.includes(kw));
}

export class MediaService implements IMediaService {
  // Fallback mock collections for demo/unconfigured instances
  private mockDownloads = createInitialMockDownloads();
  private mockCalendar = createInitialMockCalendar();
  private mockRecentlyAdded = createInitialMockRecentlyAdded();
  private mockTrending = createInitialMockTrending();
  private mockPopular = createInitialMockPopular();
  private mockUpcomingMovies = createInitialMockUpcomingMovies();
  private mockUpcomingSeries = createInitialMockUpcomingSeries();
  private mockCleanuparr = createInitialMockCleanuparr();

  // Local state overlays for live downloads and items
  private localPausedIds = new Set<string>();
  private localPriorities = new Map<string, DownloadPriority>();
  private cancelledIds = new Set<string>();
  private localWatchedIds = new Map<string, boolean>();
  private deletedLibraryIds = new Set<string>();
  private deletedTmdbIds = new Set<number>();
  private cancelledRequestTmdbIds = new Set<number>();
  private requestedTmdbIds = new Set<number>();
  private allPaused = false;

  private detectedContainerConns = new Map<ServiceId, ConnectionConfig>();
  private lastContainerScanAt = 0;
  private overviewCache: { key: string; at: number; data: MediaOverviewResponse } | null = null;
  private overviewInFlight: { key: string; promise: Promise<MediaOverviewResponse> } | null = null;

  private invalidateOverviewCache(): void {
    this.overviewCache = null;
  }

  private applyUserWatched(base: MediaOverviewResponse, userId?: number): MediaOverviewResponse {
    const userWatched = this.getUserWatchedMap(userId);
    if (userWatched.size === 0 && (userId != null || this.localWatchedIds.size === 0)) return base;
    return {
      ...base,
      recentlyAdded: base.recentlyAdded.map((item) => {
        if (userWatched.has(item.id)) return { ...item, isWatched: userWatched.get(item.id) };
        if (userId == null && this.localWatchedIds.has(item.id)) return { ...item, isWatched: this.localWatchedIds.get(item.id) };
        return item;
      }),
    };
  }

  constructor(
    private deps: AppDeps,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  private async syncContainerConns(): Promise<void> {
    if (!this.deps.docker) return;
    const now = Date.now();
    // Cache container resolution for up to 10 seconds to avoid unnecessary Docker calls
    if (now - this.lastContainerScanAt < 10000) return;
    try {
      const lanHost = getSettings(this.deps.db).serverLanHost || 'localhost';
      const rawContainers = await this.deps.docker.listContainers().catch(() => []);
      const services: ServiceId[] = [
        'radarr',
        'sonarr',
        'seerr',
        'jellyfin',
        'plex',
        'cleanuparr',
        'transmission',
        'qbittorrent',
        'sabnzbd',
        'prowlarr',
      ];
      for (const s of services) {
        const detected = detectServiceContainer(rawContainers, s, lanHost);
        if (detected?.url) {
          this.detectedContainerConns.set(s, { url: detected.url, apiKey: null });
        } else {
          this.detectedContainerConns.delete(s);
        }
      }
      this.lastContainerScanAt = now;
    } catch {
      // ignore
    }
  }

  private getConn(service: ServiceId): ConnectionConfig | undefined {
    try {
      const conn = getConnection(this.deps.db, this.deps.config.secretKey, service);
      if (conn && conn.url && conn.url.trim()) {
        return conn;
      }
      // If configured connection has apiKey but no url, or not configured at all, read from container:
      const fromContainer = this.detectedContainerConns.get(service);
      if (fromContainer) {
        return {
          url: fromContainer.url,
          apiKey: conn?.apiKey ?? null,
        };
      }
      return undefined;
    } catch {
      return this.detectedContainerConns.get(service);
    }
  }

  private hasConfiguredServices(): boolean {
    const services: ServiceId[] = [
      'radarr',
      'sonarr',
      'seerr',
      'jellyfin',
      'plex',
      'cleanuparr',
      'transmission',
      'qbittorrent',
      'sabnzbd',
      'prowlarr',
    ];
    return services.some((s) => Boolean(this.getConn(s)));
  }

  private getUserWatchedMap(userId?: number): Map<string, boolean> {
    const map = new Map<string, boolean>();
    if (userId == null || !this.deps.db) return map;
    try {
      const rows = this.deps.db
        .select()
        .from(userMediaState)
        .where(eq(userMediaState.userId, userId))
        .all();
      for (const r of rows) {
        map.set(r.mediaId, Boolean(r.watched));
      }
    } catch {
      /* ignore */
    }
    return map;
  }

  private mergeDownloads(
    rawRadarrDownloads: DownloadItem[],
    rawSonarrDownloads: DownloadItem[],
    rawTransmissionDownloads: DownloadItem[],
    rawQbittorrentDownloads: DownloadItem[] = [],
    rawSabnzbdDownloads: DownloadItem[] = [],
  ): DownloadItem[] {
    const norm = safeNorm;

    let filteredRadarrDownloads = rawRadarrDownloads;
    let filteredSonarrDownloads = rawSonarrDownloads;
    const directDownloads = [
      ...rawTransmissionDownloads.map((d) => ({ ...d })),
      ...rawQbittorrentDownloads.map((d) => ({ ...d })),
      ...rawSabnzbdDownloads.map((d) => ({ ...d })),
    ];

    if (directDownloads.length > 0) {
      const directHashes = new Set<string>();
      const directNormNames = new Set<string>();
      for (const tr of directDownloads) {
        if (tr.downloadId) directHashes.add(tr.downloadId.toLowerCase());
        if (tr.rawTitle) directNormNames.add(norm(tr.rawTitle));
        if (tr.title) directNormNames.add(norm(tr.title));
      }

      const matchesDirectClient = (arrItem: DownloadItem): boolean => {
        if (arrItem.downloadId && directHashes.has(arrItem.downloadId.toLowerCase())) {
          return true;
        }
        if (arrItem.rawTitle && directNormNames.has(norm(arrItem.rawTitle))) {
          return true;
        }
        const itemNorm = norm(arrItem.title);
        if (itemNorm && directNormNames.has(itemNorm)) {
          return true;
        }
        for (const tr of directDownloads) {
          const tNorm = norm(tr.rawTitle || tr.title);
          if (itemNorm.length > 5 && tNorm.includes(itemNorm)) return true;
          if (tNorm.length > 5 && itemNorm.includes(tNorm)) return true;
          const itemTokens = (arrItem.rawTitle || arrItem.title || '').toLowerCase().split(/[\s._-]+/).filter((w) => w.length > 2);
          const tTokens = (tr.rawTitle || tr.title || '').toLowerCase().split(/[\s._-]+/).filter((w) => w.length > 2);
          if (itemTokens.length >= 2 && tTokens.length >= 2) {
            const matchesCount = itemTokens.filter((tk) => tTokens.includes(tk)).length;
            if (matchesCount >= 2 && matchesCount >= itemTokens.length * 0.5) {
              return true;
            }
          }
        }
        return false;
      };

      // Enrich direct client download title with clean human-readable title from Radarr/Sonarr if matched
      for (const tr of directDownloads) {
        const tHash = tr.downloadId?.toLowerCase();
        const tNorm = norm(tr.rawTitle || tr.title);
        const isSame = (arrItem: DownloadItem) => {
          if (tHash && arrItem.downloadId?.toLowerCase() === tHash) return true;
          if (arrItem.rawTitle && norm(arrItem.rawTitle) === tNorm) return true;
          const aNorm = norm(arrItem.title);
          return (aNorm.length > 5 && tNorm.includes(aNorm)) || (tNorm.length > 5 && aNorm.includes(tNorm));
        };
        const arrItems = [...rawSonarrDownloads, ...rawRadarrDownloads];
        const matchArr = arrItems.find(isSame);
        const problemArr = arrItems.find((a) => a.problem && isSame(a));
        if (problemArr) tr.problem = problemArr.problem;
        if (
          matchArr &&
          matchArr.title &&
          !LANGUAGES.some((l) => matchArr.title.includes(t('media.unknown.movie', undefined, l)) || matchArr.title.includes(t('media.unknown.series', undefined, l)))
        ) {
          tr.title = matchArr.title;
        }
      }

      filteredRadarrDownloads = rawRadarrDownloads.filter((d) => !matchesDirectClient(d));
      filteredSonarrDownloads = rawSonarrDownloads.filter((d) => !matchesDirectClient(d));
    }

    return [...directDownloads, ...filteredRadarrDownloads, ...filteredSonarrDownloads]
      .filter((d) => !this.cancelledIds.has(d.id))
      .map((d) => {
        const priority = this.localPriorities.get(d.id) || d.priority;
        // Direct clients report live paused/downloading/seeding status; only apply local pause overlays to Arr items.
        if (d.client === 'transmission' || d.client === 'qbittorrent' || d.client === 'sabnzbd') {
          return { ...d, priority };
        }
        const isPaused = this.allPaused || this.localPausedIds.has(d.id);
        return {
          ...d,
          status: isPaused ? ('paused' as const) : d.status,
          speedBytesPerSec: isPaused ? 0 : d.speedBytesPerSec,
          priority,
        };
      });
  }

  async getDownloads(): Promise<DownloadItem[]> {
    await this.syncContainerConns();
    if (!this.hasConfiguredServices()) {
      return [...this.mockDownloads];
    }

    const radarrConn = this.getConn('radarr');
    const sonarrConn = this.getConn('sonarr');
    const transmissionConn = this.getConn('transmission');
    const qbittorrentConn = this.getConn('qbittorrent');
    const sabnzbdConn = this.getConn('sabnzbd');

    const [radarrQueueRes, sonarrQueueRes, transmissionRes, qbittorrentRes, sabnzbdRes] = await Promise.allSettled([
      radarrConn ? fetchRadarrQueue(radarrConn, this.fetchImpl) : Promise.resolve([]),
      sonarrConn ? fetchSonarrQueue(sonarrConn, this.fetchImpl) : Promise.resolve([]),
      transmissionConn ? fetchTransmissionTorrents(transmissionConn, this.fetchImpl) : Promise.resolve([]),
      qbittorrentConn ? fetchQbittorrentTorrents(qbittorrentConn, this.fetchImpl) : Promise.resolve([]),
      sabnzbdConn ? fetchSabnzbdQueue(sabnzbdConn, this.fetchImpl) : Promise.resolve([]),
    ]);

    const rawRadarrDownloads = radarrQueueRes.status === 'fulfilled' ? radarrQueueRes.value : [];
    const rawSonarrDownloads = sonarrQueueRes.status === 'fulfilled' ? sonarrQueueRes.value : [];
    const rawTransmissionDownloads = transmissionRes.status === 'fulfilled' ? transmissionRes.value : [];
    const rawQbittorrentDownloads = qbittorrentRes.status === 'fulfilled' ? qbittorrentRes.value : [];
    const rawSabnzbdDownloads = sabnzbdRes.status === 'fulfilled' ? sabnzbdRes.value : [];

    return this.mergeDownloads(
      rawRadarrDownloads,
      rawSonarrDownloads,
      rawTransmissionDownloads,
      rawQbittorrentDownloads,
      rawSabnzbdDownloads,
    );
  }

  async getOverview(user?: MediaUserContext | number): Promise<MediaOverviewResponse> {
    await this.syncContainerConns();
    const userId = typeof user === 'number' ? user : user?.userId;
    if (!this.hasConfiguredServices()) {
      const userWatched = this.getUserWatchedMap(userId);
      const allMock = this.mockRecentlyAdded.map((m) =>
        userWatched.has(m.id) ? { ...m, isWatched: userWatched.get(m.id) } : { ...m },
      );
      const norm = safeNorm;
      const libraryByNormTitle = new Map<string, MediaItem>();
      for (const m of allMock) {
        libraryByNormTitle.set(norm(m.title), m);
      }
      const correlate = (items: SeerrDiscoverItem[]) => items.map((i) => {
        const m = libraryByNormTitle.get(norm(i.title));
        return m ? { ...i, status: 'available' as const, libraryItemId: m.id } : i;
      });

      return {
        downloads: [...this.mockDownloads],
        calendar: [...this.mockCalendar],
        recentlyAdded: allMock,
        trending: correlate(this.mockTrending),
        popular: correlate(this.mockPopular),
        upcomingMovies: correlate(this.mockUpcomingMovies),
        upcomingSeries: correlate(this.mockUpcomingSeries),
        cleanuparr: { ...this.mockCleanuparr },
      };
    }

    const userSettings = getSettings(this.deps.db);
    const cacheKey = [
      this.getConn('radarr')?.url ?? '',
      this.getConn('sonarr')?.url ?? '',
      this.getConn('seerr')?.url ?? '',
      this.getConn('jellyfin')?.url ?? '',
      this.getConn('plex')?.url ?? '',
      this.getConn('cleanuparr')?.url ?? '',
      this.getConn('transmission')?.url ?? '',
      this.getConn('qbittorrent')?.url ?? '',
      this.getConn('sabnzbd')?.url ?? '',
      this.getConn('prowlarr')?.url ?? '',
      String(Boolean(userSettings.calendarShowPastDays)),
      String(userSettings.calendarPastDays ?? 7),
      String(userSettings.discoverExcludedKeywords ?? ''),
      String(this.deletedLibraryIds.size),
      String(this.requestedTmdbIds.size),
      String(this.cancelledRequestTmdbIds.size),
    ].join('|');

    const useCache = !process.env.VITEST;
    const nowMs = Date.now();
    const fetchFresh = (): Promise<MediaOverviewResponse> => {
      if (this.overviewInFlight && this.overviewInFlight.key === cacheKey) return this.overviewInFlight.promise;
      const promise = this.computeOverview(userSettings)
        .then((data) => {
          if (useCache) this.overviewCache = { key: cacheKey, at: Date.now(), data };
          return data;
        })
        .finally(() => {
          if (this.overviewInFlight?.promise === promise) this.overviewInFlight = null;
        });
      this.overviewInFlight = { key: cacheKey, promise };
      return promise;
    };

    if (useCache && this.overviewCache && this.overviewCache.key === cacheKey) {
      const age = nowMs - this.overviewCache.at;
      if (age < 20_000) return this.applyUserWatched(this.overviewCache.data, userId);
      if (age < 120_000) {
        void fetchFresh().catch(() => undefined);
        return this.applyUserWatched(this.overviewCache.data, userId);
      }
    }

    const base = await fetchFresh();
    return this.applyUserWatched(base, userId);
  }

  private async computeOverview(userSettings: ReturnType<typeof getSettings>): Promise<MediaOverviewResponse> {
    const radarrConn = this.getConn('radarr');
    const sonarrConn = this.getConn('sonarr');
    const seerrConn = this.getConn('seerr');
    const jellyfinConn = this.getConn('jellyfin');
    const plexConn = this.getConn('plex');
    const cleanuparrConn = this.getConn('cleanuparr');
    const transmissionConn = this.getConn('transmission');
    const qbittorrentConn = this.getConn('qbittorrent');
    const sabnzbdConn = this.getConn('sabnzbd');
    const prowlarrConn = this.getConn('prowlarr');

    // Calendar date window: from pastDaysCount to 35 days ahead
    const now = new Date();
    const showPastDays = Boolean(userSettings.calendarShowPastDays);
    const pastDaysCount = showPastDays
      ? (typeof userSettings.calendarPastDays === 'number' && userSettings.calendarPastDays > 0
          ? userSettings.calendarPastDays
          : 7)
      : 1;

    const startIso = new Date(now.getTime() - (pastDaysCount + 1) * 24 * 60 * 60 * 1000).toISOString();
    const endIso = new Date(now.getTime() + 35 * 24 * 60 * 60 * 1000).toISOString();

    const [
      radarrQueueRes,
      sonarrQueueRes,
      transmissionRes,
      qbittorrentRes,
      sabnzbdRes,
      radarrCalRes,
      sonarrCalRes,
      jellyfinRecentRes,
      plexRecentRes,
      radarrMoviesRes,
      sonarrSeriesRes,
      seerrDiscoverRes,
      cleanuparrNoticeRes,
      radarrFailRes,
      sonarrFailRes,
    ] = await Promise.allSettled([
      radarrConn ? fetchRadarrQueue(radarrConn, this.fetchImpl) : Promise.resolve([]),
      sonarrConn ? fetchSonarrQueue(sonarrConn, this.fetchImpl) : Promise.resolve([]),
      transmissionConn ? fetchTransmissionTorrents(transmissionConn, this.fetchImpl) : Promise.resolve([]),
      qbittorrentConn ? fetchQbittorrentTorrents(qbittorrentConn, this.fetchImpl) : Promise.resolve([]),
      sabnzbdConn ? fetchSabnzbdQueue(sabnzbdConn, this.fetchImpl) : Promise.resolve([]),
      radarrConn ? fetchRadarrCalendar(radarrConn, startIso, endIso, this.fetchImpl) : Promise.resolve([]),
      sonarrConn ? fetchSonarrCalendar(sonarrConn, startIso, endIso, this.fetchImpl) : Promise.resolve([]),
      jellyfinConn ? fetchJellyfinRecentlyAdded(jellyfinConn, this.fetchImpl) : Promise.resolve([]),
      plexConn ? fetchPlexRecentlyAdded(plexConn, this.fetchImpl) : Promise.resolve([]),
      radarrConn ? fetchRadarrMovies(radarrConn, this.fetchImpl) : Promise.resolve([]),
      sonarrConn ? fetchSonarrSeries(sonarrConn, this.fetchImpl) : Promise.resolve([]),
      seerrConn ? fetchSeerrDiscover(seerrConn, this.fetchImpl) : Promise.resolve(null),
      fetchCleanuparrNotice(cleanuparrConn, this.fetchImpl),
      radarrConn ? fetchRadarrFailures(radarrConn, this.fetchImpl) : Promise.resolve([]),
      sonarrConn ? fetchSonarrFailures(sonarrConn, this.fetchImpl) : Promise.resolve([]),
    ]);

    // 1. Process Downloads (prefer direct download clients when active as they provide real-time speed & status)
    const rawRadarrDownloads = radarrQueueRes.status === 'fulfilled' ? radarrQueueRes.value : [];
    const rawSonarrDownloads = sonarrQueueRes.status === 'fulfilled' ? sonarrQueueRes.value : [];
    const rawTransmissionDownloads = transmissionRes.status === 'fulfilled' ? transmissionRes.value : [];
    const rawQbittorrentDownloads = qbittorrentRes.status === 'fulfilled' ? qbittorrentRes.value : [];
    const rawSabnzbdDownloads = sabnzbdRes.status === 'fulfilled' ? sabnzbdRes.value : [];
    const norm = safeNorm;
    const combinedDownloads = this.mergeDownloads(
      rawRadarrDownloads,
      rawSonarrDownloads,
      rawTransmissionDownloads,
      rawQbittorrentDownloads,
      rawSabnzbdDownloads,
    );

    // 2. Process Calendar (releases from pastDaysCount up to 35 days)
    const rawRadarrCal = radarrCalRes.status === 'fulfilled' ? radarrCalRes.value : [];
    const rawSonarrCal = sonarrCalRes.status === 'fulfilled' ? sonarrCalRes.value : [];
    const startThreshold = new Date(now.getFullYear(), now.getMonth(), now.getDate() - pastDaysCount).getTime();
    const maxFuture = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 35).getTime();

    const filteredCalendar = [...rawRadarrCal, ...rawSonarrCal].filter((item) => {
      const time = new Date(item.airDate).getTime();
      return !isNaN(time) && time >= startThreshold && time <= maxFuture;
    });

    const combinedCalendar = filteredCalendar.sort((a, b) => {
      const timeA = new Date(a.airDate).getTime() || 0;
      const timeB = new Date(b.airDate).getTime() || 0;
      return timeA - timeB;
    });

    // 3. Process Recently Added & Library Correlation Index
    const radarrMovies = radarrMoviesRes.status === 'fulfilled' ? radarrMoviesRes.value : [];
    const sonarrSeries = sonarrSeriesRes.status === 'fulfilled' ? sonarrSeriesRes.value : [];
    const jellyfinRecent = jellyfinRecentRes.status === 'fulfilled' ? jellyfinRecentRes.value : [];
    const plexRecent = plexRecentRes.status === 'fulfilled' ? plexRecentRes.value : [];

    let recentlyAdded: MediaItem[] = [];
    if (jellyfinRecent.length > 0) {
      recentlyAdded = jellyfinRecent;
    } else if (plexRecent.length > 0) {
      recentlyAdded = plexRecent;
    } else {
      const activeMovies = radarrMovies.filter((m) => m.specs?.size && m.specs.size !== '0 B').slice(0, 16);
      const activeSeries = sonarrSeries.filter((s) => (s.episodesCount ?? 0) > 0).slice(0, 16);
      recentlyAdded = [...activeMovies, ...activeSeries].slice(0, 16);
      if (recentlyAdded.length === 0 && process.env.VIGIARR_FAKE_DOCKER) {
        recentlyAdded = [...this.mockRecentlyAdded];
      }
    }

    // Filter out deleted items and empty phantom shells (0 B / 0 files)
    recentlyAdded = recentlyAdded.filter(
      (item) =>
        !this.deletedLibraryIds.has(item.id) &&
        (!item.tmdbId || !this.deletedTmdbIds.has(item.tmdbId)) &&
        item.specs?.size !== '0 B',
    );

    // Enrich with direct external service URLs
    const enrichUrls = (item: MediaItem): MediaItem => {
      let radarrUrl = item.radarrUrl;
      let sonarrUrl = item.sonarrUrl;
      let jellyfinUrl = item.jellyfinUrl;
      let plexUrl = item.plexUrl;
      let seerrUrl = item.seerrUrl;

      if (radarrConn && item.type === 'movie' && !radarrUrl) {
        const radarrMatch = radarrMovies.find(
          (rm) => (item.tmdbId && rm.tmdbId === item.tmdbId) || (rm.title && safeNorm(rm.title) === safeNorm(item.title)),
        );
        if (radarrMatch?.radarrUrl) {
          radarrUrl = radarrMatch.radarrUrl;
        }
      }
      if (sonarrConn && item.type === 'tv' && !sonarrUrl) {
        const sonarrMatch = sonarrSeries.find(
          (sm) => (item.tmdbId && sm.tmdbId === item.tmdbId) || (sm.title && safeNorm(sm.title) === safeNorm(item.title)),
        );
        if (sonarrMatch?.sonarrUrl) {
          sonarrUrl = sonarrMatch.sonarrUrl;
        }
      }
      if (seerrConn && item.tmdbId && item.tmdbId > 0 && !seerrUrl) {
        seerrUrl = `${cleanUrl(seerrConn.url)}/${item.type === 'tv' ? 'tv' : 'movie'}/${item.tmdbId}`;
      }
      if (jellyfinConn && !jellyfinUrl) {
        const rawId = item.id.startsWith('jellyfin-') ? item.id.replace('jellyfin-', '') : null;
        jellyfinUrl = rawId
          ? `${cleanUrl(jellyfinConn.url)}/web/index.html#!/details?id=${rawId}`
          : `${cleanUrl(jellyfinConn.url)}/web/index.html`;
      }
      if (plexConn && !plexUrl) {
        plexUrl = `${cleanUrl(plexConn.url)}/web/index.html`;
      }
      return {
        ...item,
        radarrUrl,
        sonarrUrl,
        jellyfinUrl,
        plexUrl,
        seerrUrl,
      };
    };

    // Enrich URLs on the shared base overview (per-user watched overlay is applied in applyUserWatched)
    recentlyAdded = recentlyAdded.map((item) => enrichUrls(item));

    // Build library lookup index for discover correlation (only items actually downloaded with files on disk)
    const allKnownLibrary: MediaItem[] = [
      ...recentlyAdded,
      ...radarrMovies.filter(
        (m) =>
          Boolean(m.hasFile) &&
          !this.deletedLibraryIds.has(m.id) &&
          (!m.tmdbId || !this.deletedTmdbIds.has(m.tmdbId)),
      ),
      ...sonarrSeries.filter(
        (s) =>
          ((s.episodesCount ?? 0) > 0 || Boolean(s.hasFile)) &&
          !this.deletedLibraryIds.has(s.id) &&
          (!s.tmdbId || !this.deletedTmdbIds.has(s.tmdbId)),
      ),
    ];
    const libraryByTmdb = new Map<number, MediaItem>();
    const libraryByNormTitle = new Map<string, MediaItem>();

    for (const item of allKnownLibrary) {
      if (item.tmdbId && item.tmdbId > 0) libraryByTmdb.set(item.tmdbId, item);
      const cleanTitle = norm(item.title);
      if (cleanTitle) {
        libraryByNormTitle.set(cleanTitle, item);
        if (item.year) libraryByNormTitle.set(`${cleanTitle}-${item.year}`, item);
      }
    }

    const correlateDiscover = (items: SeerrDiscoverItem[] = []): SeerrDiscoverItem[] => {
      return items.map((item) => {
        let status = item.status;
        if (item.tmdbId && this.requestedTmdbIds.has(item.tmdbId)) {
          status = 'requested';
        }
        if (item.tmdbId && this.cancelledRequestTmdbIds.has(item.tmdbId)) {
          status = 'not_requested';
        }
        const seerrUrl = seerrConn && item.tmdbId ? `${cleanUrl(seerrConn.url)}/${item.type === 'tv' ? 'tv' : 'movie'}/${item.tmdbId}` : item.seerrUrl;

        // If the item is requested and not yet downloaded in library, KEEP it as requested!
        if (status === 'requested') {
          return {
            ...item,
            status: 'requested',
            seerrUrl,
          };
        }

        const match =
          (item.tmdbId > 0 ? libraryByTmdb.get(item.tmdbId) : undefined) ||
          libraryByNormTitle.get(`${norm(item.title)}-${item.year}`) ||
          libraryByNormTitle.get(norm(item.title));

        if (match) {
          return {
            ...item,
            status: 'available',
            libraryItemId: match.id,
            seerrUrl,
          };
        }
        return {
          ...item,
          status,
          seerrUrl,
        };
      });
    };

    // 4. Process Seerr Discover Sections with Excluded Keywords Filter
    const excludedKeywords = parseExcludedKeywords(userSettings.discoverExcludedKeywords);

    const applyKeywordFilter = (items: SeerrDiscoverItem[]): SeerrDiscoverItem[] => {
      if (excludedKeywords.length === 0) return items;
      return items.filter((item) => !isItemExcluded(item, excludedKeywords));
    };

    const seerrDiscover = seerrDiscoverRes.status === 'fulfilled' ? seerrDiscoverRes.value : null;
    const trending = correlateDiscover(applyKeywordFilter(seerrDiscover?.trending ?? []));
    const popular = correlateDiscover(applyKeywordFilter(seerrDiscover?.popular ?? []));
    const upcomingMovies = correlateDiscover(applyKeywordFilter(seerrDiscover?.upcomingMovies ?? []));
    const upcomingSeries = correlateDiscover(applyKeywordFilter(seerrDiscover?.upcomingSeries ?? []));

    // 5. Cleanuparr: real reading of /api/v2/stats (if not configured, a placeholder with no data)
    const cleanuparr: CleanuparrNotice =
      cleanuparrNoticeRes.status === 'fulfilled'
        ? cleanuparrNoticeRes.value
        : { orphanCount: 0, lastMessage: t('media.cleanuparr.readFailed'), live: false, error: t('media.cleanuparr.readFailed') };

    // Discarded downloads (Radarr and Sonarr history), most recent first.
    const failures = [...(radarrFailRes.status === 'fulfilled' ? radarrFailRes.value : []), ...(sonarrFailRes.status === 'fulfilled' ? sonarrFailRes.value : [])]
      .sort((a, b) => b.at - a.at)
      .slice(0, 50);

    return {
      downloads: combinedDownloads,
      calendar: combinedCalendar,
      recentlyAdded,
      trending,
      popular,
      upcomingMovies,
      upcomingSeries,
      cleanuparr,
      failures,
      seerrUrl: seerrConn ? cleanUrl(seerrConn.url) : undefined,
      jellyfinUrl: jellyfinConn ? cleanUrl(jellyfinConn.url) : undefined,
      plexUrl: plexConn ? cleanUrl(plexConn.url) : undefined,
      radarrUrl: radarrConn ? cleanUrl(radarrConn.url) : undefined,
      sonarrUrl: sonarrConn ? cleanUrl(sonarrConn.url) : undefined,
      transmissionUrl: transmissionConn ? cleanUrl(transmissionConn.url) : undefined,
      qbittorrentUrl: qbittorrentConn ? cleanUrl(qbittorrentConn.url) : undefined,
      sabnzbdUrl: sabnzbdConn ? cleanUrl(sabnzbdConn.url) : undefined,
      prowlarrUrl: prowlarrConn ? cleanUrl(prowlarrConn.url) : undefined,
    };
  }

  async search(query: string): Promise<MediaSearchResponse> {
    await this.syncContainerConns();
    const q = query.toLowerCase().trim();

    if (!this.hasConfiguredServices()) {
      if (!q) {
        return {
          library: [...this.mockRecentlyAdded],
          seerr: [...this.mockTrending, ...this.mockPopular],
        };
      }
      const library = this.mockRecentlyAdded.filter(
        (m) =>
          m.title.toLowerCase().includes(q) ||
          m.year.toString().includes(q) ||
          (m.specs?.resolution && m.specs.resolution.toLowerCase().includes(q)),
      );
      const seerrAll = [
        ...this.mockTrending,
        ...this.mockPopular,
        ...this.mockUpcomingMovies,
        ...this.mockUpcomingSeries,
      ];
      const seerr = seerrAll.filter(
        (s) => (s.title && s.title.toLowerCase().includes(q)) || (s.overview && s.overview.toLowerCase().includes(q)),
      );
      const uniqueSeerr = Array.from(new Map(seerr.map((item) => [item.id, item])).values());
      return { library, seerr: uniqueSeerr };
    }

    const seerrConn = this.getConn('seerr');
    const radarrConn = this.getConn('radarr');
    const sonarrConn = this.getConn('sonarr');
    const jellyfinConn = this.getConn('jellyfin');
    const plexConn = this.getConn('plex');

    const [seerrSearchRes, jellyfinRes, plexRes, radarrRes, sonarrRes] = await Promise.allSettled([
      seerrConn && q ? searchSeerr(seerrConn, q, this.fetchImpl) : Promise.resolve([]),
      jellyfinConn ? fetchJellyfinRecentlyAdded(jellyfinConn, this.fetchImpl) : Promise.resolve([]),
      plexConn ? fetchPlexRecentlyAdded(plexConn, this.fetchImpl) : Promise.resolve([]),
      radarrConn ? fetchRadarrMovies(radarrConn, this.fetchImpl) : Promise.resolve([]),
      sonarrConn ? fetchSonarrSeries(sonarrConn, this.fetchImpl) : Promise.resolve([]),
    ]);

    const allLib: MediaItem[] = [
      ...(jellyfinRes.status === 'fulfilled' ? jellyfinRes.value : []),
      ...(plexRes.status === 'fulfilled' ? plexRes.value : []),
      ...(radarrRes.status === 'fulfilled' ? radarrRes.value.filter((m) => Boolean(m.hasFile)) : []),
      ...(sonarrRes.status === 'fulfilled' ? sonarrRes.value.filter((s) => Boolean(s.hasFile) || (s.episodesCount ?? 0) > 0) : []),
    ];

    const seenIds = new Set<string>();
    const seenTmdb = new Set<number>();
    const libraryItems: MediaItem[] = [];
    for (const item of allLib) {
      if (seenIds.has(item.id)) continue;
      if (item.tmdbId && item.tmdbId > 0) {
        if (seenTmdb.has(item.tmdbId)) continue;
        seenTmdb.add(item.tmdbId);
      }
      seenIds.add(item.id);
      libraryItems.push(item);
    }

    const enrichUrls = (item: MediaItem): MediaItem => {
      let radarrUrl = item.radarrUrl;
      let sonarrUrl = item.sonarrUrl;
      let jellyfinUrl = item.jellyfinUrl;
      let plexUrl = item.plexUrl;
      let seerrUrl = item.seerrUrl;

      if (radarrConn && item.type === 'movie' && !radarrUrl) {
        const radarrMatch = libraryItems.find(
          (rm) => rm.type === 'movie' && ((item.tmdbId && rm.tmdbId === item.tmdbId) || (rm.title && safeNorm(rm.title) === safeNorm(item.title))),
        );
        if (radarrMatch?.radarrUrl) {
          radarrUrl = radarrMatch.radarrUrl;
        }
      }
      if (sonarrConn && item.type === 'tv' && !sonarrUrl) {
        const sonarrMatch = libraryItems.find(
          (sm) => sm.type === 'tv' && ((item.tmdbId && sm.tmdbId === item.tmdbId) || (sm.title && safeNorm(sm.title) === safeNorm(item.title))),
        );
        if (sonarrMatch?.sonarrUrl) {
          sonarrUrl = sonarrMatch.sonarrUrl;
        }
      }
      if (seerrConn && item.tmdbId && item.tmdbId > 0 && !seerrUrl) {
        seerrUrl = `${cleanUrl(seerrConn.url)}/${item.type === 'tv' ? 'tv' : 'movie'}/${item.tmdbId}`;
      }
      if (jellyfinConn && !jellyfinUrl) {
        const rawId = item.id.startsWith('jellyfin-') ? item.id.replace('jellyfin-', '') : null;
        jellyfinUrl = rawId
          ? `${cleanUrl(jellyfinConn.url)}/web/index.html#!/details?id=${rawId}`
          : `${cleanUrl(jellyfinConn.url)}/web/index.html`;
      }
      if (plexConn && !plexUrl) {
        plexUrl = `${cleanUrl(plexConn.url)}/web/index.html`;
      }
      return {
        ...item,
        radarrUrl,
        sonarrUrl,
        jellyfinUrl,
        plexUrl,
        seerrUrl,
      };
    };

    const library = q
      ? libraryItems
          .filter(
            (m) =>
              m.title.toLowerCase().includes(q) ||
              m.year.toString().includes(q) ||
              (m.specs?.resolution && m.specs.resolution.toLowerCase().includes(q)),
          )
          .map(enrichUrls)
      : libraryItems.map(enrichUrls);

    let seerrItems = seerrSearchRes.status === 'fulfilled' ? seerrSearchRes.value : [];

    const norm = safeNorm;
    const libraryByTmdb = new Map<number, MediaItem>();
    const libraryByNorm = new Map<string, MediaItem>();
    for (const item of libraryItems) {
      if (item.tmdbId && item.tmdbId > 0) libraryByTmdb.set(item.tmdbId, item);
      const clean = norm(item.title);
      if (clean) libraryByNorm.set(clean, item);
    }

    // Deduplicate seerr by id and correlate with library
    const uniqueSeerr = Array.from(new Map(seerrItems.map((item) => [item.id, item])).values()).map((s): SeerrDiscoverItem => {
      let status: 'available' | 'requested' | 'not_requested' = s.status;
      if (s.tmdbId && this.requestedTmdbIds.has(s.tmdbId)) {
        status = 'requested';
      }
      if (s.tmdbId && this.cancelledRequestTmdbIds.has(s.tmdbId)) {
        status = 'not_requested';
      }
      const seerrUrl = seerrConn && s.tmdbId ? `${cleanUrl(seerrConn.url)}/${s.type === 'tv' ? 'tv' : 'movie'}/${s.tmdbId}` : s.seerrUrl;
      if (status === 'requested') {
        return {
          ...s,
          status: 'requested',
          seerrUrl,
        };
      }
      const match = (s.tmdbId && libraryByTmdb.get(s.tmdbId)) || libraryByNorm.get(norm(s.title));
      if (match) {
        return {
          ...s,
          status: 'available',
          libraryItemId: match.id,
          seerrUrl,
        };
      }
      return {
        ...s,
        status,
        seerrUrl,
      };
    });

    const userSettings = getSettings(this.deps.db);
    const excludedKeywords = parseExcludedKeywords(userSettings.discoverExcludedKeywords);

    const filteredSeerr =
      excludedKeywords.length === 0
        ? uniqueSeerr
        : uniqueSeerr.filter((item) => !isItemExcluded(item, excludedKeywords));

    return {
      library: library.filter(
        (m) =>
          !this.deletedLibraryIds.has(m.id) &&
          (!m.tmdbId || !this.deletedTmdbIds.has(m.tmdbId)),
      ),
      seerr: filteredSeerr,
    };
  }

  async pauseDownload(id: string): Promise<DownloadItem> {
    this.invalidateOverviewCache();
    if (!this.hasConfiguredServices() || id.startsWith('dl-item-')) {
      const item = this.mockDownloads.find((d) => d.id === id);
      if (!item) throw new Error(`Download with id ${id} not found`);
      item.status = 'paused';
      item.speedBytesPerSec = 0;
      return { ...item };
    }

    if (id.startsWith('transmission:')) {
      const transmissionConn = this.getConn('transmission');
      const torrentId = parseInt(id.replace('transmission:', ''), 10);
      if (transmissionConn) await pauseTransmissionTorrent(transmissionConn, torrentId, this.fetchImpl);
    } else if (id.startsWith('qbittorrent:')) {
      const qbitConn = this.getConn('qbittorrent');
      const hash = id.slice('qbittorrent:'.length);
      if (qbitConn) await pauseQbittorrentTorrent(qbitConn, hash, this.fetchImpl);
    } else if (id.startsWith('sabnzbd:')) {
      const sabConn = this.getConn('sabnzbd');
      const nzoId = id.slice('sabnzbd:'.length);
      if (sabConn) await pauseSabnzbdItem(sabConn, nzoId, this.fetchImpl);
    }

    this.localPausedIds.add(id);
    const overview = await this.getOverview();
    const item = overview.downloads.find((d) => d.id === id);
    if (!item) throw new Error(`Download with id ${id} not found`);
    return { ...item, status: 'paused', speedBytesPerSec: 0 };
  }

  async resumeDownload(id: string): Promise<DownloadItem> {
    this.invalidateOverviewCache();
    if (!this.hasConfiguredServices() || id.startsWith('dl-item-')) {
      const item = this.mockDownloads.find((d) => d.id === id);
      if (!item) throw new Error(`Download with id ${id} not found`);
      item.status = 'downloading';
      item.speedBytesPerSec = item.client === 'radarr' ? 36175872 : 19084083;
      return { ...item };
    }

    if (id.startsWith('transmission:')) {
      const transmissionConn = this.getConn('transmission');
      const torrentId = parseInt(id.replace('transmission:', ''), 10);
      if (transmissionConn) await resumeTransmissionTorrent(transmissionConn, torrentId, this.fetchImpl);
    } else if (id.startsWith('qbittorrent:')) {
      const qbitConn = this.getConn('qbittorrent');
      const hash = id.slice('qbittorrent:'.length);
      if (qbitConn) await resumeQbittorrentTorrent(qbitConn, hash, this.fetchImpl);
    } else if (id.startsWith('sabnzbd:')) {
      const sabConn = this.getConn('sabnzbd');
      const nzoId = id.slice('sabnzbd:'.length);
      if (sabConn) await resumeSabnzbdItem(sabConn, nzoId, this.fetchImpl);
    }

    this.localPausedIds.delete(id);
    this.allPaused = false;
    const overview = await this.getOverview();
    const item = overview.downloads.find((d) => d.id === id);
    if (!item) throw new Error(`Download with id ${id} not found`);
    return item;
  }

  async setPriority(id: string, priority: DownloadPriority): Promise<DownloadItem> {
    this.invalidateOverviewCache();
    if (!this.hasConfiguredServices() || id.startsWith('dl-item-')) {
      const item = this.mockDownloads.find((d) => d.id === id);
      if (!item) throw new Error(`Download with id ${id} not found`);
      item.priority = priority;
      return { ...item };
    }

    if (id.startsWith('transmission:')) {
      const transmissionConn = this.getConn('transmission');
      const torrentId = parseInt(id.replace('transmission:', ''), 10);
      if (transmissionConn && Number.isFinite(torrentId)) {
        await setTransmissionPriority(transmissionConn, torrentId, priority, this.fetchImpl);
      }
    }

    this.localPriorities.set(id, priority);
    const overview = await this.getOverview();
    const item = overview.downloads.find((d) => d.id === id);
    if (!item) throw new Error(`Download with id ${id} not found`);
    return { ...item, priority };
  }

  async cancelDownload(id: string): Promise<boolean> {
    this.invalidateOverviewCache();
    if (!this.hasConfiguredServices() || id.startsWith('dl-item-')) {
      const idx = this.mockDownloads.findIndex((d) => d.id === id);
      if (idx === -1) return false;
      this.mockDownloads.splice(idx, 1);
      return true;
    }

    if (id.startsWith('transmission:')) {
      const transmissionConn = this.getConn('transmission');
      const torrentId = parseInt(id.replace('transmission:', ''), 10);
      if (transmissionConn) {
        await deleteTransmissionTorrent(transmissionConn, torrentId, false, this.fetchImpl);
      } else {
        this.cancelledIds.add(id);
      }
    } else if (id.startsWith('qbittorrent:')) {
      const qbitConn = this.getConn('qbittorrent');
      const hash = id.slice('qbittorrent:'.length);
      if (qbitConn) {
        await deleteQbittorrentTorrent(qbitConn, hash, false, this.fetchImpl);
      } else {
        this.cancelledIds.add(id);
      }
    } else if (id.startsWith('sabnzbd:')) {
      const sabConn = this.getConn('sabnzbd');
      const nzoId = id.slice('sabnzbd:'.length);
      if (sabConn) {
        await deleteSabnzbdItem(sabConn, nzoId, this.fetchImpl);
      } else {
        this.cancelledIds.add(id);
      }
    } else if (id.startsWith('radarr:')) {
      this.cancelledIds.add(id);
      const radarrConn = this.getConn('radarr');
      if (radarrConn) {
        await deleteRadarrQueueItem(radarrConn, id, this.fetchImpl);
      }
    } else if (id.startsWith('sonarr:')) {
      this.cancelledIds.add(id);
      const sonarrConn = this.getConn('sonarr');
      if (sonarrConn) {
        await deleteSonarrQueueItem(sonarrConn, id, this.fetchImpl);
      }
    } else {
      this.cancelledIds.add(id);
    }

    return true;
  }

  async toggleAllDownloads(pause: boolean, opts?: { mount?: string; knownMounts?: string[] }): Promise<DownloadItem[]> {
    this.invalidateOverviewCache();
    const prevPaused = this.allPaused;
    if (!opts?.mount) this.allPaused = pause;
    if (!this.hasConfiguredServices()) {
      for (const item of this.mockDownloads) {
        if (pause) {
          item.status = 'paused';
          item.speedBytesPerSec = 0;
        } else {
          item.status = 'downloading';
          item.speedBytesPerSec = item.client === 'radarr' ? 36175872 : 19084083;
        }
      }
      return [...this.mockDownloads];
    }

    // Real download clients (Transmission, qBittorrent, SABnzbd): if one fails, the error arrives with its name.
    const fallos: string[] = [];
    const transmissionConn = this.getConn('transmission');
    if (transmissionConn) {
      try {
        if (opts?.mount) {
          await setTransmissionTorrentsForMount(transmissionConn, pause, opts.mount, opts.knownMounts, this.fetchImpl);
        } else {
          await setAllTransmissionTorrents(transmissionConn, pause, this.fetchImpl);
        }
      } catch (e) {
        fallos.push(`Transmission: ${(e as Error).message}`);
      }
    }
    const qbittorrentConn = this.getConn('qbittorrent');
    if (qbittorrentConn) {
      try {
        if (opts?.mount) {
          await setQbittorrentTorrentsForMount(qbittorrentConn, opts.mount, pause, opts.knownMounts, this.fetchImpl);
        } else {
          await setAllQbittorrentTorrents(qbittorrentConn, pause, this.fetchImpl);
        }
      } catch (e) {
        fallos.push(`qBittorrent: ${(e as Error).message}`);
      }
    }
    const sabnzbdConn = this.getConn('sabnzbd');
    if (sabnzbdConn && !opts?.mount) {
      try {
        await setAllSabnzbdQueue(sabnzbdConn, pause, this.fetchImpl);
      } catch (e) {
        fallos.push(`SABnzbd: ${(e as Error).message}`);
      }
    }
    if (fallos.length > 0) {
      this.allPaused = prevPaused;
      throw new Error(t(pause ? 'media.downloads.pauseAllFailed' : 'media.downloads.resumeAllFailed', { failures: fallos.join('; ') }));
    }

    return this.getDownloads();
  }

  async requestSeerr(
    tmdbId: number,
    mediaType: 'movie' | 'tv',
    seasons?: number[] | 'all',
    user?: MediaUserContext,
  ): Promise<{ success: boolean }> {
    await this.syncContainerConns();
    this.invalidateOverviewCache();
    this.cancelledRequestTmdbIds.delete(tmdbId);
    this.requestedTmdbIds.add(tmdbId);
    let ok = false;
    const seerrConn = this.getConn('seerr');
    if (seerrConn) {
      ok = await requestSeerrMedia(
        seerrConn,
        tmdbId,
        mediaType,
        seasons,
        this.fetchImpl,
        user?.seerrUserId,
      );
    }

    if (mediaType === 'tv' && (!user || user.role === 'admin') && (!seerrConn || ok)) {
      const sonarrConn = this.getConn('sonarr');
      if (sonarrConn) {
        if (Array.isArray(seasons)) {
          for (const s of seasons) {
            await monitorSonarrSeason(sonarrConn, tmdbId, undefined, s, this.fetchImpl).catch(() => null);
          }
        }
      }
    }

    if (seerrConn) {
      return { success: ok };
    }

    // Fallback: update mock items if matching tmdbId
    const all = [
      ...this.mockTrending,
      ...this.mockPopular,
      ...this.mockUpcomingMovies,
      ...this.mockUpcomingSeries,
    ];
    const match = all.find((item) => item.tmdbId === tmdbId && item.type === mediaType);
    if (match) {
      match.status = 'requested';
    }
    return { success: true };
  }

  async listRequests(user?: MediaUserContext): Promise<{ connected: boolean; requests: SeerrRequestItem[] }> {
    await this.syncContainerConns();
    const seerrConn = this.getConn('seerr');
    if (!seerrConn) return { connected: false, requests: [] };
    const raw = await fetchSeerrRequests(seerrConn, this.fetchImpl);
    const isAdmin = user?.role === 'admin';
    const requests: SeerrRequestItem[] = raw.map((r) => ({
      ...r,
      canModerate: isAdmin,
      canCancel:
        isAdmin ||
        (r.status === 1 &&
          typeof user?.seerrUserId === 'number' &&
          user.seerrUserId > 0 &&
          r.requestedBy.id === user.seerrUserId),
    }));
    return { connected: true, requests };
  }

  async approveRequest(requestId: number): Promise<{ success: boolean }> {
    await this.syncContainerConns();
    this.invalidateOverviewCache();
    const seerrConn = this.getConn('seerr');
    if (!seerrConn) return { success: false };
    const ok = await approveSeerrRequest(seerrConn, requestId, this.fetchImpl);
    return { success: ok };
  }

  async declineRequest(requestId: number): Promise<{ success: boolean }> {
    await this.syncContainerConns();
    this.invalidateOverviewCache();
    const seerrConn = this.getConn('seerr');
    if (!seerrConn) return { success: false };
    const ok = await declineSeerrRequest(seerrConn, requestId, this.fetchImpl);
    return { success: ok };
  }

  async cancelSeerrRequestById(
    requestId: number,
    user?: MediaUserContext,
  ): Promise<{ success: boolean; forbidden?: boolean }> {
    await this.syncContainerConns();
    this.invalidateOverviewCache();
    const seerrConn = this.getConn('seerr');
    if (!seerrConn) return { success: false };
    if (user && user.role !== 'admin') {
      const list = await fetchSeerrRequests(seerrConn, this.fetchImpl);
      const target = list.find((r) => r.id === requestId);
      const isOwnerPending =
        target &&
        target.status === 1 &&
        typeof user.seerrUserId === 'number' &&
        user.seerrUserId > 0 &&
        target.requestedBy.id === user.seerrUserId;
      if (!isOwnerPending) return { success: false, forbidden: true };
    }
    const ok = await deleteSeerrRequestById(seerrConn, requestId, this.fetchImpl);
    return { success: ok };
  }

  async toggleWatched(id: string, userId?: number): Promise<{ isWatched: boolean }> {
    const isMockMode = !this.hasConfiguredServices() || id.startsWith('rec-');
    if (userId != null && this.deps.db) {
      let mockItem: MediaItem | undefined;
      if (isMockMode) {
        mockItem = this.mockRecentlyAdded.find((m) => m.id === id);
        if (!mockItem) throw new Error(`Media item with id ${id} not found`);
      }
      const existing = this.deps.db
        .select()
        .from(userMediaState)
        .where(and(eq(userMediaState.userId, userId), eq(userMediaState.mediaId, id)))
        .get();
      const currentWatched = existing ? Boolean(existing.watched) : Boolean(mockItem?.isWatched ?? false);
      const nextWatched = !currentWatched;
      const now = (this.deps.clock ?? Date.now)();
      this.deps.db
        .insert(userMediaState)
        .values({ userId, mediaId: id, watched: nextWatched, updatedAt: now })
        .onConflictDoUpdate({
          target: [userMediaState.userId, userMediaState.mediaId],
          set: { watched: nextWatched, updatedAt: now },
        })
        .run();
      return { isWatched: nextWatched };
    }

    if (isMockMode) {
      const item = this.mockRecentlyAdded.find((m) => m.id === id);
      if (!item) throw new Error(`Media item with id ${id} not found`);
      item.isWatched = !item.isWatched;
      return { isWatched: !!item.isWatched };
    }

    const currentWatched = this.localWatchedIds.get(id) ?? false;
    const nextWatched = !currentWatched;
    this.localWatchedIds.set(id, nextWatched);
    return { isWatched: nextWatched };
  }

  async deleteLibraryItem(
    id: string,
    options?: { deleteFiles?: boolean; deleteSeries?: boolean; title?: string },
  ): Promise<boolean> {
    await this.syncContainerConns();
    this.invalidateOverviewCache();
    const deleteFiles = options?.deleteFiles !== false;
    const deleteSeries = options?.deleteSeries !== false;

    // Track locally so it is filtered out immediately
    this.deletedLibraryIds.add(id);

    // Remove from mock data if present
    const mockIdx = this.mockRecentlyAdded.findIndex((m) => m.id === id);
    if (mockIdx !== -1) {
      const removed = this.mockRecentlyAdded.splice(mockIdx, 1)[0];
      if (removed?.tmdbId) this.deletedTmdbIds.add(removed.tmdbId);
    }

    if (id.startsWith('jellyfin-')) {
      const jellyfinConn = this.getConn('jellyfin');
      const radarrConn = this.getConn('radarr');
      const sonarrConn = this.getConn('sonarr');
      const seerrConn = this.getConn('seerr');

      // 1. Fetch Jellyfin metadata BEFORE deleting so we can remove from Radarr/Sonarr/Seerr
      //    (otherwise Radarr/Sonarr sees the file disappeared and re-downloads it automatically!).
      const meta = jellyfinConn
        ? await fetchJellyfinItemMeta(jellyfinConn, id, this.fetchImpl).catch(() => null)
        : null;
      const title = meta?.title ?? options?.title;
      const tmdbId = meta?.tmdbId;
      if (tmdbId) this.deletedTmdbIds.add(tmdbId);

      // 2. Remove from Radarr / Sonarr first so it stops monitoring and won't re-download
      if (meta?.type === 'tv') {
        if (sonarrConn && deleteSeries) {
          await deleteSonarrSeriesByTitleOrTmdb(sonarrConn, tmdbId, title, deleteFiles, this.fetchImpl).catch(() => false);
        }
      } else if (meta?.type === 'movie') {
        if (radarrConn) {
          await deleteRadarrMovieByTmdb(radarrConn, tmdbId, deleteFiles, this.fetchImpl, title).catch(() => false);
        }
      } else if (title || tmdbId) {
        // Fallback when Jellyfin meta couldn't be read: try both Radarr and Sonarr by title/tmdbId
        if (radarrConn) {
          await deleteRadarrMovieByTmdb(radarrConn, tmdbId, deleteFiles, this.fetchImpl, title).catch(() => false);
        }
        if (sonarrConn && deleteSeries) {
          await deleteSonarrSeriesByTitleOrTmdb(sonarrConn, tmdbId, title, deleteFiles, this.fetchImpl).catch(() => false);
        }
      }

      // 3. Remove any matching Seerr request so Seerr doesn't re-request or show it as available
      if (seerrConn && tmdbId) {
        await deleteSeerrRequest(seerrConn, tmdbId, meta?.type ?? 'movie', this.fetchImpl).catch(() => false);
      }

      // 4. Delete from Jellyfin and trigger library refresh
      if (jellyfinConn) {
        await deleteJellyfinItem(jellyfinConn, id, this.fetchImpl);
        await refreshJellyfinLibrary(jellyfinConn, this.fetchImpl);
      }
    } else if (id.startsWith('radarr-movie-') || id.startsWith('radarr:')) {
      const radarrConn = this.getConn('radarr');
      if (radarrConn) {
        await deleteRadarrMovie(radarrConn, id, deleteFiles, this.fetchImpl);
      }
      const jellyfinConn = this.getConn('jellyfin');
      if (jellyfinConn) {
        await refreshJellyfinLibrary(jellyfinConn, this.fetchImpl);
      }
    } else if (id.startsWith('sonarr-series-') || id.startsWith('sonarr:')) {
      const sonarrConn = this.getConn('sonarr');
      if (sonarrConn) {
        await deleteSonarrSeries(sonarrConn, id, deleteFiles, this.fetchImpl);
      }
      const jellyfinConn = this.getConn('jellyfin');
      if (jellyfinConn) {
        await refreshJellyfinLibrary(jellyfinConn, this.fetchImpl);
      }
    }

    return true;
  }

  async getTrailer(
    tmdbId?: number,
    type: 'movie' | 'tv' = 'movie',
    title?: string,
    year?: number,
    altIndex = 0,
  ): Promise<string | null> {
    await this.syncContainerConns();
    const seerrConn = this.getConn('seerr');
    const userSettings = getSettings(this.deps.db);
    const lang = userSettings.trailerLanguage ?? 'es';
    const provider = userSettings.trailerProvider ?? 'auto';

    // 1. If provider is auto or seerr, query Seerr videos first
    if (provider !== 'youtube') {
      if (seerrConn && tmdbId && tmdbId > 0) {
        const trailers = await fetchSeerrTrailers(seerrConn, tmdbId, type, lang, this.fetchImpl);
        if (trailers.length > 0) {
          const selected = trailers[altIndex % trailers.length];
          if (selected) return selected;
        }
      }

      // If title provided and Seerr available, search Seerr to find tmdbId
      if (seerrConn && title) {
        try {
          const results = await searchSeerr(seerrConn, title, this.fetchImpl);
          const match =
            results.find(
              (r) =>
                r.type === type &&
                (year ? Math.abs((r.year || 0) - year) <= 1 : true),
            ) || results[0];
          if (match?.tmdbId) {
            const trailers = await fetchSeerrTrailers(seerrConn, match.tmdbId, match.type, lang, this.fetchImpl);
            if (trailers.length > 0) {
              const selected = trailers[altIndex % trailers.length];
              if (selected) return selected;
            }
          }
        } catch {
          // continue to next fallback
        }
      }
    }

    // 2. Fallback: check mock collections for match by tmdbId or title
    const all = [
      ...this.mockRecentlyAdded,
      ...this.mockTrending,
      ...this.mockPopular,
      ...this.mockUpcomingMovies,
      ...this.mockUpcomingSeries,
    ];
    if (tmdbId && tmdbId > 0) {
      const match = all.find((item) => ('tmdbId' in item ? item.tmdbId === tmdbId : false));
      if (match?.trailerKey) return match.trailerKey;
    }
    if (title) {
      const q = title.toLowerCase().trim();
      const match = all.find((item) => item.title.toLowerCase().includes(q) || q.includes(item.title.toLowerCase()));
      if (match?.trailerKey) return match.trailerKey;
    }

    // 3. Fallback: YouTube search scraper with language & alternative offset
    if (title && provider !== 'seerr') {
      try {
        let query = `${title} official trailer ${year || ''}`.trim();
        if (lang === 'es') {
          query = altIndex > 0 ? `${title} trailer castellano español` : `${title} trailer español ${year || ''}`.trim();
        } else if (altIndex > 0) {
          query = `${title} trailer 2 ${year || ''}`.trim();
        }
        const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
        const res = await this.fetchImpl(url, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Accept-Language': lang === 'es' ? 'es-ES,es;q=0.9,en;q=0.8' : 'en-US,en;q=0.9',
          },
        });
        if (res.ok) {
          const html = await res.text();
          const matches = [...html.matchAll(/"videoId":"([a-zA-Z0-9_-]{11})"/g)].map((m) => m[1]);
          const unique = Array.from(new Set(matches));
          if (unique.length > 0) {
            return unique[altIndex % unique.length] ?? unique[0];
          }
        }
      } catch {
        // continue
      }
    }

    return null;
  }

  async streamMedia(id: string, req: any, reply: any): Promise<any> {
    if (id.startsWith('jellyfin-')) {
      const jellyfinConn = this.getConn('jellyfin');
      if (jellyfinConn) {
        const rawId = id.slice('jellyfin-'.length);
        if (!/^[a-zA-Z0-9_-]{1,128}$/.test(rawId)) {
          return reply.status(400).send({ error: 'invalid_media_id' });
        }
        const base = cleanUrl(jellyfinConn.url);
        const token = jellyfinConn.apiKey ?? '';
        const encId = encodeURIComponent(rawId);
        const targetUrl = `${base}/Videos/${encId}/stream.mp4?static=false&mediaSourceId=${encId}&videoCodec=h264,hevc,vp9,copy&audioCodec=aac&audioChannels=2`;

        const reqHeaders: Record<string, string> = {
          Authorization: `MediaBrowser Token="${token}"`,
        };
        if (req.headers && req.headers.range) {
          reqHeaders['Range'] = req.headers.range;
        }

        const ac = new AbortController();
        const connectTimer = setTimeout(() => ac.abort(), 15_000);
        const onClose = () => ac.abort();
        req.raw?.once?.('close', onClose);
        reply.raw?.once?.('close', onClose);

        try {
          const upstream = await this.fetchImpl(targetUrl, {
            method: 'GET',
            headers: reqHeaders,
            signal: ac.signal,
          });
          clearTimeout(connectTimer);

          reply.status(upstream.status);
          for (const [key, value] of upstream.headers.entries()) {
            const lower = key.toLowerCase();
            if (
              ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control'].includes(lower)
            ) {
              reply.header(key, value);
            }
          }

          if (upstream.body) {
            const bodyAny = upstream.body as any;
            const nodeStream = typeof bodyAny.pipe === 'function' ? bodyAny : Readable.fromWeb(bodyAny);
            return reply.send(nodeStream);
          }
          return reply.send();
        } catch {
          clearTimeout(connectTimer);
          if (!reply.sent) {
            reply.status(502).send({ error: 'Failed to stream from Jellyfin' });
          }
          return;
        }
      }
    }

    return reply.redirect('https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4');
  }

  async getDiscoverSection(section: string, page = 1): Promise<SeerrDiscoverItem[]> {
    await this.syncContainerConns();
    const seerrConn = this.getConn('seerr');
    let items: SeerrDiscoverItem[] = [];

    if (seerrConn) {
      try {
        items = await fetchSeerrSection(
          seerrConn,
          section as 'trending' | 'popular' | 'upcoming-movies' | 'upcoming-series',
          page,
          this.fetchImpl,
        );
      } catch {
        items = [];
      }
    }

    if (items.length === 0 && page === 1) {
      if (section === 'trending') items = [...this.mockTrending];
      else if (section === 'popular') items = [...this.mockPopular];
      else if (section === 'upcoming-movies') items = [...this.mockUpcomingMovies];
      else if (section === 'upcoming-series') items = [...this.mockUpcomingSeries];
    }

    let libraryItems: MediaItem[] = [];
    try {
      const jellyfinConn = this.getConn('jellyfin');
      const plexConn = this.getConn('plex');
      const radarrConn = this.getConn('radarr');
      const sonarrConn = this.getConn('sonarr');
      const [jellyfin, plex, radarr, sonarr] = await Promise.all([
        jellyfinConn ? fetchJellyfinRecentlyAdded(jellyfinConn, this.fetchImpl).catch(() => []) : [],
        plexConn ? fetchPlexRecentlyAdded(plexConn, this.fetchImpl).catch(() => []) : [],
        radarrConn ? fetchRadarrMovies(radarrConn, this.fetchImpl).catch(() => []) : [],
        sonarrConn ? fetchSonarrSeries(sonarrConn, this.fetchImpl).catch(() => []) : [],
      ]);
      libraryItems = [
        ...jellyfin,
        ...plex,
        ...radarr.filter((m) => Boolean(m.hasFile)),
        ...sonarr.filter((s) => Boolean(s.hasFile) || (s.episodesCount ?? 0) > 0),
      ];
    } catch {
      // ignore
    }

    const norm = safeNorm;
    const libraryByTmdb = new Map<number, MediaItem>();
    const libraryByNorm = new Map<string, MediaItem>();
    for (const item of libraryItems) {
      if (item.tmdbId && item.tmdbId > 0) libraryByTmdb.set(item.tmdbId, item);
      const clean = norm(item.title);
      if (clean) libraryByNorm.set(clean, item);
    }

    const userSettings = getSettings(this.deps.db);
    const excludedKeywords = parseExcludedKeywords(userSettings.discoverExcludedKeywords);

    const mapped = items.map((s): SeerrDiscoverItem => {
      let status: 'available' | 'requested' | 'not_requested' = s.status;
      if (s.tmdbId && this.requestedTmdbIds.has(s.tmdbId)) {
        status = 'requested';
      }
      if (s.tmdbId && this.cancelledRequestTmdbIds.has(s.tmdbId)) {
        status = 'not_requested';
      }
      const seerrUrl = seerrConn && s.tmdbId ? `${cleanUrl(seerrConn.url)}/${s.type === 'tv' ? 'tv' : 'movie'}/${s.tmdbId}` : s.seerrUrl;
      if (status === 'requested') {
        return { ...s, status: 'requested', seerrUrl };
      }
      const match = (s.tmdbId && libraryByTmdb.get(s.tmdbId)) || libraryByNorm.get(norm(s.title));
      if (match) {
        return {
          ...s,
          status: 'available',
          libraryItemId: match.id,
          seerrUrl,
        };
      }
      return { ...s, status, seerrUrl };
    });

    if (excludedKeywords.length === 0) return mapped;
    return mapped.filter((item) => !isItemExcluded(item, excludedKeywords));
  }

  async getTvSeasons(
    tmdbId: number,
    title?: string,
  ): Promise<Array<{ seasonNumber: number; name: string; episodeCount?: number }>> {
    await this.syncContainerConns();
    const seasonMap = new Map<number, { seasonNumber: number; name: string; episodeCount?: number }>();

    // 1. Fetch from Seerr if configured and tmdbId > 0
    const seerrConn = this.getConn('seerr');
    if (seerrConn && tmdbId > 0) {
      try {
        const details = await fetchSeerrTvDetails(seerrConn, tmdbId, this.fetchImpl);
        for (const s of details.seasons || []) {
          seasonMap.set(s.seasonNumber, s);
        }
      } catch {
        // fallback
      }
    }

    // 2. Fetch from Sonarr if configured (Sonarr knows about TheTVDB series and season 2 even if Seerr has not refreshed)
    const sonarrConn = this.getConn('sonarr');
    if (sonarrConn) {
      try {
        const sonarrSeasons = await fetchSonarrSeriesSeasons(sonarrConn, tmdbId, title, this.fetchImpl);
        for (const s of sonarrSeasons) {
          if (!seasonMap.has(s.seasonNumber)) {
            seasonMap.set(s.seasonNumber, s);
          }
        }
      } catch {
        // ignore
      }
    }

    // 3. If seasons found, ensure all seasons from 1 to max(seasonNumber) are present
    if (seasonMap.size > 0) {
      const maxSeason = Math.max(...Array.from(seasonMap.keys()));
      for (let s = 1; s <= maxSeason; s++) {
        if (!seasonMap.has(s)) {
          seasonMap.set(s, { seasonNumber: s, name: t('media.season.name', { n: s }) });
        }
      }
      return Array.from(seasonMap.values()).sort((a, b) => a.seasonNumber - b.seasonNumber);
    }

    // Fallback if no services configured or no seasons found
    return [
      { seasonNumber: 1, name: t('media.season.name', { n: 1 }) },
    ];
  }

  async fetchPoster(
    source: 'jellyfin' | 'plex' | 'radarr' | 'sonarr',
    idOrPath: string,
  ): Promise<{ bytes: Buffer; contentType: string } | null> {
    await this.syncContainerConns();
    const conn = this.getConn(source);
    if (!conn?.url) return null;
    const base = conn.url.replace(/\/+$/, '');
    const token = conn.apiKey ?? '';
    let url = '';
    const headers: Record<string, string> = {};

    if (source === 'jellyfin') {
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(idOrPath)) return null;
      url = `${base}/Items/${encodeURIComponent(idOrPath)}/Images/Primary?fillWidth=400&quality=90`;
      if (token) headers.Authorization = `MediaBrowser Token="${token}"`;
    } else if (source === 'plex') {
      let decoded = idOrPath;
      try { decoded = decodeURIComponent(idOrPath); } catch { return null; }
      if (!/^\/library\/metadata\/[a-zA-Z0-9/_.-]{1,240}$/.test(decoded) || decoded.includes('..') || decoded.includes('//')) return null;
      url = `${base}${decoded}`;
      if (token) headers['X-Plex-Token'] = token;
    } else {
      let decoded = idOrPath;
      try { decoded = decodeURIComponent(idOrPath); } catch { return null; }
      if (!/^\/MediaCover\/[a-zA-Z0-9/_.-]{1,240}$/.test(decoded) || decoded.includes('..') || decoded.includes('//')) return null;
      url = `${base}${decoded}`;
      if (token) headers['X-Api-Key'] = token;
    }

    try {
      const res = await this.fetchImpl(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(8000) });
      if (!res.ok) return null;
      const contentType = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
      if (!contentType.startsWith('image/') || contentType.includes('svg')) return null;
      const maxBytes = 5 * 1024 * 1024;
      const cl = Number(res.headers.get('content-length') ?? '0');
      if (Number.isFinite(cl) && cl > maxBytes) return null;
      let bytes: Buffer;
      if (res.body && typeof (res.body as any).getReader === 'function') {
        const reader = (res.body as ReadableStream<Uint8Array>).getReader();
        const chunks: Buffer[] = [];
        let total = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              total += value.byteLength;
              if (total > maxBytes) {
                await reader.cancel().catch(() => undefined);
                return null;
              }
              chunks.push(Buffer.from(value));
            }
          }
        } finally {
          reader.releaseLock();
        }
        bytes = Buffer.concat(chunks, total);
      } else {
        const ab = await res.arrayBuffer();
        if (!ab.byteLength || ab.byteLength > maxBytes) return null;
        bytes = Buffer.from(ab);
      }
      if (!bytes.length) return null;
      return { bytes, contentType };
    } catch {
      return null;
    }
  }

  async cancelSeerrRequest(
    tmdbId: number,
    mediaType: 'movie' | 'tv',
    user?: MediaUserContext,
  ): Promise<{ success: boolean; forbidden?: boolean }> {
    await this.syncContainerConns();
    this.invalidateOverviewCache();
    const seerrConn = this.getConn('seerr');
    if (user && user.role !== 'admin') {
      if (!seerrConn) return { success: false, forbidden: true };
      // Family users can only cancel their own pending Seerr requests (never delete Radarr/Sonarr files)
      const list = await fetchSeerrRequests(seerrConn, this.fetchImpl);
      const mine = list.filter(
        (r) =>
          r.tmdbId === tmdbId &&
          r.mediaType === mediaType &&
          r.status === 1 &&
          typeof user.seerrUserId === 'number' &&
          user.seerrUserId > 0 &&
          r.requestedBy.id === user.seerrUserId,
      );
      if (mine.length === 0) return { success: false, forbidden: true };
      let deleted = false;
      for (const m of mine) {
        if (await deleteSeerrRequestById(seerrConn, m.id, this.fetchImpl)) deleted = true;
      }
      if (deleted) {
        this.requestedTmdbIds.delete(tmdbId);
        this.cancelledRequestTmdbIds.add(tmdbId);
      }
      return { success: deleted };
    }

    this.requestedTmdbIds.delete(tmdbId);
    this.cancelledRequestTmdbIds.add(tmdbId);

    // Update in-memory mock collections if present
    const all = [
      ...this.mockTrending,
      ...this.mockPopular,
      ...this.mockUpcomingMovies,
      ...this.mockUpcomingSeries,
    ];
    for (const item of all) {
      if (item.tmdbId === tmdbId && item.type === mediaType) {
        item.status = 'not_requested';
      }
    }

    if (seerrConn) {
      await deleteSeerrRequest(seerrConn, tmdbId, mediaType, this.fetchImpl).catch(() => null);
    }

    if (!user || user.role === 'admin') {
      if (mediaType === 'movie') {
        const radarrConn = this.getConn('radarr');
        if (radarrConn) {
          await deleteRadarrMovieByTmdb(radarrConn, tmdbId, true, this.fetchImpl).catch(() => null);
        }
      } else {
        const sonarrConn = this.getConn('sonarr');
        if (sonarrConn) {
          await deleteSonarrSeriesByTitleOrTmdb(sonarrConn, tmdbId, undefined, true, this.fetchImpl).catch(() => null);
        }
      }
    }

    return { success: true };
  }
}

export function createMediaService(deps: AppDeps, fetchImpl?: typeof fetch): IMediaService {
  return new MediaService(deps, fetchImpl);
}
