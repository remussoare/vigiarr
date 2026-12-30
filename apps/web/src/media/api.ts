import { api } from '../api.js';
import type {
  DownloadItem,
  DownloadPriority,
  MediaOverviewResponse,
  MediaSearchResponse,
  SeerrDiscoverItem,
  SeerrRequestItem,
} from '@vigiarr/shared';

export async function fetchMediaOverview(): Promise<MediaOverviewResponse> {
  return api<MediaOverviewResponse>('/media/overview');
}

export async function searchMediaApi(query: string): Promise<MediaSearchResponse> {
  return api<MediaSearchResponse>(`/media/search?q=${encodeURIComponent(query)}`);
}

export async function fetchTrailerApi(
  tmdbId?: number,
  type: 'movie' | 'tv' = 'movie',
  title?: string,
  year?: number,
  altIndex = 0,
): Promise<string | null> {
  try {
    const params = new URLSearchParams();
    if (tmdbId) params.set('tmdbId', String(tmdbId));
    params.set('type', type);
    if (title) params.set('title', title);
    if (year) params.set('year', String(year));
    if (altIndex > 0) params.set('alt', String(altIndex));
    const res = await api<{ trailerKey: string | null }>(`/media/trailer?${params.toString()}`);
    return res.trailerKey;
  } catch {
    return null;
  }
}

export async function deleteLibraryItemApi(
  id: string,
  options?: { deleteFiles?: boolean; deleteSeries?: boolean; title?: string },
): Promise<{ success: boolean }> {
  const params = new URLSearchParams();
  if (options?.deleteFiles !== undefined) params.set('deleteFiles', String(options.deleteFiles));
  if (options?.deleteSeries !== undefined) params.set('deleteSeries', String(options.deleteSeries));
  if (options?.title) params.set('title', options.title);
  const queryStr = params.toString() ? `?${params.toString()}` : '';
  return api<{ success: boolean }>(`/media/library/${encodeURIComponent(id)}${queryStr}`, {
    method: 'DELETE',
  });
}

export async function togglePauseDownloadApi(id: string, isPaused: boolean, title?: string): Promise<DownloadItem> {
  const q = title ? `?title=${encodeURIComponent(title)}` : '';
  const endpoint = isPaused
    ? `/media/downloads/${encodeURIComponent(id)}/resume${q}`
    : `/media/downloads/${encodeURIComponent(id)}/pause${q}`;
  return api<DownloadItem>(endpoint, { method: 'POST' });
}

export async function setDownloadPriorityApi(id: string, priority: DownloadPriority): Promise<DownloadItem> {
  return api<DownloadItem>(`/media/downloads/${encodeURIComponent(id)}/priority`, {
    method: 'POST',
    json: { priority },
  });
}

export async function cancelDownloadApi(id: string, title?: string): Promise<{ success: boolean }> {
  const q = title ? `?title=${encodeURIComponent(title)}` : '';
  return api<{ success: boolean }>(`/media/downloads/${encodeURIComponent(id)}${q}`, { method: 'DELETE' });
}

export async function toggleAllDownloadsApi(pause: boolean): Promise<DownloadItem[]> {
  return api<DownloadItem[]>('/media/downloads/toggle-all', {
    method: 'POST',
    json: { pause },
  });
}

export async function requestSeerrApi(
  tmdbId: number,
  mediaType: 'movie' | 'tv',
  seasons?: number[] | 'all',
  title?: string,
): Promise<{ success: boolean }> {
  return api<{ success: boolean }>('/media/requests', {
    method: 'POST',
    json: { tmdbId, mediaType, seasons, ...(title ? { title } : {}) },
  });
}

export async function fetchDiscoverSectionApi(
  section: string,
  page = 1,
): Promise<SeerrDiscoverItem[]> {
  return api<SeerrDiscoverItem[]>(`/media/discover/${encodeURIComponent(section)}?page=${page}`);
}

export async function toggleWatchedApi(id: string): Promise<{ isWatched: boolean }> {
  return api<{ isWatched: boolean }>(`/media/watched/${encodeURIComponent(id)}`, { method: 'POST' });
}

export interface TvSeasonInfo {
  seasonNumber: number;
  name: string;
  episodeCount?: number;
}

export async function fetchTvSeasonsApi(tmdbId: number, title?: string): Promise<TvSeasonInfo[]> {
  const query = title ? `?title=${encodeURIComponent(title)}` : '';
  return api<TvSeasonInfo[]>(`/media/seerr/tv/${tmdbId}/seasons${query}`);
}

export async function cancelSeerrRequestApi(
  tmdbId: number,
  mediaType: 'movie' | 'tv',
  title?: string,
): Promise<{ success: boolean }> {
  const params = new URLSearchParams({ mediaType });
  if (title) params.set('title', title);
  return api<{ success: boolean }>(`/media/requests/${tmdbId}?${params.toString()}`, {
    method: 'DELETE',
  });
}

export async function fetchSeerrRequestsApi(): Promise<{ connected: boolean; requests: SeerrRequestItem[] }> {
  return api<{ connected: boolean; requests: SeerrRequestItem[] }>('/media/requests');
}

export async function approveSeerrRequestApi(requestId: number, title?: string): Promise<{ success: boolean }> {
  return api<{ success: boolean }>(`/media/requests/${requestId}/approve`, {
    method: 'POST',
    json: title ? { title } : {},
  });
}

export async function declineSeerrRequestApi(requestId: number, title?: string): Promise<{ success: boolean }> {
  return api<{ success: boolean }>(`/media/requests/${requestId}/decline`, {
    method: 'POST',
    json: title ? { title } : {},
  });
}

export async function cancelSeerrRequestByIdApi(requestId: number, title?: string): Promise<{ success: boolean }> {
  return api<{ success: boolean }>(`/media/requests/${requestId}/cancel`, {
    method: 'POST',
    json: title ? { title } : {},
  });
}
