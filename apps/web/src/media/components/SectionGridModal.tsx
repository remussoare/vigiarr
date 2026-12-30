import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { SeerrDiscoverItem } from '@vigiarr/shared';
import type { UnifiedMediaItem } from './MediaCard.js';
import { MediaCard } from './MediaCard.js';
import { fetchDiscoverSectionApi } from '../api.js';

interface SectionGridModalProps {
  title: string;
  badge?: string;
  items: UnifiedMediaItem[];
  sectionKey?: string;
  onSelectItem: (item: UnifiedMediaItem) => void;
  onRequest?: (item: SeerrDiscoverItem) => void;
  onClose: () => void;
}

export function SectionGridModal({
  title,
  badge,
  items: initialItems,
  sectionKey,
  onSelectItem,
  onRequest,
  onClose,
}: SectionGridModalProps) {
  const { t } = useTranslation('media');
  const [allItems, setAllItems] = useState<UnifiedMediaItem[]>(initialItems);
  const [page, setPage] = useState(1);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [filterQuery, setFilterQuery] = useState('');
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const loadingRef = useRef(false);

  // Merge updates from parent (e.g. requested status) without wiping extra loaded pages
  useEffect(() => {
    setAllItems((prev) => {
      if (prev.length <= initialItems.length) return initialItems;
      const byId = new Map(initialItems.map((i) => [i.id, i]));
      const merged = prev.map((i) => byId.get(i.id) ?? i);
      const seen = new Set(merged.map((i) => i.id));
      const added = initialItems.filter((i) => !seen.has(i.id));
      return added.length > 0 ? [...added, ...merged] : merged;
    });
  }, [initialItems]);

  const handleLoadMore = useCallback(async () => {
    if (!sectionKey || loadingRef.current || !hasMore) return;
    loadingRef.current = true;
    setIsLoadingMore(true);
    try {
      const nextPage = page + 1;
      const nextItems = await fetchDiscoverSectionApi(sectionKey, nextPage);
      if (nextItems.length === 0) {
        setHasMore(false);
      } else {
        setAllItems((prev) => {
          const existingIds = new Set(prev.map((i) => i.id));
          const fresh = nextItems.filter((i) => !existingIds.has(i.id));
          if (fresh.length === 0) setHasMore(false);
          return [...prev, ...fresh];
        });
        setPage(nextPage);
      }
    } catch {
      setHasMore(false);
    } finally {
      loadingRef.current = false;
      setIsLoadingMore(false);
    }
  }, [sectionKey, hasMore, page]);

  // Auto-load next page when scrolling near the bottom of the modal
  useEffect(() => {
    if (!sectionKey || !hasMore || filterQuery || isLoadingMore) return;
    const root = scrollContainerRef.current;
    const sentinel = sentinelRef.current;
    if (!root || !sentinel || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          void handleLoadMore();
        }
      },
      { root, rootMargin: '240px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [sectionKey, hasMore, filterQuery, isLoadingMore, handleLoadMore]);

  const filteredItems = allItems.filter((item) => {
    if (!filterQuery.trim()) return true;
    const q = filterQuery.toLowerCase();
    return (
      (item.title && item.title.toLowerCase().includes(q)) ||
      (item.year && item.year.toString().includes(q)) ||
      ('overview' in item && item.overview && item.overview.toLowerCase().includes(q))
    );
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const modalContent = (
    <div
      className="fixed inset-0 z-[9998] flex items-center justify-center p-4 bg-black/75 backdrop-blur-md animate-in fade-in duration-200"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="relative w-full max-w-5xl bg-surface text-ink border border-border rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-4 p-5 border-b border-border bg-surface-2">
          <div className="flex items-center gap-3">
            <h2 className="text-xl font-bold text-ink flex items-center gap-2">
              {title}
            </h2>
            {badge && (
              <span className="font-mono text-xs font-bold px-2.5 py-0.5 rounded-full bg-cyan-500/10 text-cyan-500 border border-cyan-500/25">
                {badge}
              </span>
            )}
            <span className="text-xs text-muted font-medium">
              ({t('grid.titles', { count: filteredItems.length })})
            </span>
          </div>

          <div className="flex items-center gap-3">
            {/* Filter Input */}
            <div className="relative w-56 sm:w-64">
              <span className="material-symbols-rounded absolute left-3 top-2.5 text-muted text-sm">
                search
              </span>
              <input
                type="text"
                placeholder={t('grid.filterPlaceholder')}
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                className="w-full bg-surface border border-border rounded-full pl-9 pr-8 py-1.5 text-xs text-ink placeholder:text-muted focus:outline-none focus:border-[var(--accent)]"
              />
              {filterQuery && (
                <button
                  type="button"
                  onClick={() => setFilterQuery('')}
                  className="absolute right-2.5 top-2.5 text-muted hover:text-ink text-xs cursor-pointer"
                >
                  <span className="material-symbols-rounded text-sm">cancel</span>
                </button>
              )}
            </div>

            {/* Close Button */}
            <button
              type="button"
              className="w-8 h-8 rounded-full bg-surface hover:bg-surface-3 text-muted hover:text-ink flex items-center justify-center border border-border transition-all cursor-pointer"
              onClick={onClose}
              title={t('close')}
            >
              <span className="material-symbols-rounded text-base">close</span>
            </button>
          </div>
        </div>

        {/* Grid Content */}
        <div ref={scrollContainerRef} className="p-5 overflow-y-auto flex-1">
          {filteredItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-muted gap-2">
              <span className="material-symbols-rounded text-4xl text-muted">search_off</span>
              <p className="text-sm font-medium">{t('grid.noMatch')}</p>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
                {filteredItems.map((item) => (
                  <MediaCard
                    key={item.id}
                    item={item}
                    onRequest={(reqItem) => {
                      onRequest?.(reqItem);
                      setAllItems((prev) =>
                        prev.map((i) =>
                          i.id === reqItem.id || ('tmdbId' in i && i.tmdbId === reqItem.tmdbId)
                            ? { ...i, status: 'requested' }
                            : i
                        )
                      );
                    }}
                    onClick={(selected) => {
                      onSelectItem(selected);
                    }}
                  />
                ))}
              </div>

              {sectionKey && hasMore && !filterQuery && (
                <div ref={sentinelRef} className="flex justify-center mt-6 py-2">
                  <button
                    type="button"
                    onClick={() => void handleLoadMore()}
                    disabled={isLoadingMore}
                    className="px-5 py-2.5 rounded-xl bg-surface-2 hover:bg-surface-3 border border-border text-xs font-bold text-ink flex items-center gap-2 transition-all shadow-md hover:scale-[1.02] cursor-pointer disabled:opacity-50"
                  >
                    {isLoadingMore ? (
                      <>
                        <span className="material-symbols-rounded animate-spin text-sm">progress_activity</span>
                        <span>{t('grid.loadingMore')}</span>
                      </>
                    ) : (
                      <>
                        <span className="material-symbols-rounded text-sm">expand_more</span>
                        <span>{t('grid.loadMore')}</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
