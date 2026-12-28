import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type { MediaItem } from '@vigiarr/shared';

interface RecentMediaVerticalProps {
  items: MediaItem[];
  limit?: number;
  onSelectItem: (item: MediaItem) => void;
}

/** Vertical card of recently added movies and series for the side column of Home. */
export function RecentMediaVertical({ items, limit = 4, onSelectItem }: RecentMediaVerticalProps) {
  const { t } = useTranslation('home');
  const navigate = useNavigate();
  const [filter, setFilter] = useState<'all' | 'movie' | 'tv'>('all');

  const filtered = items.filter((x) => {
    if (filter === 'movie') return x.type === 'movie';
    if (filter === 'tv') return x.type === 'tv';
    return true;
  });

  const displayed = filtered.slice(0, limit);

  return (
    <section className="c-sum-card c-media-vert-card" aria-label={t('media.recentAria')}>
      {/* Header */}
      <div className="c-sum-hd">
        <button
          type="button"
          className="c-sum-title"
          onClick={() => navigate('/multimedia')}
          title={t('media.libraryTitle')}
        >
          <span className="ms c-sum-icon" aria-hidden="true">movie</span>
          <b>{t('media.recent')}</b>
          <span className="ms c-sum-arrow" aria-hidden="true">chevron_right</span>
        </button>
      </div>

      <div className="c-sum-body">
        {items.length === 0 ? (
          <div className="c-sum-empty">
            <span className="c-sum-empty-text">{t('media.emptyVertical')}</span>
          </div>
        ) : (
          <>
            {/* Compact quick filter */}
            <div className="c-media-vert-filter">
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

            {/* Vertical list of new items */}
            <ul className="c-media-vert-list">
              {displayed.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="c-media-vert-item"
                    onClick={() => onSelectItem(item)}
                    title={t('media.details', { title: item.title })}
                  >
                    {/* Cover */}
                    <div className="c-media-vert-poster">
                      {item.poster ? (
                        <img
                          src={item.poster}
                          alt=""
                          className="c-media-vert-img"
                          loading="lazy"
                          onError={(e) => {
                            (e.currentTarget as HTMLElement).style.display = 'none';
                          }}
                        />
                      ) : null}
                      <span className="ms c-media-vert-fallback" aria-hidden="true">movie</span>
                    </div>

                    {/* Information */}
                    <div className="c-media-vert-info">
                      <b className="c-media-vert-title truncate">{item.title}</b>
                      <div className="c-media-vert-meta">
                        <span className={`c-media-vert-type ${item.type}`}>
                          {item.type === 'movie' ? t('media.typeMovie') : t('media.typeSeries')}
                        </span>
                        {item.year && <span className="c-media-vert-sub">{item.year}</span>}
                        {item.rating != null && item.rating > 0 && (
                          <span className="c-media-vert-rating">
                            ★ {item.rating.toFixed(1)}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}
