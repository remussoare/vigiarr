import { t } from '../../i18n/index.js';
import type { CalendarItem, DownloadFailure, DownloadItem, MediaItem } from '@vigiarr/shared';
import {
  cleanUrl,
  formatBytes,
  formatDayLabel,
  formatRelativeTime,
  isTodayDate,
  historyFailures,
  parseTimeLeft,
  queueProblem,
  safeFetch,
  safeFetchJson,
  type ConnectionConfig,
} from './types.js';

interface SonarrQueueRecord {
  id: number;
  title?: string;
  size?: number;
  sizeleft?: number;
  timeleft?: string;
  status?: string;
  trackedDownloadStatus?: string;
  trackedDownloadState?: string;
  errorMessage?: string;
  statusMessages?: Array<{ title?: string; messages?: string[] }>;
  protocol?: string;
  downloadId?: string;
  series?: {
    title?: string;
  };
  episode?: {
    seasonNumber?: number;
    episodeNumber?: number;
    title?: string;
  };
}

interface SonarrQueueResponse {
  records?: SonarrQueueRecord[];
}

interface SonarrImage {
  coverType?: string;
  url?: string;
  remoteUrl?: string;
}

interface SonarrCalendarEpisode {
  id: number;
  title?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  airDateUtc?: string;
  airDate?: string;
  hasFile?: boolean;
  series?: {
    title?: string;
    images?: SonarrImage[];
  };
}

interface SonarrSeason {
  seasonNumber: number;
  monitored?: boolean;
  statistics?: {
    episodeFileCount?: number;
    episodeCount?: number;
    totalEpisodeCount?: number;
    sizeOnDisk?: number;
  };
}

interface SonarrSeries {
  id: number;
  title: string;
  year?: number;
  overview?: string;
  added?: string;
  titleSlug?: string;
  tmdbId?: number;
  images?: SonarrImage[];
  seasons?: SonarrSeason[];
  ratings?: {
    value?: number;
  };
  statistics?: {
    episodeFileCount?: number;
    episodeCount?: number;
    sizeOnDisk?: number;
  };
}

function resolvePoster(images?: SonarrImage[], baseUrl = '', apiKey = ''): string {
  if (!images || images.length === 0) return '';
  const poster = images.find((img) => img.coverType === 'poster') || images[0];
  if (!poster) return '';
  if (poster.remoteUrl && poster.remoteUrl.startsWith('https://')) {
    return poster.remoteUrl;
  }
  if (poster.url && poster.url.startsWith('/MediaCover/')) {
    return `/api/media/poster/sonarr?path=${encodeURIComponent(poster.url)}`;
  }
  if (poster.remoteUrl && poster.remoteUrl.startsWith('http')) {
    return poster.remoteUrl;
  }
  if (poster.url) {
    const cleanBase = cleanUrl(baseUrl);
    const sep = poster.url.includes('?') ? '&' : '?';
    return `${cleanBase}${poster.url}${apiKey ? `${sep}apikey=${apiKey}` : ''}`;
  }
  return '';
}

export async function fetchSonarrQueue(
  conn: ConnectionConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<DownloadItem[]> {
  const base = cleanUrl(conn.url);
  const url = `${base}/api/v3/queue?includeUnknownSeriesItems=true&includeSeries=true&includeEpisode=true&page=1&pageSize=50`;
  const headers = { 'X-Api-Key': conn.apiKey ?? '' };

  const res = await safeFetchJson<SonarrQueueResponse | SonarrQueueRecord[]>(url, headers, fetchImpl);
  if (!res) return [];

  const records = Array.isArray(res) ? res : res.records ?? [];

  return records.map((record) => {
    const size = record.size ?? 0;
    const sizeleft = record.sizeleft ?? 0;
    let progress = size > 0 ? Math.min(100, Math.max(0, Math.round(((size - sizeleft) / size) * 100))) : 0;
    const etaSeconds = parseTimeLeft(record.timeleft);
    const speedBytesPerSec = etaSeconds > 0 && sizeleft > 0 ? Math.round(sizeleft / etaSeconds) : 0;

    const st = (record.status || record.trackedDownloadState || '').toLowerCase();
    const isCompletedOrImported = (size > 0 && sizeleft === 0) || st.includes('completed') || st.includes('import');
    let status: 'downloading' | 'paused' | 'queued' | 'seeding' = 'downloading';
    if (st.includes('pause')) {
      status = 'paused';
    } else if (isCompletedOrImported) {
      status = 'seeding';
      progress = 100;
    } else if (st.includes('queue') || st.includes('delay')) {
      status = 'queued';
    }

    let title = record.title || t('media.unknown.series');
    if (record.series?.title && record.episode?.seasonNumber !== undefined) {
      const s = String(record.episode.seasonNumber).padStart(2, '0');
      const e = String(record.episode.episodeNumber || 1).padStart(2, '0');
      const epName = record.episode.title ? ` "${record.episode.title}"` : '';
      title = `${record.series.title} • S${s}E${e}${epName}`;
    }

    const protocol = (record.protocol?.toLowerCase() === 'usenet' ? 'usenet' : 'torrent') as 'torrent' | 'usenet';

    const downloadedBytes = size > 0 ? Math.min(size, Math.max(0, size - sizeleft)) : 0;
    return {
      id: `sonarr:${record.id}`,
      title,
      client: 'sonarr' as const,
      progress,
      speedBytesPerSec,
      etaSeconds: status === 'seeding' ? 0 : etaSeconds,
      status,
      priority: 'normal' as const,
      protocol,
      sizeFormatted: formatBytes(size),
      downloadedFormatted: size > 0 ? formatBytes(downloadedBytes) : undefined,
      downloadedBytes: size > 0 ? downloadedBytes : undefined,
      totalBytes: size > 0 ? size : undefined,
      rawTitle: record.title,
      downloadId: record.downloadId?.toLowerCase(),
      problem: queueProblem(record, 'sonarr'),
    };
  });
}

export async function fetchSonarrCalendar(
  conn: ConnectionConfig,
  start: string,
  end: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CalendarItem[]> {
  const base = cleanUrl(conn.url);
  const url = `${base}/api/v3/calendar?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}&includeSeries=true`;
  const headers = { 'X-Api-Key': conn.apiKey ?? '' };

  const episodes = await safeFetchJson<SonarrCalendarEpisode[]>(url, headers, fetchImpl);
  if (!episodes || !Array.isArray(episodes)) return [];

  return episodes.map((ep) => {
    const airDate = ep.airDateUtc || ep.airDate || new Date().toISOString();
    const seriesTitle = ep.series?.title || t('media.kind.series');
    const s = String(ep.seasonNumber || 1).padStart(2, '0');
    const e = String(ep.episodeNumber || 1).padStart(2, '0');
    const epName = ep.title ? ` • ${ep.title}` : '';

    return {
      id: `sonarr-cal-${ep.id}`,
      title: seriesTitle,
      episodeInfo: `S${s}E${e}${epName}`,
      airDate,
      dayLabel: formatDayLabel(airDate),
      isToday: isTodayDate(airDate),
      thumb: resolvePoster(ep.series?.images, conn.url, conn.apiKey ?? ''),
      client: 'sonarr' as const,
      inLibrary: Boolean(ep.hasFile),
    };
  });
}

export async function deleteSonarrQueueItem(
  conn: ConnectionConfig,
  id: number | string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const rawId = String(id).replace(/^sonarr:/, '');
  const base = cleanUrl(conn.url);
  const url = `${base}/api/v3/queue/${rawId}?removeFromClient=true&blocklist=false`;
  const headers = { 'X-Api-Key': conn.apiKey ?? '' };

  const res = await safeFetch(url, { method: 'DELETE', headers }, fetchImpl);
  return res !== null && (res.status === 200 || res.status === 204);
}

export async function fetchSonarrSeries(
  conn: ConnectionConfig,
  fetchImpl: typeof fetch = fetch,
  limit?: number,
): Promise<MediaItem[]> {
  const base = cleanUrl(conn.url);
  const url = `${base}/api/v3/series`;
  const headers = { 'X-Api-Key': conn.apiKey ?? '' };

  const list = await safeFetchJson<SonarrSeries[]>(url, headers, fetchImpl);
  if (!list || !Array.isArray(list)) return [];

  // Filter series with at least 1 downloaded episode file when limit is requested
  const targets = limit
    ? list.filter((s) => (s.statistics?.episodeFileCount ?? 0) > 0).slice(0, limit)
    : list;

  return targets.map((s) => {
    const rawSize = s.statistics?.sizeOnDisk || 0;
    const size = rawSize > 0 ? formatBytes(rawSize) : s.statistics?.episodeFileCount ? t('media.size.episodes', { count: s.statistics.episodeFileCount }) : t('media.kind.series');
    return {
      id: `sonarr-series-${s.id}`,
      title: s.title,
      year: s.year || 0,
      type: 'tv' as const,
      poster: resolvePoster(s.images, conn.url, conn.apiKey ?? ''),
      rating: s.ratings?.value ? Math.round(s.ratings.value * 10) / 10 : 0,
      isWatched: false,
      hasFile: (s.statistics?.episodeFileCount ?? 0) > 0,
      episodesCount: s.statistics?.episodeFileCount,
      specs: {
        resolution: 'HDTV',
        codec: 'x264',
        audio: '5.1',
        size,
      },
      overview: s.overview || '',
      addedAt: s.added,
      addedLabel: formatRelativeTime(s.added),
      webUrl: `${base}/series/${s.titleSlug || s.id}`,
      sonarrUrl: `${base}/series/${s.titleSlug || s.id}`,
      mediaSource: 'sonarr',
      tmdbId: s.tmdbId,
    };
  });
}

export async function deleteSonarrSeries(
  conn: ConnectionConfig,
  seriesId: number | string,
  deleteFiles = true,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const base = cleanUrl(conn.url);
  const cleanId = String(seriesId).replace(/^sonarr-series-/, '').replace(/^sonarr:/, '');
  const url = `${base}/api/v3/series/${cleanId}?deleteFiles=${deleteFiles ? 'true' : 'false'}&addImportListExclusion=false`;
  const headers = { 'X-Api-Key': conn.apiKey ?? '' };
  const res = await safeFetch(url, { method: 'DELETE', headers }, fetchImpl);
  return res !== null && (res.status === 200 || res.status === 204);
}

export async function deleteSonarrSeriesByTitleOrTmdb(
  conn: ConnectionConfig,
  tmdbId?: number,
  title?: string,
  deleteFiles = true,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const base = cleanUrl(conn.url);
  const headers = { 'X-Api-Key': conn.apiKey ?? '' };
  const list = await safeFetchJson<SonarrSeries[]>(`${base}/api/v3/series`, headers, fetchImpl);
  if (!list || !Array.isArray(list)) return false;

  let match: SonarrSeries | undefined;
  if (tmdbId) {
    match = list.find((s) => s.tmdbId === tmdbId);
  }
  if (!match && title) {
    const clean = title.toLowerCase().trim();
    match = list.find((s) => s.title?.toLowerCase().trim() === clean);
  }
  if (!match) return false;
  return deleteSonarrSeries(conn, match.id, deleteFiles, fetchImpl);
}

export async function fetchSonarrSeriesSeasons(
  conn: ConnectionConfig,
  tmdbId?: number,
  title?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Array<{ seasonNumber: number; name: string; episodeCount?: number }>> {
  const base = cleanUrl(conn.url);
  const headers = { 'X-Api-Key': conn.apiKey ?? '' };
  const list = await safeFetchJson<SonarrSeries[]>(`${base}/api/v3/series`, headers, fetchImpl);
  if (!list || !Array.isArray(list)) return [];

  let match: SonarrSeries | undefined;
  if (tmdbId && tmdbId > 0) {
    match = list.find((s) => s.tmdbId === tmdbId);
  }
  if (!match && title) {
    const clean = title.toLowerCase().trim();
    match = list.find((s) => s.title?.toLowerCase().trim() === clean);
  }
  if (!match?.seasons || !Array.isArray(match.seasons)) return [];

  return match.seasons
    .filter((s) => s.seasonNumber > 0)
    .map((s) => ({
      seasonNumber: s.seasonNumber,
      name: t('media.season.name', { n: s.seasonNumber }),
      episodeCount: s.statistics?.totalEpisodeCount ?? s.statistics?.episodeCount,
    }));
}

export async function monitorSonarrSeason(
  conn: ConnectionConfig,
  tmdbId?: number,
  title?: string,
  seasonNumber = 1,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const base = cleanUrl(conn.url);
  const headers = { 'X-Api-Key': conn.apiKey ?? '', 'Content-Type': 'application/json' };
  const list = await safeFetchJson<SonarrSeries[]>(`${base}/api/v3/series`, headers, fetchImpl);
  if (!list || !Array.isArray(list)) return false;

  let match: SonarrSeries | undefined;
  if (tmdbId && tmdbId > 0) {
    match = list.find((s) => s.tmdbId === tmdbId);
  }
  if (!match && title) {
    const clean = title.toLowerCase().trim();
    match = list.find((s) => s.title?.toLowerCase().trim() === clean);
  }
  if (!match) return false;

  if (match.seasons && Array.isArray(match.seasons)) {
    const targetSeason = match.seasons.find((s) => s.seasonNumber === seasonNumber);
    if (targetSeason) {
      targetSeason.monitored = true;
    } else {
      match.seasons.push({ seasonNumber, monitored: true });
    }
    await safeFetch(
      `${base}/api/v3/series/${match.id}`,
      {
        method: 'PUT',
        headers,
        body: JSON.stringify(match),
      },
      fetchImpl,
    );

    await safeFetch(
      `${base}/api/v3/command`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'SeriesSearch', seriesId: match.id }),
      },
      fetchImpl,
    );
  }

  return true;
}

/** Downloads Sonarr discarded ("downloadFailed" event in its history). If it does not respond, empty list: it never invents data. */
export async function fetchSonarrFailures(conn: ConnectionConfig, fetchImpl: typeof fetch = fetch): Promise<DownloadFailure[]> {
  const url = `${cleanUrl(conn.url)}/api/v3/history?page=1&pageSize=50&sortKey=date&sortDirection=descending&includeSeries=true&includeEpisode=true`;
  const res = await safeFetchJson<unknown>(url, { 'X-Api-Key': conn.apiKey ?? '' }, fetchImpl);
  return res ? historyFailures(res, 'Sonarr') : [];
}
