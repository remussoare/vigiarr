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

interface RadarrQueueRecord {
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
  movie?: {
    title?: string;
    year?: number;
  };
}

interface RadarrQueueResponse {
  records?: RadarrQueueRecord[];
}

interface RadarrMovieImage {
  coverType?: string;
  url?: string;
  remoteUrl?: string;
}

interface RadarrMovie {
  id: number;
  title: string;
  year?: number;
  overview?: string;
  inCinemas?: string;
  physicalRelease?: string;
  digitalRelease?: string;
  added?: string;
  hasFile?: boolean;
  tmdbId?: number;
  titleSlug?: string;
  images?: RadarrMovieImage[];
  ratings?: {
    tmdb?: { value?: number };
    imdb?: { value?: number };
  };
  movieFile?: {
    dateAdded?: string;
    size?: number;
    quality?: {
      quality?: {
        name?: string;
      };
    };
    mediaInfo?: {
      resolution?: string;
      videoCodec?: string;
      audioFormat?: string;
    };
  };
}

function resolvePoster(images?: RadarrMovieImage[], baseUrl = '', apiKey = ''): string {
  if (!images || images.length === 0) return '';
  const poster = images.find((img) => img.coverType === 'poster') || images[0];
  if (!poster) return '';
  if (poster.remoteUrl && poster.remoteUrl.startsWith('https://')) {
    return poster.remoteUrl;
  }
  if (poster.url && poster.url.startsWith('/MediaCover/')) {
    return `/api/media/poster/radarr?path=${encodeURIComponent(poster.url)}`;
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

export async function fetchRadarrQueue(
  conn: ConnectionConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<DownloadItem[]> {
  const base = cleanUrl(conn.url);
  const url = `${base}/api/v3/queue?includeUnknownMovieItems=true&includeMovie=true&page=1&pageSize=50`;
  const headers = { 'X-Api-Key': conn.apiKey ?? '' };

  const res = await safeFetchJson<RadarrQueueResponse | RadarrQueueRecord[]>(url, headers, fetchImpl);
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

    const movieTitle = record.movie?.title;
    const yearStr = record.movie?.year ? ` (${record.movie.year})` : '';
    const title = movieTitle ? `${movieTitle}${yearStr}` : record.title || t('media.unknown.movie');
    const protocol = (record.protocol?.toLowerCase() === 'usenet' ? 'usenet' : 'torrent') as 'torrent' | 'usenet';

    const downloadedBytes = size > 0 ? Math.min(size, Math.max(0, size - sizeleft)) : 0;
    return {
      id: `radarr:${record.id}`,
      title,
      client: 'radarr' as const,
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
      problem: queueProblem(record, 'radarr'),
    };
  });
}

function selectRadarrRelease(m: RadarrMovie, minDateIso?: string): { airDate: string; releaseType: string } {
  const candidates: { date: string; time: number; type: string }[] = [];
  if (m.digitalRelease) {
    const ms = new Date(m.digitalRelease).getTime();
    if (!isNaN(ms)) candidates.push({ date: m.digitalRelease, time: ms, type: t('media.release.digital') });
  }
  if (m.physicalRelease) {
    const ms = new Date(m.physicalRelease).getTime();
    if (!isNaN(ms)) candidates.push({ date: m.physicalRelease, time: ms, type: t('media.release.physical') });
  }
  if (m.inCinemas) {
    const ms = new Date(m.inCinemas).getTime();
    if (!isNaN(ms)) candidates.push({ date: m.inCinemas, time: ms, type: t('media.release.cinema') });
  }

  const minTime = minDateIso ? new Date(minDateIso).getTime() : 0;
  // Look for candidates that are upcoming or within range (>= minTime)
  const upcoming = candidates.filter((c) => c.time >= minTime).sort((a, b) => a.time - b.time);
  if (upcoming.length > 0) {
    return { airDate: upcoming[0].date, releaseType: upcoming[0].type };
  }

  // If none upcoming, sort descending (most recent release)
  candidates.sort((a, b) => b.time - a.time);
  if (candidates.length > 0) {
    return { airDate: candidates[0].date, releaseType: candidates[0].type };
  }

  const fallback = m.added || new Date().toISOString();
  return { airDate: fallback, releaseType: t('media.release.movie') };
}

export async function fetchRadarrCalendar(
  conn: ConnectionConfig,
  start: string,
  end: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CalendarItem[]> {
  const base = cleanUrl(conn.url);
  const startQuery = start.includes('T') ? start.slice(0, 10) : start;
  const endQuery = end.includes('T') ? end.slice(0, 10) : end;
  const url = `${base}/api/v3/calendar?start=${encodeURIComponent(startQuery)}&end=${encodeURIComponent(endQuery)}&unmonitored=false`;
  const headers = { 'X-Api-Key': conn.apiKey ?? '' };

  const movies = await safeFetchJson<RadarrMovie[]>(url, headers, fetchImpl);
  if (!movies || !Array.isArray(movies)) return [];

  return movies.map((m) => {
    const { airDate, releaseType } = selectRadarrRelease(m, start);

    return {
      id: `radarr-cal-${m.id}`,
      title: m.title,
      episodeInfo: releaseType,
      airDate,
      dayLabel: formatDayLabel(airDate),
      isToday: isTodayDate(airDate),
      thumb: resolvePoster(m.images, conn.url, conn.apiKey ?? ''),
      client: 'radarr' as const,
      inLibrary: Boolean(m.hasFile),
    };
  });
}

export async function deleteRadarrQueueItem(
  conn: ConnectionConfig,
  id: number | string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const rawId = String(id).replace(/^radarr:/, '');
  const base = cleanUrl(conn.url);
  const url = `${base}/api/v3/queue/${rawId}?removeFromClient=true&blocklist=false`;
  const headers = { 'X-Api-Key': conn.apiKey ?? '' };

  const res = await safeFetch(url, { method: 'DELETE', headers }, fetchImpl);
  return res !== null && (res.status === 200 || res.status === 204);
}

export async function fetchRadarrMovies(
  conn: ConnectionConfig,
  fetchImpl: typeof fetch = fetch,
  limit?: number,
): Promise<MediaItem[]> {
  const base = cleanUrl(conn.url);
  const url = `${base}/api/v3/movie`;
  const headers = { 'X-Api-Key': conn.apiKey ?? '' };

  const movies = await safeFetchJson<RadarrMovie[]>(url, headers, fetchImpl);
  if (!movies || !Array.isArray(movies)) return [];

  // Sort by newest added
  const sorted = [...movies].sort((a, b) => {
    const dateA = new Date(a.movieFile?.dateAdded || a.added || 0).getTime();
    const dateB = new Date(b.movieFile?.dateAdded || b.added || 0).getTime();
    return dateB - dateA;
  });

  const targets = limit ? sorted.filter((m) => m.hasFile).slice(0, limit) : sorted;

  return targets.map((m) => {
    const mi = m.movieFile?.mediaInfo;
    const res = mi?.resolution || m.movieFile?.quality?.quality?.name || 'HD';
    const codec = mi?.videoCodec || 'x264';
    const audio = mi?.audioFormat || 'Stereo';
    const size = formatBytes(m.movieFile?.size || 0);

    const rawDate = m.movieFile?.dateAdded || m.added;
    const cleanTitle = (m.title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    const slug = m.titleSlug || (cleanTitle ? `${cleanTitle}${m.year ? `-${m.year}` : ''}` : String(m.id));

    return {
      id: `radarr-movie-${m.id}`,
      title: m.title,
      year: m.year || 0,
      type: 'movie' as const,
      poster: resolvePoster(m.images, conn.url, conn.apiKey ?? ''),
      rating: m.ratings?.tmdb?.value ?? m.ratings?.imdb?.value ?? 0,
      isWatched: false,
      hasFile: Boolean(m.hasFile),
      specs: {
        resolution: res,
        codec,
        audio,
        size,
      },
      overview: m.overview || '',
      addedAt: rawDate,
      addedLabel: formatRelativeTime(rawDate),
      webUrl: `${base}/movie/${slug}`,
      radarrUrl: `${base}/movie/${slug}`,
      mediaSource: 'radarr',
      tmdbId: m.tmdbId,
    };
  });
}

export async function deleteRadarrMovie(
  conn: ConnectionConfig,
  movieId: number | string,
  deleteFiles = true,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const base = cleanUrl(conn.url);
  const cleanId = String(movieId).replace(/^radarr-movie-/, '').replace(/^radarr:/, '');
  const url = `${base}/api/v3/movie/${cleanId}?deleteFiles=${deleteFiles ? 'true' : 'false'}&addImportExclusion=false`;
  const headers = { 'X-Api-Key': conn.apiKey ?? '' };
  const res = await safeFetch(url, { method: 'DELETE', headers }, fetchImpl);
  return res !== null && (res.status === 200 || res.status === 204);
}

export async function deleteRadarrMovieByTmdb(
  conn: ConnectionConfig,
  tmdbId?: number,
  deleteFiles = true,
  fetchImpl: typeof fetch = fetch,
  title?: string,
): Promise<boolean> {
  const base = cleanUrl(conn.url);
  const headers = { 'X-Api-Key': conn.apiKey ?? '' };
  const movies = await safeFetchJson<Array<{ id: number; tmdbId?: number; title?: string; originalTitle?: string }>>(
    `${base}/api/v3/movie`,
    headers,
    fetchImpl,
  );
  if (!movies || !Array.isArray(movies)) return false;
  let match = tmdbId ? movies.find((m) => m.tmdbId === tmdbId) : undefined;
  if (!match && title) {
    const clean = title.toLowerCase().trim();
    match = movies.find(
      (m) => m.title?.toLowerCase().trim() === clean || m.originalTitle?.toLowerCase().trim() === clean,
    );
  }
  if (!match) return false;
  return deleteRadarrMovie(conn, match.id, deleteFiles, fetchImpl);
}

/** Downloads Radarr discarded ("downloadFailed" event in its history). If it does not respond, empty list: it never invents data. */
export async function fetchRadarrFailures(conn: ConnectionConfig, fetchImpl: typeof fetch = fetch): Promise<DownloadFailure[]> {
  const url = `${cleanUrl(conn.url)}/api/v3/history?page=1&pageSize=50&sortKey=date&sortDirection=descending&includeMovie=true`;
  const res = await safeFetchJson<unknown>(url, { 'X-Api-Key': conn.apiKey ?? '' }, fetchImpl);
  return res ? historyFailures(res, 'Radarr') : [];
}
