import type {
  DownloadItem,
  CalendarItem,
  MediaItem,
  SeerrDiscoverItem,
  CleanuparrNotice,
  MediaOverviewResponse,
  MediaSearchResponse,
  DownloadPriority,
} from '@vigiarr/shared';

export interface IMediaService {
  getOverview(): Promise<MediaOverviewResponse>;
  getDownloads(): Promise<DownloadItem[]>;
  search(query: string): Promise<MediaSearchResponse>;
  pauseDownload(id: string): Promise<DownloadItem>;
  resumeDownload(id: string): Promise<DownloadItem>;
  setPriority(id: string, priority: DownloadPriority): Promise<DownloadItem>;
  cancelDownload(id: string): Promise<boolean>;
  toggleAllDownloads(pause: boolean, opts?: { mount?: string; knownMounts?: string[] }): Promise<DownloadItem[]>;
  requestSeerr(tmdbId: number, mediaType: 'movie' | 'tv', seasons?: number[] | 'all'): Promise<{ success: boolean }>;
  toggleWatched(id: string): Promise<{ isWatched: boolean }>;
  getTrailer(tmdbId?: number, type?: 'movie' | 'tv', title?: string, year?: number, altIndex?: number): Promise<string | null>;
  deleteLibraryItem(id: string, options?: { deleteFiles?: boolean; deleteSeries?: boolean; title?: string }): Promise<boolean>;
  streamMedia(id: string, req: any, reply: any): Promise<any>;
  getDiscoverSection(section: string, page?: number): Promise<SeerrDiscoverItem[]>;
  getTvSeasons(tmdbId: number, title?: string): Promise<Array<{ seasonNumber: number; name: string; episodeCount?: number }>>;
  cancelSeerrRequest(tmdbId: number, mediaType: 'movie' | 'tv'): Promise<{ success: boolean }>;
  fetchPoster?(source: 'jellyfin' | 'plex' | 'radarr' | 'sonarr', idOrPath: string): Promise<{ bytes: Buffer; contentType: string } | null>;
}
