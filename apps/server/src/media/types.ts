import type {
  DownloadItem,
  MediaOverviewResponse,
  MediaSearchResponse,
  SeerrDiscoverItem,
  SeerrRequestItem,
  DownloadPriority,
} from '@vigiarr/shared';

export interface MediaUserContext {
  userId: number;
  role: 'admin' | 'family';
  seerrUserId?: number | null;
}

export interface IMediaService {
  getOverview(user?: MediaUserContext | number): Promise<MediaOverviewResponse>;
  getDownloads(): Promise<DownloadItem[]>;
  search(query: string): Promise<MediaSearchResponse>;
  pauseDownload(id: string): Promise<DownloadItem>;
  resumeDownload(id: string): Promise<DownloadItem>;
  setPriority(id: string, priority: DownloadPriority): Promise<DownloadItem>;
  cancelDownload(id: string): Promise<boolean>;
  toggleAllDownloads(pause: boolean, opts?: { mount?: string; knownMounts?: string[] }): Promise<DownloadItem[]>;
  requestSeerr(
    tmdbId: number,
    mediaType: 'movie' | 'tv',
    seasons?: number[] | 'all',
    user?: MediaUserContext,
  ): Promise<{ success: boolean }>;
  toggleWatched(id: string, userId?: number): Promise<{ isWatched: boolean }>;
  getTrailer(tmdbId?: number, type?: 'movie' | 'tv', title?: string, year?: number, altIndex?: number): Promise<string | null>;
  deleteLibraryItem(id: string, options?: { deleteFiles?: boolean; deleteSeries?: boolean; title?: string }): Promise<boolean>;
  streamMedia(id: string, req: any, reply: any): Promise<any>;
  getDiscoverSection(section: string, page?: number): Promise<SeerrDiscoverItem[]>;
  getTvSeasons(tmdbId: number, title?: string): Promise<Array<{ seasonNumber: number; name: string; episodeCount?: number }>>;
  cancelSeerrRequest(
    tmdbId: number,
    mediaType: 'movie' | 'tv',
    user?: MediaUserContext,
  ): Promise<{ success: boolean; forbidden?: boolean }>;
  listRequests?(user?: MediaUserContext): Promise<{ connected: boolean; requests: SeerrRequestItem[] }>;
  approveRequest?(requestId: number): Promise<{ success: boolean }>;
  declineRequest?(requestId: number): Promise<{ success: boolean }>;
  cancelSeerrRequestById?(
    requestId: number,
    user?: MediaUserContext,
  ): Promise<{ success: boolean; forbidden?: boolean }>;
  fetchPoster?(source: 'jellyfin' | 'plex' | 'radarr' | 'sonarr', idOrPath: string): Promise<{ bytes: Buffer; contentType: string } | null>;
}
