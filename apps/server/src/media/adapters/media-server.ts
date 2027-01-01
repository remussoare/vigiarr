import { t } from '../../i18n/index.js';
import type { MediaItem } from '@vigiarr/shared';
import {
  cleanUrl,
  formatBytes,
  formatRelativeTime,
  safeFetch,
  safeFetchJson,
  type ConnectionConfig,
} from './types.js';

interface JellyfinStream {
  Type?: string;
  Codec?: string;
  Width?: number;
  Height?: number;
  DisplayTitle?: string;
}

interface JellyfinItem {
  Id: string;
  Name: string;
  ProductionYear?: number;
  Type?: string;
  CommunityRating?: number;
  Overview?: string;
  DateCreated?: string;
  UserData?: {
    Played?: boolean;
  };
  MediaStreams?: JellyfinStream[];
  MediaSources?: Array<{ Size?: number }>;
  RecursiveItemCount?: number;
  ChildCount?: number;
  ProviderIds?: {
    Tmdb?: string;
    Imdb?: string;
    Tvdb?: string;
  };
}

interface JellyfinResponse {
  Items?: JellyfinItem[];
}

interface PlexMedia {
  videoResolution?: string;
  videoCodec?: string;
  audioCodec?: string;
  Part?: Array<{ size?: number }>;
}

interface PlexMetadata {
  ratingKey: string;
  title: string;
  year?: number;
  type?: string;
  thumb?: string;
  rating?: number;
  viewCount?: number;
  summary?: string;
  addedAt?: number;
  Media?: PlexMedia[];
}

interface PlexResponse {
  MediaContainer?: {
    Metadata?: PlexMetadata[];
  };
}

export async function fetchJellyfinRecentlyAdded(
  conn: ConnectionConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<MediaItem[]> {
  const base = cleanUrl(conn.url);
  const token = conn.apiKey ?? '';
  const headers = { Authorization: `MediaBrowser Token="${token}"` };
  const fields = 'Overview,MediaSources,MediaStreams,UserData,ProductionYear,CommunityRating,DateCreated,ProviderIds,RecursiveItemCount,ChildCount';
  const url = `${base}/Items?SortBy=DateCreated&SortOrder=Descending&IncludeItemTypes=Movie,Series&Limit=24&Recursive=true&Fields=${fields}`;

  const res = await safeFetchJson<JellyfinResponse>(url, headers, fetchImpl);
  if (!res?.Items || !Array.isArray(res.Items)) return [];

  const validItems = res.Items.filter((item) => {
    const isTv = item.Type?.toLowerCase() === 'series';
    if (isTv) {
      if (item.RecursiveItemCount !== undefined && item.RecursiveItemCount === 0) return false;
      if (item.ChildCount !== undefined && item.ChildCount === 0) return false;
    } else {
      const size = item.MediaSources?.[0]?.Size ?? 0;
      if (item.MediaSources && item.MediaSources.length > 0 && size === 0) return false;
    }
    return true;
  });

  return validItems.slice(0, 16).map((item) => {
    const videoStream = item.MediaStreams?.find((s) => s.Type === 'Video');
    const audioStream = item.MediaStreams?.find((s) => s.Type === 'Audio');

    let resolution = '1080p';
    if (videoStream?.Width) {
      if (videoStream.Width >= 3800) resolution = '2160p 4K';
      else if (videoStream.Width >= 1900) resolution = '1080p';
      else if (videoStream.Width >= 1200) resolution = '720p';
      else resolution = 'SD';
    }

    const codec = (videoStream?.Codec || 'h264').toUpperCase();
    const audio = audioStream?.DisplayTitle || audioStream?.Codec?.toUpperCase() || 'Stereo';
    const isTv = item.Type?.toLowerCase() === 'series';
    const rawSize = item.MediaSources?.[0]?.Size || 0;
    const size = rawSize > 0 ? formatBytes(rawSize) : isTv ? t('media.kind.series') : '1080p';

    const poster = `/api/media/poster/jellyfin/${encodeURIComponent(item.Id)}`;
    const webUrl = `${base}/web/index.html#!/details?id=${item.Id}`;
    const jellyfinUrl = webUrl;
    const tmdbId = item.ProviderIds?.Tmdb ? parseInt(item.ProviderIds.Tmdb, 10) : undefined;

    return {
      id: `jellyfin-${item.Id}`,
      title: item.Name,
      year: item.ProductionYear || 0,
      type: isTv ? ('tv' as const) : ('movie' as const),
      poster,
      rating: item.CommunityRating ? Math.round(item.CommunityRating * 10) / 10 : 0,
      isWatched: Boolean(item.UserData?.Played),
      specs: {
        resolution,
        codec,
        audio,
        size,
      },
      overview: item.Overview || '',
      addedAt: item.DateCreated,
      addedLabel: formatRelativeTime(item.DateCreated),
      webUrl,
      jellyfinUrl,
      streamUrl: `/api/media/stream/jellyfin-${item.Id}`,
      mediaSource: 'jellyfin',
      tmdbId,
    };
  });
}

export async function fetchJellyfinItemMeta(
  conn: ConnectionConfig,
  itemId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ type: 'movie' | 'tv'; title?: string; tmdbId?: number } | null> {
  const base = cleanUrl(conn.url);
  const token = conn.apiKey ?? '';
  const headers = { Authorization: `MediaBrowser Token="${token}"` };
  const rawId = itemId.replace(/^jellyfin-/, '');
  const url = `${base}/Items?Ids=${encodeURIComponent(rawId)}&Fields=ProviderIds,OriginalTitle`;
  const res = await safeFetchJson<JellyfinResponse>(url, headers, fetchImpl);
  const item = res?.Items?.[0];
  if (!item) return null;
  const isTv = item.Type?.toLowerCase() === 'series' || item.Type?.toLowerCase() === 'episode' || item.Type?.toLowerCase() === 'season';
  const rawTmdb = item.ProviderIds?.Tmdb ?? (item.ProviderIds as Record<string, string | undefined> | undefined)?.tmdb;
  const tmdbId = rawTmdb ? parseInt(rawTmdb, 10) : undefined;
  return {
    type: isTv ? 'tv' : 'movie',
    title: item.Name,
    tmdbId: tmdbId && !Number.isNaN(tmdbId) ? tmdbId : undefined,
  };
}

export async function deleteJellyfinItem(
  conn: ConnectionConfig,
  itemId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const base = cleanUrl(conn.url);
  const token = conn.apiKey ?? '';
  const headers = { Authorization: `MediaBrowser Token="${token}"` };
  const rawId = itemId.replace(/^jellyfin-/, '');
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(rawId)) return false;
  const url = `${base}/Items/${encodeURIComponent(rawId)}`;
  const res = await safeFetch(url, { method: 'DELETE', headers }, fetchImpl);
  return res !== null && (res.status === 200 || res.status === 204);
}

export async function refreshJellyfinLibrary(
  conn: ConnectionConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const base = cleanUrl(conn.url);
  const token = conn.apiKey ?? '';
  const headers = { Authorization: `MediaBrowser Token="${token}"` };
  const url = `${base}/Library/Refresh`;
  const res = await safeFetch(url, { method: 'POST', headers }, fetchImpl);
  return res !== null && (res.status === 200 || res.status === 204);
}

export async function fetchPlexRecentlyAdded(
  conn: ConnectionConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<MediaItem[]> {
  const base = cleanUrl(conn.url);
  const token = conn.apiKey ?? '';
  const headers = { 'X-Plex-Token': token, Accept: 'application/json' };
  const url = `${base}/library/recentlyAdded?X-Plex-Container-Start=0&X-Plex-Container-Size=16`;

  const res = await safeFetchJson<PlexResponse>(url, headers, fetchImpl);
  if (!res?.MediaContainer?.Metadata || !Array.isArray(res.MediaContainer.Metadata)) return [];

  return res.MediaContainer.Metadata.map((meta) => {
    const media = meta.Media?.[0];
    const isTv = meta.type === 'show';
    const poster = meta.thumb ? `/api/media/poster/plex?path=${encodeURIComponent(meta.thumb)}` : '';
    const addedAtIso = meta.addedAt ? new Date(meta.addedAt * 1000).toISOString() : undefined;
    const webUrl = meta.ratingKey
      ? `${base}/web/index.html#!/server/item/%2Flibrary%2Fmetadata%2F${meta.ratingKey}`
      : `${base}/web/index.html`;

    return {
      id: `plex-${meta.ratingKey}`,
      title: meta.title,
      year: meta.year || 0,
      type: isTv ? ('tv' as const) : ('movie' as const),
      poster,
      rating: meta.rating ? Math.round(meta.rating * 10) / 10 : 0,
      isWatched: Boolean((meta.viewCount ?? 0) > 0),
      specs: {
        resolution: media?.videoResolution ? `${media.videoResolution.toUpperCase()}` : '1080p',
        codec: (media?.videoCodec || 'h264').toUpperCase(),
        audio: (media?.audioCodec || 'Stereo').toUpperCase(),
        size: formatBytes(media?.Part?.[0]?.size || 0),
      },
      overview: meta.summary || '',
      addedAt: addedAtIso,
      addedLabel: formatRelativeTime(meta.addedAt),
      webUrl,
      plexUrl: webUrl,
      mediaSource: 'plex',
    };
  });
}
