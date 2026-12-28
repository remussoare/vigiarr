import { t } from '../../i18n/index.js';
import type { SeerrDiscoverItem } from '@vigiarr/shared';
import {
  cleanUrl,
  formatReleaseDate,
  isReleased,
  safeFetch,
  safeFetchJson,
  type ConnectionConfig,
} from './types.js';

interface SeerrMediaInfo {
  status?: number;
}

export const TMDB_GENRES: Record<number, string[]> = {
  28: ['action', 'accion', 'acción'],
  12: ['adventure', 'aventura'],
  16: ['animation', 'animacion', 'animación'],
  35: ['comedy', 'comedia'],
  80: ['crime', 'crimen'],
  99: ['documentary', 'documental'],
  18: ['drama'],
  10751: ['family', 'familia', 'familiar'],
  14: ['fantasy', 'fantasia', 'fantasía'],
  36: ['history', 'historia', 'historica', 'histórica'],
  27: ['horror', 'terror', 'miedo'],
  10402: ['music', 'musica', 'música'],
  9648: ['mystery', 'misterio'],
  10749: ['romance', 'romantica', 'romántica'],
  878: ['science fiction', 'sci-fi', 'scifi', 'ciencia ficcion', 'ciencia ficción'],
  10770: ['tv movie', 'pelicula de tv'],
  53: ['thriller', 'suspense'],
  10752: ['war', 'guerra', 'belica', 'bélica'],
  37: ['western'],
  // TV Genres
  10759: ['action', 'adventure', 'accion', 'aventura'],
  10762: ['kids', 'infantil', 'niños'],
  10763: ['news', 'noticias'],
  10764: ['reality'],
  10765: ['sci-fi', 'fantasy', 'ciencia ficcion', 'fantasia'],
  10766: ['soap', 'telenovela'],
  10767: ['talk'],
  10768: ['war', 'politics', 'politica', 'guerra'],
};

interface SeerrRawItem {
  id: number;
  mediaType?: 'movie' | 'tv' | 'person';
  title?: string;
  name?: string;
  overview?: string;
  releaseDate?: string;
  firstAirDate?: string;
  posterPath?: string;
  voteAverage?: number;
  mediaInfo?: SeerrMediaInfo;
  genre_ids?: number[];
  genreIds?: number[];
  genres?: Array<{ id?: number; name?: string }>;
  keywords?: Array<{ id?: number; name?: string }>;
  tags?: Array<{ id?: number; name?: string } | string>;
}

interface SeerrListResponse {
  results?: SeerrRawItem[];
}

function mapSeerrItem(raw: SeerrRawItem, defaultType?: 'movie' | 'tv'): SeerrDiscoverItem {
  const type: 'movie' | 'tv' = raw.mediaType === 'tv' ? 'tv' : raw.mediaType === 'movie' ? 'movie' : defaultType ?? 'movie';
  const title = raw.title || raw.name || t('media.unknown.title');
  const dateStr = raw.releaseDate || raw.firstAirDate || '';
  const year = dateStr ? parseInt(dateStr.slice(0, 4), 10) || 0 : 0;
  
  let poster = '';
  if (raw.posterPath) {
    poster = raw.posterPath.startsWith('http')
      ? raw.posterPath
      : `https://image.tmdb.org/t/p/w500${raw.posterPath}`;
  }

  let status: 'available' | 'requested' | 'not_requested' = 'not_requested';
  const mediaObj = raw.mediaInfo || (raw as any).media;
  const mediaStatus = mediaObj?.status;
  const downloadStatus = mediaObj?.downloadStatus;
  if (mediaStatus === 4 || mediaStatus === 5 || downloadStatus === 4 || downloadStatus === 5) {
    status = 'available';
  } else if (mediaStatus === 2 || mediaStatus === 3 || downloadStatus === 2 || downloadStatus === 3) {
    status = 'requested';
  }

  const rating = raw.voteAverage ? Math.round(raw.voteAverage * 10) / 10 : undefined;
  const releaseDate = raw.releaseDate || raw.firstAirDate;
  const releaseLabel = releaseDate ? formatReleaseDate(releaseDate) : undefined;

  const genreSet = new Set<string>();

  const rawGenreIds: number[] = [
    ...(Array.isArray(raw.genre_ids) ? raw.genre_ids : []),
    ...(Array.isArray(raw.genreIds) ? raw.genreIds : []),
  ];

  for (const gId of rawGenreIds) {
    const names = TMDB_GENRES[gId];
    if (names) {
      names.forEach((n) => genreSet.add(n.toLowerCase()));
    }
  }

  if (Array.isArray(raw.genres)) {
    for (const g of raw.genres) {
      if (g.name) genreSet.add(String(g.name).toLowerCase());
      if (g.id && TMDB_GENRES[g.id]) {
        TMDB_GENRES[g.id].forEach((n) => genreSet.add(n.toLowerCase()));
      }
    }
  }

  if (Array.isArray(raw.keywords)) {
    for (const kw of raw.keywords) {
      if (kw.name) genreSet.add(String(kw.name).toLowerCase());
    }
  }

  if (Array.isArray(raw.tags)) {
    for (const tag of raw.tags) {
      if (typeof tag === 'string') genreSet.add(tag.toLowerCase());
      else if (tag && tag.name) genreSet.add(String(tag.name).toLowerCase());
    }
  }

  const genres = Array.from(genreSet);

  return {
    id: `seerr-${type}-${raw.id}`,
    tmdbId: raw.id,
    title,
    year,
    type,
    poster,
    overview: raw.overview || '',
    status,
    releaseDate,
    releaseLabel,
    ...(releaseDate && isReleased(releaseDate) !== undefined ? { released: isReleased(releaseDate) } : {}),
    rating,
    genres,
  };
}

export async function fetchSeerrDiscover(
  conn: ConnectionConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  trending: SeerrDiscoverItem[];
  popular: SeerrDiscoverItem[];
  upcomingMovies: SeerrDiscoverItem[];
  upcomingSeries: SeerrDiscoverItem[];
}> {
  const base = cleanUrl(conn.url);
  const headers = { 'X-Api-Key': conn.apiKey ?? '' };

  const [trendingRes, popularRes, upcomingMoviesRes, upcomingSeriesRes] = await Promise.all([
    safeFetchJson<SeerrListResponse>(`${base}/api/v1/discover/trending`, headers, fetchImpl),
    safeFetchJson<SeerrListResponse>(`${base}/api/v1/discover/movies`, headers, fetchImpl),
    safeFetchJson<SeerrListResponse>(`${base}/api/v1/discover/movies/upcoming`, headers, fetchImpl),
    safeFetchJson<SeerrListResponse>(`${base}/api/v1/discover/tv/upcoming`, headers, fetchImpl),
  ]);

  const trending = (trendingRes?.results || [])
    .filter((i) => i.mediaType !== 'person')
    .slice(0, 16)
    .map((i) => mapSeerrItem(i));

  const popular = (popularRes?.results || [])
    .filter((i) => i.mediaType !== 'person')
    .slice(0, 16)
    .map((i) => mapSeerrItem(i, 'movie'));

  const upcomingMovies = (upcomingMoviesRes?.results || [])
    .filter((i) => i.mediaType !== 'person')
    .slice(0, 16)
    .map((i) => mapSeerrItem(i, 'movie'));

  const upcomingSeries = (upcomingSeriesRes?.results || [])
    .filter((i) => i.mediaType !== 'person')
    .slice(0, 16)
    .map((i) => mapSeerrItem(i, 'tv'));

  return {
    trending,
    popular,
    upcomingMovies,
    upcomingSeries,
  };
}

export async function searchSeerr(
  conn: ConnectionConfig,
  query: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SeerrDiscoverItem[]> {
  const base = cleanUrl(conn.url);
  const headers = { 'X-Api-Key': conn.apiKey ?? '' };
  const url = `${base}/api/v1/search?query=${encodeURIComponent(query.trim())}`;

  const res = await safeFetchJson<SeerrListResponse>(url, headers, fetchImpl);
  if (!res?.results || !Array.isArray(res.results)) return [];

  return res.results
    .filter((i) => i.mediaType !== 'person')
    .map((i) => mapSeerrItem(i));
}

export async function requestSeerrMedia(
  conn: ConnectionConfig,
  tmdbId: number,
  mediaType: 'movie' | 'tv',
  seasons?: number[] | 'all',
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const base = cleanUrl(conn.url);
  const headers = {
    'X-Api-Key': conn.apiKey ?? '',
    'Content-Type': 'application/json',
  };
  const url = `${base}/api/v1/request`;
  const payload: Record<string, unknown> = {
    mediaType: mediaType === 'tv' ? 'tv' : 'movie',
    mediaId: tmdbId,
  };
  if (mediaType === 'tv' && seasons && seasons !== 'all') {
    payload.seasons = seasons;
  }
  const body = JSON.stringify(payload);

  const res = await safeFetch(url, { method: 'POST', headers, body }, fetchImpl);
  // 200, 201 created, 409 already requested
  return res !== null && (res.status === 200 || res.status === 201 || res.status === 409);
}

export async function fetchSeerrSection(
  conn: ConnectionConfig,
  section: string,
  page = 1,
  fetchImpl: typeof fetch = fetch,
): Promise<SeerrDiscoverItem[]> {
  const base = cleanUrl(conn.url);
  const headers = { 'X-Api-Key': conn.apiKey ?? '' };
  let path = '/api/v1/discover/trending';
  let defaultType: 'movie' | 'tv' | undefined = undefined;

  if (section === 'popular' || section === 'movies') {
    path = '/api/v1/discover/movies';
    defaultType = 'movie';
  } else if (section === 'upcoming-movies' || section === 'upcoming') {
    path = '/api/v1/discover/movies/upcoming';
    defaultType = 'movie';
  } else if (section === 'upcoming-series' || section === 'series') {
    path = '/api/v1/discover/tv/upcoming';
    defaultType = 'tv';
  }

  const url = `${base}${path}?page=${page}`;
  const res = await safeFetchJson<SeerrListResponse>(url, headers, fetchImpl);
  if (!res?.results || !Array.isArray(res.results)) return [];

  return res.results
    .filter((i) => i.mediaType !== 'person')
    .map((i) => mapSeerrItem(i, defaultType));
}

export interface SeerrVideo {
  name?: string;
  key?: string;
  site?: string;
  type?: string;
  iso_639_1?: string;
  language?: string;
}

interface SeerrDetailResponse {
  relatedVideos?: SeerrVideo[];
}

export async function fetchSeerrTrailers(
  conn: ConnectionConfig,
  tmdbId: number,
  mediaType: 'movie' | 'tv',
  preferredLang: 'es' | 'en' | 'all' = 'es',
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const base = cleanUrl(conn.url);
  const headers = { 'X-Api-Key': conn.apiKey ?? '' };
  const endpoint = mediaType === 'tv' ? 'tv' : 'movie';
  const url = `${base}/api/v1/${endpoint}/${tmdbId}`;

  const res = await safeFetchJson<SeerrDetailResponse>(url, headers, fetchImpl);
  if (!res?.relatedVideos || !Array.isArray(res.relatedVideos)) return [];

  const ytVideos = res.relatedVideos.filter(
    (v) => (v.site || '').toLowerCase() === 'youtube' && v.key,
  );
  if (ytVideos.length === 0) return [];

  // Sort: trailers first, then clips/teasers. If preferredLang === 'es', prioritize Spanish titles/langs
  ytVideos.sort((a, b) => {
    const isTrailerA = (a.type || '').toLowerCase() === 'trailer' ? 1 : 0;
    const isTrailerB = (b.type || '').toLowerCase() === 'trailer' ? 1 : 0;
    if (preferredLang === 'es') {
      const isEsA =
        a.iso_639_1 === 'es' ||
        (a.name && /español|castellano|trailer es|tráiler/i.test(a.name))
          ? 1
          : 0;
      const isEsB =
        b.iso_639_1 === 'es' ||
        (b.name && /español|castellano|trailer es|tráiler/i.test(b.name))
          ? 1
          : 0;
      if (isEsA !== isEsB) return isEsB - isEsA;
    }
    return isTrailerB - isTrailerA;
  });

  return Array.from(new Set(ytVideos.map((v) => v.key!)));
}

export async function fetchSeerrTrailer(
  conn: ConnectionConfig,
  tmdbId: number,
  mediaType: 'movie' | 'tv',
  fetchImpl: typeof fetch = fetch,
  altIndex = 0,
  preferredLang: 'es' | 'en' | 'all' = 'es',
): Promise<string | null> {
  const trailers = await fetchSeerrTrailers(conn, tmdbId, mediaType, preferredLang, fetchImpl);
  if (trailers.length === 0) return null;
  const idx = altIndex % trailers.length;
  return trailers[idx] ?? null;
}

export interface SeerrTvSeasonInfo {
  seasonNumber: number;
  name: string;
  episodeCount?: number;
}

export async function fetchSeerrTvDetails(
  conn: ConnectionConfig,
  tmdbId: number,
  fetchImpl: typeof fetch = fetch,
): Promise<{ numberOfSeasons: number; seasons: SeerrTvSeasonInfo[] }> {
  const base = cleanUrl(conn.url);
  const headers = { 'X-Api-Key': conn.apiKey ?? '' };
  const url = `${base}/api/v1/tv/${tmdbId}`;

  const res = await safeFetchJson<{
    numberOfSeasons?: number;
    inProduction?: boolean;
    seasons?: Array<{ seasonNumber: number; name?: string; episodeCount?: number }>;
    mediaInfo?: {
      seasons?: Array<{ seasonNumber: number; status?: number }>;
    };
  }>(url, headers, fetchImpl);

  if (!res) {
    return { numberOfSeasons: 0, seasons: [] };
  }

  const seasonMap = new Map<number, SeerrTvSeasonInfo>();

  for (const s of res.seasons || []) {
    if (s.seasonNumber > 0) {
      seasonMap.set(s.seasonNumber, {
        seasonNumber: s.seasonNumber,
        name: s.name || t('media.season.name', { n: s.seasonNumber }),
        episodeCount: s.episodeCount,
      });
    }
  }

  for (const s of res.mediaInfo?.seasons || []) {
    if (s.seasonNumber > 0 && !seasonMap.has(s.seasonNumber)) {
      seasonMap.set(s.seasonNumber, {
        seasonNumber: s.seasonNumber,
        name: t('media.season.name', { n: s.seasonNumber }),
      });
    }
  }

  const existingKeys = Array.from(seasonMap.keys());
  const maxSeason = Math.max(res.numberOfSeasons ?? 0, ...(existingKeys.length > 0 ? existingKeys : [0]));
  const targetCount = maxSeason > 0 ? maxSeason : (seasonMap.size > 0 ? seasonMap.size : 1);

  for (let sn = 1; sn <= targetCount; sn++) {
    if (!seasonMap.has(sn)) {
      seasonMap.set(sn, {
        seasonNumber: sn,
        name: t('media.season.name', { n: sn }),
      });
    }
  }

  const seasons = Array.from(seasonMap.values()).sort((a, b) => a.seasonNumber - b.seasonNumber);
  return {
    numberOfSeasons: seasons.length,
    seasons,
  };
}

export async function deleteSeerrRequest(
  conn: ConnectionConfig,
  tmdbId: number,
  mediaType: 'movie' | 'tv',
  fetchImpl: typeof fetch = fetch,
): Promise<{ success: boolean; requestId?: number }> {
  const base = cleanUrl(conn.url);
  const headers = { 'X-Api-Key': conn.apiKey ?? '' };
  const endpoint = mediaType === 'tv' ? 'tv' : 'movie';

  const detail = await safeFetchJson<{
    mediaInfo?: {
      id?: number;
      requests?: Array<{ id: number; status: number }>;
    };
  }>(`${base}/api/v1/${endpoint}/${tmdbId}`, headers, fetchImpl);

  const requests = detail?.mediaInfo?.requests || [];
  let deletedAny = false;
  let lastReqId: number | undefined;

  for (const req of requests) {
    const delRes = await safeFetch(`${base}/api/v1/request/${req.id}`, { method: 'DELETE', headers }, fetchImpl);
    if (delRes && (delRes.status === 200 || delRes.status === 204)) {
      deletedAny = true;
      lastReqId = req.id;
    }
  }

  if (!deletedAny) {
    const listRes = await safeFetchJson<{
      results?: Array<{ id: number; media?: { tmdbId: number; mediaType: string } }>;
    }>(`${base}/api/v1/request?take=100&filter=all`, headers, fetchImpl);

    const matches = (listRes?.results || []).filter(
      (r) => r.media?.tmdbId === tmdbId && r.media?.mediaType === mediaType,
    );
    for (const m of matches) {
      const delRes = await safeFetch(`${base}/api/v1/request/${m.id}`, { method: 'DELETE', headers }, fetchImpl);
      if (delRes && (delRes.status === 200 || delRes.status === 204)) {
        deletedAny = true;
        lastReqId = m.id;
      }
    }
  }

  if (detail?.mediaInfo?.id) {
    await safeFetch(`${base}/api/v1/media/${detail.mediaInfo.id}`, { method: 'DELETE', headers }, fetchImpl).catch(() => null);
  }

  return { success: deletedAny, requestId: lastReqId };
}

