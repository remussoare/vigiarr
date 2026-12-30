import React, { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { CalendarItem, MediaItem, SeerrDiscoverItem, SeerrRequestItem } from '@vigiarr/shared';
import { api } from '../api.js';
import { useMediaMutations, useMediaOverview, useMediaQueueLive } from '../media/useMedia.js';
import {
  approveSeerrRequestApi,
  cancelSeerrRequestByIdApi,
  declineSeerrRequestApi,
  fetchSeerrRequestsApi,
} from '../media/api.js';
import { DownloadsDialog, DownloadsPill } from '../media/components/DownloadsPill.js';
import { ReleaseCalendarWidget } from '../media/components/ReleaseCalendarWidget.js';
import { MediaSection } from '../media/components/MediaSection.js';
import type { UnifiedMediaItem } from '../media/components/MediaCard.js';
import { OmniSearch } from '../media/components/OmniSearch.js';
import { MediaDetailModal } from '../media/components/MediaDetailModal.js';
import { SeerrDiscoverModal } from '../media/components/SeerrDiscoverModal.js';
import { SeerrRequestsModal } from '../media/components/SeerrRequestsModal.js';
import { SectionGridModal } from '../media/components/SectionGridModal.js';
import { DeleteMediaConfirmModal } from '../media/components/DeleteMediaConfirmModal.js';

export function MediaPage() {
  const { t } = useTranslation('media');
  const qc = useQueryClient();
  const topRef = useRef<HTMLDivElement>(null);
  const { data: overview, isLoading, error } = useMediaOverview();
  const { downloads: liveDownloads } = useMediaQueueLive(overview?.downloads);
  const mutations = useMediaMutations();

  const { data: requestsData, isLoading: isRequestsLoading } = useQuery({
    queryKey: ['media', 'requests'],
    queryFn: () => fetchSeerrRequestsApi().catch(() => ({ connected: false, requests: [] })),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  const pendingRequestsCount = (requestsData?.requests ?? []).filter((r) => r.status === 1).length;

  const { data: adminSettings } = useQuery({
    queryKey: ['ui-defaults'],
    queryFn: () =>
      api<{
        autoPlayTrailers?: boolean;
        trailerLanguage?: string;
        discoverExcludedKeywords?: string;
        hideCalendar?: boolean;
        hideDownloads?: boolean;
      }>('/ui-defaults'),
    staleTime: 60_000,
  });

  // Navigation and filter state
  const [activeNavPill, setActiveNavPill] = useState<string>('recent');
  const [recentFilter, setRecentFilter] = useState<'all' | 'movie' | 'tv'>('all');

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const map: Record<string, string> = {
      'recent-sec': 'recent',
      'trending-sec': 'trending',
      'popular-sec': 'movies',
      'upcoming-series-sec': 'series',
    };
    const obs = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (visible[0]?.target.id && map[visible[0].target.id]) {
          setActiveNavPill(map[visible[0].target.id]);
        }
      },
      { rootMargin: '-20% 0px -60% 0px', threshold: [0, 0.25, 0.5] },
    );
    for (const id of Object.keys(map)) {
      const el = document.getElementById(id);
      if (el) obs.observe(el);
    }
    return () => obs.disconnect();
  }, [overview]);

  // Modal states
  const [selectedMedia, setSelectedMedia] = useState<MediaItem | null>(null);
  const [selectedDiscover, setSelectedDiscover] = useState<SeerrDiscoverItem | null>(null);
  const [isDownloadsOpen, setIsDownloadsOpen] = useState(false);
  const [isRequestsOpen, setIsRequestsOpen] = useState(false);
  const [busyRequestId, setBusyRequestId] = useState<number | null>(null);
  const [sectionGridData, setSectionGridData] = useState<{
    title: string;
    badge?: string;
    items: UnifiedMediaItem[];
    sectionKey?: string;
  } | null>(null);
  const [deleteTargetItem, setDeleteTargetItem] = useState<MediaItem | null>(null);

  // Toast feedback state
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((current) => (current === msg ? null : current));
    }, 3500);
  };

  const scrollToSection = (id: string, pillKey: string) => {
    setActiveNavPill(pillKey);
    if (pillKey === 'all') {
      if (topRef.current && typeof topRef.current.scrollIntoView === 'function') {
        topRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      const mainEl = document.querySelector('main');
      if (mainEl) {
        if (typeof mainEl.scrollTo === 'function') {
          mainEl.scrollTo({ top: 0, behavior: 'smooth' });
        } else {
          mainEl.scrollTop = 0;
        }
      }
      if (typeof window.scrollTo === 'function') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
      return;
    }
    const el = document.getElementById(id);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const normTitle = (s?: string) =>
    (s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');

  const handleSelectItem = (item: UnifiedMediaItem) => {
    // 1. If it's already a full library MediaItem
    if ('videoSpecs' in item || 'audioSpecs' in item || 'isWatched' in item || 'addedAt' in item) {
      setSelectedMedia(item as MediaItem);
      return;
    }

    const discover = item as SeerrDiscoverItem;
    const cleanTitle = normTitle(discover.title);

    // 2. Check if it matches an item in recentlyAdded (by libraryItemId, tmdbId or normalized title)
    const match = (overview?.recentlyAdded ?? []).find(
      (m) =>
        (discover.libraryItemId && m.id === discover.libraryItemId) ||
        (discover.tmdbId > 0 && m.tmdbId === discover.tmdbId) ||
        (normTitle(m.title) === cleanTitle && (m.year === discover.year || !discover.year || !m.year)) ||
        normTitle(m.title) === cleanTitle
    );

    if (match) {
      setSelectedMedia(match);
      return;
    }

    // 3. If marked as available (either by backend or Seerr status)
    if (discover.status === 'available') {
      const synthesized: MediaItem = {
        id: discover.libraryItemId || `library-${discover.id}`,
        title: discover.title,
        year: discover.year,
        type: discover.type,
        poster: discover.poster,
        rating: discover.rating ?? 0,
        overview: discover.overview,
        trailerKey: discover.trailerKey,
        trailerKeys: discover.trailerKeys,
        isWatched: false,
        specs: {
          resolution: '1080p',
          codec: 'H.264',
          audio: '5.1',
          size: t('page.availableSize'),
        },
        tmdbId: discover.tmdbId,
        seerrUrl: discover.seerrUrl,
      };
      setSelectedMedia(synthesized);
      return;
    }

    // 4. Otherwise, open discover request modal
    setSelectedDiscover(discover);
  };

  const handleCalendarItemSelect = (cal: CalendarItem) => {
    // Open discover/detail view for calendar item without hardcoding trailer
    setSelectedDiscover({
      id: cal.id,
      tmdbId: 0,
      title: cal.title,
      year: parseInt(cal.airDate?.slice(0, 4) || new Date().getFullYear().toString(), 10),
      type: cal.client === 'sonarr' ? 'tv' : 'movie',
      poster: cal.thumb,
      overview: `${cal.title} • ${cal.episodeInfo} (${cal.dayLabel})`,
      status: cal.inLibrary ? 'available' : 'not_requested',
    });
  };

  const handlePlay = (item: MediaItem) => {
    // Open in Jellyfin or Plex directly (internal video player disabled per user request)
    const playUrl =
      item.jellyfinUrl ||
      item.webUrl ||
      (item.mediaSource === 'plex' ? item.plexUrl : null) ||
      overview?.jellyfinUrl ||
      (overview?.plexUrl ? overview.plexUrl : null);
    if (playUrl) {
      window.open(playUrl, '_blank', 'noopener,noreferrer');
    }
  };

  const handleRequest = (item: SeerrDiscoverItem, seasons?: number[] | 'all') => {
    setSelectedDiscover((prev) =>
      prev && (prev.id === item.id || prev.tmdbId === item.tmdbId) ? { ...prev, status: 'requested' } : prev
    );
    setSectionGridData((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((i) =>
              i.id === item.id || ('tmdbId' in i && i.tmdbId === item.tmdbId)
                ? { ...i, status: 'requested' }
                : i
            ),
          }
        : prev
    );
    mutations.requestMutation.mutate(
      { tmdbId: item.tmdbId, mediaType: item.type, seasons, title: item.title },
      {
        onSuccess: () => {
          showToast(
            seasons && seasons !== 'all'
              ? t('page.toast.requestedSeasons', { title: item.title, seasons: Array.isArray(seasons) ? seasons.join(',') : seasons })
              : t('page.toast.requested', { title: item.title }),
          );
          setSelectedDiscover((prev) =>
            prev && (prev.id === item.id || prev.tmdbId === item.tmdbId) ? { ...prev, status: 'requested' } : prev
          );
        },
        onError: () => {
          showToast(t('page.toast.requestFailed', { title: item.title }));
        },
      }
    );
  };

  const handleCancelRequest = (item: SeerrDiscoverItem) => {
    setSelectedDiscover((prev) =>
      prev && (prev.id === item.id || prev.tmdbId === item.tmdbId) ? { ...prev, status: 'not_requested' } : null
    );
    setSectionGridData((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((i) =>
              i.id === item.id || ('tmdbId' in i && i.tmdbId === item.tmdbId)
                ? { ...i, status: 'not_requested' }
                : i
            ),
          }
        : prev
    );
    mutations.cancelRequestMutation.mutate(
      { tmdbId: item.tmdbId, mediaType: item.type, title: item.title },
      {
        onSuccess: () => {
          showToast(t('page.toast.requestCancelled', { title: item.title }));
          setSelectedDiscover(null);
        },
        onError: () => {
          showToast(t('page.toast.cancelFailed', { title: item.title }));
        },
      }
    );
  };

  const handleApproveRequest = async (req: SeerrRequestItem) => {
    setBusyRequestId(req.id);
    try {
      const res = await approveSeerrRequestApi(req.id, req.title);
      if (res.success) {
        showToast(t('requests.approvedToast', { title: req.title }));
        void qc.invalidateQueries({ queryKey: ['media', 'requests'] });
        void qc.invalidateQueries({ queryKey: ['media', 'overview'] });
      } else {
        showToast(t('requests.actionFailed'));
      }
    } catch {
      showToast(t('requests.actionFailed'));
    } finally {
      setBusyRequestId(null);
    }
  };

  const handleDeclineRequest = async (req: SeerrRequestItem) => {
    setBusyRequestId(req.id);
    try {
      const res = await declineSeerrRequestApi(req.id, req.title);
      if (res.success) {
        showToast(t('requests.declinedToast', { title: req.title }));
        void qc.invalidateQueries({ queryKey: ['media', 'requests'] });
        void qc.invalidateQueries({ queryKey: ['media', 'overview'] });
      } else {
        showToast(t('requests.actionFailed'));
      }
    } catch {
      showToast(t('requests.actionFailed'));
    } finally {
      setBusyRequestId(null);
    }
  };

  const handleCancelRequestById = async (req: SeerrRequestItem) => {
    setBusyRequestId(req.id);
    try {
      const res = await cancelSeerrRequestByIdApi(req.id, req.title);
      if (res.success) {
        showToast(t('requests.cancelledToast', { title: req.title }));
        void qc.invalidateQueries({ queryKey: ['media', 'requests'] });
        void qc.invalidateQueries({ queryKey: ['media', 'overview'] });
      } else {
        showToast(t('requests.actionFailed'));
      }
    } catch {
      showToast(t('requests.actionFailed'));
    } finally {
      setBusyRequestId(null);
    }
  };

  const handleToggleWatched = (id: string) => {
    mutations.watchedMutation.mutate(id, {
      onSuccess: ({ isWatched }) => {
        showToast(isWatched ? t('page.toast.markedWatched') : t('page.toast.markedPending'));
        if (selectedMedia?.id === id) {
          setSelectedMedia({ ...selectedMedia, isWatched });
        }
      },
    });
  };

  const handleDelete = (id: string) => {
    const item =
      selectedMedia?.id === id
        ? selectedMedia
        : (overview?.recentlyAdded ?? []).find((m) => m.id === id);
    if (item) {
      setDeleteTargetItem(item);
    }
  };

  const handleConfirmDelete = (options: { deleteFiles: boolean; deleteSeries?: boolean }) => {
    if (!deleteTargetItem) return;
    mutations.deleteLibraryMutation.mutate(
      {
        id: deleteTargetItem.id,
        deleteFiles: options.deleteFiles,
        deleteSeries: options.deleteSeries,
        title: deleteTargetItem.title,
      },
      {
        onSuccess: () => {
          showToast(t('page.toast.deleted', { title: deleteTargetItem.title }));
          setDeleteTargetItem(null);
          if (selectedMedia?.id === deleteTargetItem.id) {
            setSelectedMedia(null);
          }
        },
        onError: () => {
          showToast(t('page.toast.deleteFailed'));
        },
      }
    );
  };

  const downloads = liveDownloads;
  const calendar = overview?.calendar ?? [];
  const cleanuparr = overview?.cleanuparr;

  // Correlate discover items with local library
  const libraryTitles = new Set(
    (overview?.recentlyAdded ?? []).map((m) => normTitle(m.title))
  );
  const libraryTmdbs = new Set(
    (overview?.recentlyAdded ?? []).map((m) => m.tmdbId).filter((id): id is number => typeof id === 'number' && id > 0)
  );

  const withLibraryStatus = (items?: SeerrDiscoverItem[]) =>
    (Array.isArray(items) ? items : []).map((item) => {
      if (item.status === 'requested') {
        return item;
      }
      const cleanTitle = normTitle(item.title);
      const matchRecent = (overview?.recentlyAdded ?? []).find(
        (m) => (item.tmdbId > 0 && m.tmdbId === item.tmdbId) || (cleanTitle && normTitle(m.title) === cleanTitle)
      );

      const inLib =
        item.status === 'available' ||
        (item.tmdbId > 0 && libraryTmdbs.has(item.tmdbId)) ||
        (cleanTitle && libraryTitles.has(cleanTitle));

      if (inLib) {
        return {
          ...item,
          status: 'available' as const,
          libraryItemId: item.libraryItemId || matchRecent?.id,
        };
      }
      return item;
    });

  const excludedKeywords = (adminSettings?.discoverExcludedKeywords || '')
    .toLowerCase()
    .split(/[,\n\r]+/)
    .flatMap((s) => [s.trim(), ...s.trim().split(/\s+/)])
    .filter((s) => s.length >= 2);

  const filterByKeywords = (items?: SeerrDiscoverItem[]) => {
    if (!Array.isArray(items)) return [];
    if (excludedKeywords.length === 0) return items;
    return items.filter((item) => {
      const genresStr = (item.genres || []).join(' ');
      const combined = `${item.title || ''} ${item.overview || ''} ${genresStr}`.toLowerCase();
      return !excludedKeywords.some((kw) => combined.includes(kw));
    });
  };

  const trendingItems = withLibraryStatus(filterByKeywords(overview?.trending));
  const popularItems = withLibraryStatus(filterByKeywords(overview?.popular));
  const upcomingMoviesItems = withLibraryStatus(filterByKeywords(overview?.upcomingMovies));
  const upcomingSeriesItems = withLibraryStatus(filterByKeywords(overview?.upcomingSeries));

  // Filter recently added by subfilter
  const filteredRecent = (overview?.recentlyAdded ?? []).filter((item) => {
    if (recentFilter === 'all') return true;
    return item.type === recentFilter;
  });

  return (
    <div ref={topRef} id="media-top" className="flex flex-col flex-none bg-[var(--bg)] text-[var(--ink)] -mt-2 sm:-mt-6 -mx-4 md:-mx-6">
      {/* Sticky Top Header (translucent + blur) */}
      <header className="sticky top-0 z-40 bg-[var(--bg)]/90 backdrop-blur-md border-b border-[var(--border)] px-3 sm:px-8 py-2.5 flex flex-nowrap items-center justify-between gap-2 sm:gap-3">
        {/* Title & Nav Pills (desktop inline) */}
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => scrollToSection('', 'all')}
            className="flex items-center font-title text-xl sm:text-2xl font-bold tracking-tight text-[var(--ink)] hover:text-cyan-400 transition-colors cursor-pointer select-none text-left"
            title={t('page.scrollTop')}
          >
            <span>{t('page.title')}</span>
          </button>
          <nav className="hidden sm:inline-flex max-w-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden items-center gap-1 bg-[var(--surface-2)] p-1 rounded-full border border-[var(--border)]">
            <button
              type="button"
              className={`px-3 py-1 rounded-full text-xs font-semibold transition-all cursor-pointer ${
                activeNavPill === 'recent'
                  ? 'bg-[var(--selected-bg)] text-[var(--selected-ink)] font-bold shadow-sm'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
              onClick={() => scrollToSection('recent-sec', 'recent')}
            >
              {t('page.nav.added')}
            </button>
            <button
              type="button"
              className={`px-3 py-1 rounded-full text-xs font-semibold transition-all cursor-pointer ${
                activeNavPill === 'trending'
                  ? 'bg-[var(--selected-bg)] text-[var(--selected-ink)] font-bold shadow-sm'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
              onClick={() => scrollToSection('trending-sec', 'trending')}
            >
              {t('page.nav.trending')}
            </button>
            <button
              type="button"
              className={`px-3 py-1 rounded-full text-xs font-semibold transition-all cursor-pointer ${
                activeNavPill === 'movies'
                  ? 'bg-[var(--selected-bg)] text-[var(--selected-ink)] font-bold shadow-sm'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
              onClick={() => scrollToSection('popular-sec', 'movies')}
            >
              {t('page.nav.movies')}
            </button>
            <button
              type="button"
              className={`px-3 py-1 rounded-full text-xs font-semibold transition-all cursor-pointer ${
                activeNavPill === 'series'
                  ? 'bg-[var(--selected-bg)] text-[var(--selected-ink)] font-bold shadow-sm'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
              onClick={() => scrollToSection('upcoming-series-sec', 'series')}
            >
              {t('page.nav.series')}
            </button>
          </nav>
        </div>

        {/* Requests pill + Torrent pill + Omni-search trigger */}
        <div className="flex items-center gap-2 flex-nowrap shrink-0">
          <button
            type="button"
            onClick={() => setIsRequestsOpen(true)}
            title={t('requests.buttonTitle')}
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] hover:bg-[var(--surface-3,var(--surface))] text-xs font-semibold text-[var(--ink)] transition-all cursor-pointer whitespace-nowrap"
          >
            <span className="ms text-[18px] text-cyan-400" aria-hidden="true">inbox</span>
            <span className="hidden sm:inline">{t('requests.button')}</span>
            {pendingRequestsCount > 0 && (
              <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-amber-500 text-black text-[10.5px] font-bold tabular-nums">
                {pendingRequestsCount}
              </span>
            )}
          </button>
          {!(adminSettings?.hideDownloads ?? false) && (
            <DownloadsPill
              downloads={downloads}
              onClick={() => setIsDownloadsOpen(true)}
            />
          )}
          <OmniSearch
            onPlay={handlePlay}
            onRequest={handleRequest}
            onSelectItem={handleSelectItem}
          />
        </div>
      </header>

      {/* Mobile non-sticky section jump pills (keeps sticky header 1 clean row while scrolling) */}
      <nav className="sm:hidden flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden px-3 pt-2.5 pb-0.5">
        {[
          { id: 'recent-sec', key: 'recent', label: t('page.nav.added') },
          { id: 'trending-sec', key: 'trending', label: t('page.nav.trending') },
          { id: 'popular-sec', key: 'movies', label: t('page.nav.movies') },
          { id: 'upcoming-series-sec', key: 'series', label: t('page.nav.series') },
        ].map((p) => (
          <button
            key={p.key}
            type="button"
            className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-semibold border transition-all ${
              activeNavPill === p.key
                ? 'bg-[var(--selected-bg)] text-[var(--selected-ink)] border-transparent font-bold shadow-sm'
                : 'bg-[var(--surface-2)] border-[var(--border)] text-[var(--muted)]'
            }`}
            onClick={() => scrollToSection(p.id, p.key)}
          >
            {p.label}
          </button>
        ))}
      </nav>

      {/* Main Content Area */}
      <div className="flex-1 p-3 sm:p-8 flex flex-col gap-6 sm:gap-10 w-full mx-auto">
        {/* Loading / Error States */}
        {isLoading && (
          <div className="flex items-center justify-center p-12 text-sm text-[var(--ink-muted)]">
            <span className="material-symbols-rounded animate-spin mr-2">progress_activity</span>
            {t('page.loading')}
          </div>
        )}
        {error && (
          <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-sm">
            {t('page.syncError')}
          </div>
        )}

        {/* 1. HORIZONTAL RELEASE CALENDAR (MATCHING OTHER SECTIONS) */}
        {!(adminSettings?.hideCalendar ?? false) && (
          <ReleaseCalendarWidget
            calendar={calendar}
            onSelectItem={handleCalendarItemSelect}
            layout="horizontal"
          />
        )}

        {/* 2. RECENTLY ADDED (MOVIES / SERIES SUBFILTER) */}
        <section id="recent-sec" className="flex flex-col gap-4 bg-transparent border-0 p-0">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div className="flex items-center gap-3 flex-wrap">
              <h2 className="text-base font-bold text-[var(--ink)] tracking-tight">
                {t('page.recent.title')}
              </h2>
              <div className="inline-flex items-center gap-1 bg-[var(--surface-2)] p-0.5 rounded-full border border-[var(--border)] text-[11px]">
                <button
                  type="button"
                  className={`px-2.5 py-0.5 rounded-full font-medium transition-all cursor-pointer ${
                    recentFilter === 'all'
                      ? 'bg-[var(--selected-bg)] text-[var(--selected-ink)] font-bold'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                  onClick={() => setRecentFilter('all')}
                >
                  {t('page.recent.all')}
                </button>
                <button
                  type="button"
                  className={`px-2.5 py-0.5 rounded-full font-medium transition-all cursor-pointer ${
                    recentFilter === 'movie'
                      ? 'bg-[var(--selected-bg)] text-[var(--selected-ink)] font-bold'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                  onClick={() => setRecentFilter('movie')}
                >
                  {t('page.recent.movies')}
                </button>
                <button
                  type="button"
                  className={`px-2.5 py-0.5 rounded-full font-medium transition-all cursor-pointer ${
                    recentFilter === 'tv'
                      ? 'bg-[var(--selected-bg)] text-[var(--selected-ink)] font-bold'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                  onClick={() => setRecentFilter('tv')}
                >
                  {t('page.recent.series')}
                </button>
              </div>
            </div>
          </div>
          <MediaSection
            title=""
            items={filteredRecent}
            onSelectItem={handleSelectItem}
          />
        </section>

        {/* 3. TRENDING (SEERR / TMDB) */}
        {trendingItems.length > 0 && (
          <MediaSection
            id="trending-sec"
            title={t('page.sections.trending.title')}
            badge={t('page.sections.trending.badge')}
            items={trendingItems}
            onSelectItem={handleSelectItem}
            onRequest={handleRequest}
            onViewAll={() =>
              setSectionGridData({
                title: t('page.sections.trending.gridTitle'),
                badge: t('page.sections.trending.badge'),
                items: trendingItems,
                sectionKey: 'trending',
              })
            }
          />
        )}

        {/* 4. POPULAR (SEERR / TMDB) */}
        {popularItems.length > 0 && (
          <MediaSection
            id="popular-sec"
            title={t('page.sections.popular.title')}
            badge={t('page.sections.popular.badge')}
            items={popularItems}
            onSelectItem={handleSelectItem}
            onRequest={handleRequest}
            onViewAll={() =>
              setSectionGridData({
                title: t('page.sections.popular.gridTitle'),
                badge: t('page.sections.popular.badge'),
                items: popularItems,
                sectionKey: 'popular',
              })
            }
          />
        )}

        {/* 5. UPCOMING MOVIES */}
        {upcomingMoviesItems.length > 0 && (
          <MediaSection
            id="upcoming-sec"
            title={t('page.sections.upcomingMovies.title')}
            badge={t('page.sections.upcomingMovies.badge')}
            items={upcomingMoviesItems}
            onSelectItem={handleSelectItem}
            onRequest={handleRequest}
            onViewAll={() =>
              setSectionGridData({
                title: t('page.sections.upcomingMovies.gridTitle'),
                badge: t('page.sections.upcomingMovies.badge'),
                items: upcomingMoviesItems,
                sectionKey: 'upcoming-movies',
              })
            }
          />
        )}

        {/* 6. UPCOMING SERIES */}
        {upcomingSeriesItems.length > 0 && (
          <MediaSection
            id="upcoming-series-sec"
            title={t('page.sections.upcomingSeries.title')}
            badge={t('page.sections.upcomingSeries.badge')}
            items={upcomingSeriesItems}
            onSelectItem={handleSelectItem}
            onRequest={handleRequest}
            onViewAll={() =>
              setSectionGridData({
                title: t('page.sections.upcomingSeries.gridTitle'),
                badge: t('page.sections.upcomingSeries.badge'),
                items: upcomingSeriesItems,
                sectionKey: 'upcoming-series',
              })
            }
          />
        )}
      </div>

      {/* Floating Feedback Toast */}
      {toastMessage && (
        <div
          role="status"
          className="fixed bottom-24 md:bottom-6 right-4 md:right-6 z-[10010] flex items-center gap-2.5 bg-surface border border-border text-ink px-4 py-2.5 rounded-xl shadow-2xl text-xs font-medium animate-in fade-in slide-in-from-bottom-2 duration-200"
        >
          <span className="material-symbols-rounded text-[var(--accent)] text-base">info</span>
          <span>{toastMessage}</span>
        </div>
      )}

      {/* MODAL: LIBRARY TITLE DETAIL */}
      {selectedMedia && (
        <MediaDetailModal
          item={selectedMedia}
          onPlay={handlePlay}
          onToggleWatched={handleToggleWatched}
          onDelete={handleDelete}
          onClose={() => setSelectedMedia(null)}
          autoPlayTrailers={adminSettings?.autoPlayTrailers ?? false}
          seerrBaseUrl={overview?.seerrUrl}
        />
      )}

      {/* MODAL: SEERR DISCOVER DETAIL */}
      {selectedDiscover && (
        <SeerrDiscoverModal
          item={selectedDiscover}
          onRequest={handleRequest}
          onCancelRequest={handleCancelRequest}
          onClose={() => setSelectedDiscover(null)}
          autoPlayTrailers={adminSettings?.autoPlayTrailers ?? false}
          seerrBaseUrl={overview?.seerrUrl}
        />
      )}

      {/* MODAL: BUILT-IN PLAYER (Disabled: plays directly in Jellyfin) */}

      {/* MODAL: VIEW ALL IN SECTION GRID */}
      {sectionGridData && (
        <SectionGridModal
          title={sectionGridData.title}
          badge={sectionGridData.badge}
          items={sectionGridData.items}
          sectionKey={sectionGridData.sectionKey}
          onSelectItem={(item) => {
            handleSelectItem(item);
          }}
          onRequest={handleRequest}
          onClose={() => setSectionGridData(null)}
        />
      )}

      {/* MODAL: LIBRARY DELETE CONFIRMATION */}
      {deleteTargetItem && (
        <DeleteMediaConfirmModal
          item={deleteTargetItem}
          isDeleting={mutations.deleteLibraryMutation.isPending}
          onConfirm={handleConfirmDelete}
          onCancel={() => setDeleteTargetItem(null)}
        />
      )}

      {/* MODAL: CLEANUPARR */}
      {isDownloadsOpen && (
        <DownloadsDialog
          downloads={downloads}
          cleanuparr={cleanuparr}
          onClose={() => setIsDownloadsOpen(false)}
        />
      )}

      {/* MODAL: SEERR REQUESTS */}
      {isRequestsOpen && (
        <SeerrRequestsModal
          connected={Boolean(requestsData?.connected || overview?.seerrUrl)}
          requests={requestsData?.requests ?? []}
          isLoading={isRequestsLoading}
          busyId={busyRequestId}
          onApprove={handleApproveRequest}
          onDecline={handleDeclineRequest}
          onCancel={handleCancelRequestById}
          onClose={() => setIsRequestsOpen(false)}
        />
      )}
    </div>
  );
}
