import { useTranslation } from 'react-i18next';
import type { MediaItem, SeerrDiscoverItem } from '@vigiarr/shared';
import { useFormat } from '../../i18n/useFormat';

export type UnifiedMediaItem = MediaItem | SeerrDiscoverItem;

interface MediaCardProps {
  item: UnifiedMediaItem;
  onClick: (item: UnifiedMediaItem) => void;
  onRequest?: (item: SeerrDiscoverItem) => void;
}

export function MediaCard({ item, onClick, onRequest }: MediaCardProps) {
  const { t } = useTranslation('media');
  const fmt = useFormat();
  const isMediaItem = 'rating' in item;
  const rating = isMediaItem ? (item as MediaItem).rating : (item as SeerrDiscoverItem).rating;
  const isWatched = (item as MediaItem).isWatched;
  const episodesCount = (item as MediaItem).episodesCount;
  const status = 'status' in item ? (item as SeerrDiscoverItem).status : undefined;
  const addedLabel = 'addedLabel' in item ? (item as MediaItem).addedLabel : undefined;
  const releaseLabel = 'releaseLabel' in item ? (item as SeerrDiscoverItem).releaseLabel : undefined;
  const released = 'released' in item ? (item as SeerrDiscoverItem).released === true : false;

  return (
    <div
      role="button"
      tabIndex={0}
      className="flex flex-col gap-1 cursor-pointer group select-none focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2 rounded-[10px]"
      onClick={() => onClick(item)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick(item);
        }
      }}
    >
      {/* Poster Box */}
      <div className="relative aspect-[2/3] rounded-[10px] overflow-hidden bg-neutral-900 shadow-md transition-all duration-200 group-hover:-translate-y-1 group-hover:scale-[1.02] group-hover:shadow-2xl">
        {/* Poster Image */}
        {item.poster ? (
          <img
            src={item.poster}
            alt={item.title}
            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
            loading="lazy"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center bg-neutral-800 text-neutral-600">
            <span className="material-symbols-rounded text-3xl">movie</span>
          </div>
        )}

        {/* Type Pill (Top Left) */}
        <span
          className={`absolute top-2 left-2 px-2 py-0.5 rounded-full text-[9.5px] font-extrabold uppercase tracking-wider z-10 text-white shadow-sm ${
            item.type === 'movie' ? 'bg-blue-600' : 'bg-purple-600'
          }`}
        >
          {item.type === 'movie' ? t('card.type.movie') : t('card.type.series')}
        </span>

        {/* Status: Requested Badge (Top Right) */}
        {status === 'requested' && (
          <div
            className="absolute top-2 right-2 px-2 py-0.5 rounded-full bg-amber-500 text-neutral-950 font-black text-[9.5px] uppercase tracking-wider flex items-center gap-1 z-10 shadow-lg border border-amber-300"
            title={t('card.requested.title')}
          >
            <span className="material-symbols-rounded text-xs leading-none">pending</span>
            <span>{t('card.requested.label')}</span>
          </div>
        )}

        {/* Status: Available in Library Badge (Top Right, if not requested) */}
        {status === 'available' && (
          <div
            className="absolute top-2 right-2 px-2 py-0.5 rounded-full bg-emerald-600 text-white font-black text-[9.5px] uppercase tracking-wider flex items-center gap-1 z-10 shadow-lg border border-emerald-400/40"
            title={t('card.available.title')}
          >
            <span className="material-symbols-rounded text-xs leading-none">check_circle</span>
            <span>{t('card.available.label')}</span>
          </div>
        )}

        {/* Watched Badge (Top Right, for library items without explicit status) */}
        {!status && isWatched && (
          <div
            className="absolute top-2 right-2 px-2 py-0.5 rounded-full bg-emerald-600 text-white font-black text-[9.5px] uppercase tracking-wider flex items-center gap-1 z-10 shadow-md border border-white/30"
            title={t('card.watched')}
          >
            <span className="material-symbols-rounded text-xs leading-none">check</span>
            <span>{t('card.watched')}</span>
          </div>
        )}

        {/* Episodes Count Badge for Series (Top Right, when not watched and no status) */}
        {!status && !isWatched && typeof episodesCount === 'number' && episodesCount > 0 && (
          <div
            className="absolute top-2 right-2 min-w-[24px] h-6 px-1.5 rounded-full bg-white text-neutral-900 font-extrabold text-[11px] flex items-center justify-center z-10 shadow-md border-2 border-white/80"
            title={t('card.episodes', { count: episodesCount })}
          >
            +{episodesCount}
          </div>
        )}

        {/* Rating Badge (Bottom Right) */}
        {typeof rating === 'number' && (
          <div className="absolute bottom-2 right-2 bg-black/75 backdrop-blur-md px-1.5 py-0.5 rounded text-[11px] font-bold text-amber-400 border border-white/10 flex items-center gap-0.5 z-10">
            ★ {fmt.number(rating, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
          </div>
        )}

        {/* Quick Request Button on Hover (desktop) for discover items */}
        {onRequest && status === 'not_requested' && (
          <div className="hidden md:flex absolute inset-x-0 bottom-0 p-2 bg-gradient-to-t from-black/95 via-black/75 to-transparent opacity-0 group-hover:opacity-100 transition-opacity items-center justify-center z-20 pointer-events-none">
            <button
              type="button"
              className="pointer-events-auto w-full py-1.5 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs shadow-lg flex items-center justify-center gap-1.5 transition-transform active:scale-95"
              onClick={(e) => {
                e.stopPropagation();
                onRequest(item as SeerrDiscoverItem);
              }}
            >
              <span className="material-symbols-rounded text-sm">download</span>
              <span>{t('card.request')}</span>
            </button>
          </div>
        )}
      </div>

      {/* Info: Title & Subtitle */}
      <div className="flex flex-col gap-0.5 px-0.5">
        <span className="text-xs font-bold text-[var(--ink)] truncate group-hover:text-cyan-400 transition-colors" title={item.title}>
          {item.title}
        </span>
        <div className="flex items-center justify-between gap-1.5 min-w-0 text-[11px] text-[var(--muted)] font-medium">
          <span className="shrink-0">{item.year || ''}</span>
          {addedLabel ? (
            <span className="text-emerald-500 font-semibold text-[10px] min-w-0 truncate text-right" title={addedLabel}>
              {addedLabel}
            </span>
          ) : releaseLabel ? (
            <span
              className={`text-[10px] min-w-0 truncate text-right font-medium ${
                released ? 'text-[var(--muted)]' : 'text-amber-500 font-semibold'
              }`}
              title={releaseLabel}
            >
              {releaseLabel}
            </span>
          ) : null}
        </div>
      </div>
      {/* Mobile always-visible Request button (no hover on touchscreens) */}
      {onRequest && status === 'not_requested' && (
        <button
          type="button"
          className="md:hidden mt-0.5 w-full py-1.5 px-2 rounded-lg bg-indigo-600 active:bg-indigo-500 text-white font-bold text-[11px] flex items-center justify-center gap-1 shadow-sm"
          onClick={(e) => {
            e.stopPropagation();
            onRequest(item as SeerrDiscoverItem);
          }}
        >
          <span className="material-symbols-rounded text-[14px]">download</span>
          <span>{t('card.request')}</span>
        </button>
      )}
    </div>
  );
}
