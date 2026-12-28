import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { MediaItem } from '@vigiarr/shared';

interface RecentMediaUnderCamsProps {
  items: MediaItem[];
  limit?: number;
  onSelectItem: (item: MediaItem) => void;
}

/** Compact card of recently added movies and series placed below the cameras. */
export function RecentMediaUnderCams({ items, limit = 4, onSelectItem }: RecentMediaUnderCamsProps) {
  const { t } = useTranslation('home');
  const [filter, setFilter] = useState<'all' | 'movie' | 'tv'>('all');

  const filtered = items
    .filter((x) => {
      if (filter === 'movie') return x.type === 'movie';
      if (filter === 'tv') return x.type === 'tv';
      return true;
    })
    .slice(0, limit);

  return (
    <section className="c-sum-card c-media-cams-card" aria-label={t('media.recentAria')}>
      {/* Header with link and built-in filter */}
      <div className="c-sum-hd">
        <Link to="/multimedia" className="c-sum-title" title={t('media.libraryTitle')}>
          <span className="ms c-sum-icon" aria-hidden="true">movie</span>
          <b>{t('media.recent')}</b>
          <span className="ms c-sum-arrow" aria-hidden="true">chevron_right</span>
        </Link>

        {items.length > 0 && (
          <div className="c-media-cams-filter">
            <button
              type="button"
              className={`c-media-filter-btn ${filter === 'all' ? 'active' : ''}`}
              onClick={() => setFilter('all')}
            >
              {t('media.all', { count: items.length })}
            </button>
            <button
              type="button"
              className={`c-media-filter-btn ${filter === 'movie' ? 'active' : ''}`}
              onClick={() => setFilter('movie')}
            >
              {t('media.movies')}
            </button>
            <button
              type="button"
              className={`c-media-filter-btn ${filter === 'tv' ? 'active' : ''}`}
              onClick={() => setFilter('tv')}
            >
              {t('media.series')}
            </button>
          </div>
        )}
      </div>

      {/* Row of compact posters with adjusted height */}
      <div className="c-media-cams-body">
        {filtered.length === 0 ? (
          <div className="c-sum-empty">
            <span className="c-sum-empty-text">{t('media.emptyCategory')}</span>
          </div>
        ) : (
          <div className="c-media-cams-row">
            {filtered.map((item) => (
              <button
                key={item.id}
                type="button"
                className="c-media-cams-item"
                onClick={() => onSelectItem(item)}
                title={`${item.title} (${item.year ?? ''})`}
              >
                <div className="c-media-cams-poster">
                  {item.poster ? (
                    <img
                      src={item.poster}
                      alt=""
                      className="c-media-cams-img"
                      loading="lazy"
                      onError={(e) => {
                        (e.currentTarget as HTMLElement).style.display = 'none';
                      }}
                    />
                  ) : null}
                  <span className="ms c-media-cams-fallback" aria-hidden="true">movie</span>
                  {item.rating != null && item.rating > 0 && (
                    <span className="c-media-cams-badge">★ {item.rating.toFixed(1)}</span>
                  )}
                </div>
                <b className="c-media-cams-title truncate">{item.title}</b>
                <span className="c-media-cams-sub truncate">
                  {item.year ? `${item.year} · ` : ''}{item.type === 'movie' ? t('media.typeMovie') : t('media.typeSeries')}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
