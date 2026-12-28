import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLive } from '../live/useLive.js';
import type { DownloadItem, DownloadPriority, MediaOverviewResponse } from '@vigiarr/shared';
import {
  cancelDownloadApi,
  cancelSeerrRequestApi,
  deleteLibraryItemApi,
  fetchMediaOverview,
  requestSeerrApi,
  setDownloadPriorityApi,
  toggleAllDownloadsApi,
  togglePauseDownloadApi,
  toggleWatchedApi,
} from './api.js';

export function useMediaOverview() {
  return useQuery({
    queryKey: ['media', 'overview'],
    queryFn: fetchMediaOverview,
    staleTime: 15_000,
    refetchInterval: 60_000,
  });
}

export function useMediaQueueLive(initialDownloads?: DownloadItem[]) {
  const livePayload = useLive<{ downloads: DownloadItem[]; totalSpeedBytes: number }>('media.queue');
  return {
    downloads: livePayload?.downloads ?? initialDownloads ?? [],
    totalSpeedBytes: livePayload?.totalSpeedBytes,
  };
}

export function useMediaMutations() {
  const qc = useQueryClient();

  const pauseMutation = useMutation({
    mutationFn: ({ id, isPaused, title }: { id: string; isPaused: boolean; title?: string }) =>
      togglePauseDownloadApi(id, isPaused, title),
    onSuccess: (updatedItem) => {
      qc.setQueryData<MediaOverviewResponse>(['media', 'overview'], (old) => {
        if (!old) return old;
        return {
          ...old,
          downloads: old.downloads.map((d) => (d.id === updatedItem.id ? updatedItem : d)),
        };
      });
      void qc.invalidateQueries({ queryKey: ['media', 'overview'] });
    },
  });

  const priorityMutation = useMutation({
    mutationFn: ({ id, priority }: { id: string; priority: DownloadPriority }) =>
      setDownloadPriorityApi(id, priority),
    onSuccess: (updatedItem) => {
      qc.setQueryData<MediaOverviewResponse>(['media', 'overview'], (old) => {
        if (!old) return old;
        return {
          ...old,
          downloads: old.downloads.map((d) => (d.id === updatedItem.id ? updatedItem : d)),
        };
      });
      void qc.invalidateQueries({ queryKey: ['media', 'overview'] });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (arg: string | { id: string; title?: string }) => {
      const id = typeof arg === 'string' ? arg : arg.id;
      const title = typeof arg === 'string' ? undefined : arg.title;
      return cancelDownloadApi(id, title);
    },
    onSuccess: (_, arg) => {
      const id = typeof arg === 'string' ? arg : arg.id;
      qc.setQueryData<MediaOverviewResponse>(['media', 'overview'], (old) => {
        if (!old) return old;
        return {
          ...old,
          downloads: old.downloads.filter((d) => d.id !== id),
        };
      });
      void qc.invalidateQueries({ queryKey: ['media', 'overview'] });
    },
  });

  const toggleAllMutation = useMutation({
    mutationFn: (pause: boolean) => toggleAllDownloadsApi(pause),
    onSuccess: (updatedDownloads) => {
      qc.setQueryData<MediaOverviewResponse>(['media', 'overview'], (old) => {
        if (!old) return old;
        return {
          ...old,
          downloads: updatedDownloads,
        };
      });
      void qc.invalidateQueries({ queryKey: ['media', 'overview'] });
    },
  });

  const requestMutation = useMutation({
    mutationFn: ({
      tmdbId,
      mediaType,
      seasons,
      title,
    }: {
      tmdbId: number;
      mediaType: 'movie' | 'tv';
      seasons?: number[] | 'all';
      title?: string;
    }) => requestSeerrApi(tmdbId, mediaType, seasons, title),
    onSuccess: (_, { tmdbId, mediaType }) => {
      qc.setQueryData<MediaOverviewResponse>(['media', 'overview'], (old) => {
        if (!old) return old;
        const markRequested = (list?: typeof old.trending) =>
          Array.isArray(list)
            ? list.map((item) =>
                item.tmdbId === tmdbId && item.type === mediaType
                  ? { ...item, status: 'requested' as const }
                  : item
              )
            : [];
        return {
          ...old,
          trending: markRequested(old.trending),
          popular: markRequested(old.popular),
          upcomingMovies: markRequested(old.upcomingMovies),
          upcomingSeries: markRequested(old.upcomingSeries),
        };
      });
      void qc.invalidateQueries({ queryKey: ['media', 'overview'] });
    },
  });

  const watchedMutation = useMutation({
    mutationFn: (id: string) => toggleWatchedApi(id),
    onSuccess: ({ isWatched }, id) => {
      qc.setQueryData<MediaOverviewResponse>(['media', 'overview'], (old) => {
        if (!old) return old;
        return {
          ...old,
          recentlyAdded: old.recentlyAdded.map((m) => (m.id === id ? { ...m, isWatched } : m)),
        };
      });
    },
  });

  const deleteLibraryMutation = useMutation({
    mutationFn: ({ id, deleteFiles, deleteSeries, title }: { id: string; deleteFiles: boolean; deleteSeries?: boolean; title?: string }) =>
      deleteLibraryItemApi(id, { deleteFiles, deleteSeries, title }),
    onSuccess: (_, { id }) => {
      qc.setQueryData<MediaOverviewResponse>(['media', 'overview'], (old) => {
        if (!old) return old;
        return {
          ...old,
          recentlyAdded: old.recentlyAdded.filter((m) => m.id !== id),
        };
      });
      void qc.invalidateQueries({ queryKey: ['media', 'overview'] });
    },
  });

  const cancelRequestMutation = useMutation({
    mutationFn: ({ tmdbId, mediaType, title }: { tmdbId: number; mediaType: 'movie' | 'tv'; title?: string }) =>
      cancelSeerrRequestApi(tmdbId, mediaType, title),
    onSuccess: (_, { tmdbId, mediaType }) => {
      qc.setQueryData<MediaOverviewResponse>(['media', 'overview'], (old) => {
        if (!old) return old;
        const markNotRequested = (list?: typeof old.trending) =>
          Array.isArray(list)
            ? list.map((item) =>
                item.tmdbId === tmdbId && item.type === mediaType
                  ? { ...item, status: 'not_requested' as const }
                  : item
              )
            : [];
        return {
          ...old,
          trending: markNotRequested(old.trending),
          popular: markNotRequested(old.popular),
          upcomingMovies: markNotRequested(old.upcomingMovies),
          upcomingSeries: markNotRequested(old.upcomingSeries),
        };
      });
      void qc.invalidateQueries({ queryKey: ['media', 'overview'] });
    },
  });

  return {
    pauseMutation,
    priorityMutation,
    cancelMutation,
    toggleAllMutation,
    requestMutation,
    cancelRequestMutation,
    watchedMutation,
    deleteLibraryMutation,
  };
}
