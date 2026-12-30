import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { CalendarItem } from '@vigiarr/shared';

interface FullCalendarModalProps {
  calendar: CalendarItem[];
  onSelectItem: (item: CalendarItem) => void;
  onClose: () => void;
}

function getCalendarStatus(item: CalendarItem): { labelKey: string; className: string } {
  if (item.inLibrary) {
    return {
      labelKey: 'calendar.status.inLibrary',
      className: 'bg-emerald-500/15 text-emerald-500 border border-emerald-500/25',
    };
  }
  const airTime = new Date(item.airDate).getTime();
  const todayStart = new Date().setHours(0, 0, 0, 0);
  const isPast = !isNaN(airTime) && airTime < todayStart;
  if (isPast) {
    return {
      labelKey: 'calendar.status.aired',
      className: 'bg-amber-500/15 text-amber-500 border border-amber-500/25',
    };
  }
  return {
    labelKey: 'calendar.status.upcoming',
    className: 'bg-cyan-500/15 text-cyan-500 border border-cyan-500/25',
  };
}

export function FullCalendarModal({
  calendar,
  onSelectItem,
  onClose,
}: FullCalendarModalProps) {
  const { t } = useTranslation('media');
  const [filter, setFilter] = useState<'all' | 'library' | 'upcoming' | 'past'>('all');
  const [searchTerm, setSearchTerm] = useState('');

  const todayStart = new Date().setHours(0, 0, 0, 0);
  const pastItems = calendar.filter((c) => {
    const t = new Date(c.airDate).getTime();
    return !isNaN(t) && t < todayStart;
  });

  const filtered = calendar.filter((item) => {
    if (filter === 'library' && !item.inLibrary) return false;
    if (filter === 'upcoming' && item.inLibrary) return false;
    if (filter === 'past') {
      const airTime = new Date(item.airDate).getTime();
      if (isNaN(airTime) || airTime >= todayStart) return false;
    }
    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase().trim();
      return (
        (item.title && item.title.toLowerCase().includes(q)) ||
        (item.episodeInfo && item.episodeInfo.toLowerCase().includes(q)) ||
        (item.dayLabel && item.dayLabel.toLowerCase().includes(q))
      );
    }
    return true;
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
        aria-label={t('calendar.fullTitle')}
        className="relative w-full max-w-3xl bg-surface text-ink border border-border rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh]"
      >
        {/* Header */}
        <div className="p-5 border-b border-border flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <span className="material-symbols-rounded text-indigo-500 text-xl">calendar_month</span>
            <div>
              <h2 className="text-base font-bold text-ink leading-tight">
                {t('calendar.fullTitle')}
              </h2>
              <span className="text-xs text-muted font-mono">
                {t('calendar.fullCount', { count: calendar.length })}
              </span>
            </div>
          </div>

          <button
            type="button"
            className="w-8 h-8 rounded-full bg-surface-2 hover:bg-surface-3 text-muted hover:text-ink flex items-center justify-center border border-border transition-all cursor-pointer"
            onClick={onClose}
            title={t('close')}
          >
            <span className="material-symbols-rounded text-base">close</span>
          </button>
        </div>

        {/* Filter bar & search */}
        <div className="px-5 py-3 border-b border-border bg-surface-2 flex flex-wrap items-center justify-between gap-3">
          {/* Subfilters */}
          <div className="inline-flex items-center gap-1 bg-surface p-0.5 rounded-full border border-border text-xs">
            <button
              type="button"
              className={`px-3 py-1 rounded-full font-medium transition-all cursor-pointer ${
                filter === 'all'
                  ? 'bg-selected-bg text-selected-ink font-bold'
                  : 'text-muted hover:text-ink'
              }`}
              onClick={() => setFilter('all')}
            >
              {t('calendar.filter.all', { count: calendar.length })}
            </button>
            <button
              type="button"
              className={`px-3 py-1 rounded-full font-medium transition-all cursor-pointer ${
                filter === 'library'
                  ? 'bg-selected-bg text-selected-ink font-bold'
                  : 'text-muted hover:text-ink'
              }`}
              onClick={() => setFilter('library')}
            >
              {t('calendar.filter.library', { count: calendar.filter((c) => c.inLibrary).length })}
            </button>
            <button
              type="button"
              className={`px-3 py-1 rounded-full font-medium transition-all cursor-pointer ${
                filter === 'upcoming'
                  ? 'bg-selected-bg text-selected-ink font-bold'
                  : 'text-muted hover:text-ink'
              }`}
              onClick={() => setFilter('upcoming')}
            >
              {t('calendar.filter.upcoming', { count: calendar.filter((c) => !c.inLibrary).length })}
            </button>
            {pastItems.length > 0 && (
              <button
                type="button"
                className={`px-3 py-1 rounded-full font-medium transition-all cursor-pointer ${
                  filter === 'past'
                    ? 'bg-selected-bg text-selected-ink font-bold'
                    : 'text-muted hover:text-ink'
                }`}
                onClick={() => setFilter('past')}
              >
                {t('calendar.filter.past', { count: pastItems.length })}
              </button>
            )}
          </div>

          {/* Search Input */}
          <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
            <span className="material-symbols-rounded absolute left-2.5 top-1/2 -translate-y-1/2 text-muted text-base">
              search
            </span>
            <input
              type="text"
              placeholder={t('calendar.searchPlaceholder')}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full bg-surface border border-border rounded-full pl-8 pr-3 py-1 text-xs text-ink placeholder:text-muted outline-none focus:border-[var(--accent)] transition-colors"
            />
          </div>
        </div>

        {/* Scrollable List */}
        <div className="p-4 overflow-y-auto flex flex-col gap-1.5 flex-1 divide-y divide-[var(--border)]">
          {filtered.length === 0 ? (
            <div className="py-12 text-center text-xs text-muted flex flex-col items-center gap-2">
              <span className="material-symbols-rounded text-3xl text-muted">event_busy</span>
              <span>{t('calendar.noResults')}</span>
            </div>
          ) : (
            filtered.map((item) => {
              const isToday = item.isToday === true;
              return (
                <div
                  key={item.id}
                  className="pt-1.5 first:pt-0 bg-transparent hover:bg-surface-2 rounded-lg p-2.5 flex items-center gap-3 transition-all cursor-pointer group"
                  onClick={() => {
                    onSelectItem(item);
                    onClose();
                  }}
                >
                  {/* Day Badge */}
                  <span
                    className={`text-[10.5px] font-extrabold uppercase px-2 py-1 rounded whitespace-nowrap flex-shrink-0 font-mono ${
                      isToday
                        ? 'bg-emerald-500/20 text-emerald-500 border border-emerald-500/30'
                        : 'bg-surface-2 text-muted border border-border'
                    }`}
                  >
                    {item.dayLabel}
                  </span>

                  {/* Thumbnail */}
                  {item.thumb ? (
                    <img
                      src={item.thumb}
                      alt={item.title}
                      className="w-8 h-11 rounded object-cover flex-shrink-0 bg-black/40"
                    />
                  ) : (
                    <div className="w-8 h-11 rounded bg-surface-2 border border-border flex items-center justify-center flex-shrink-0">
                      <span className="material-symbols-rounded text-sm text-muted">movie</span>
                    </div>
                  )}

                  {/* Title & Episode info */}
                  <div className="flex-1 min-w-0 flex flex-col gap-0.5">
                    <span className="text-xs font-bold text-ink truncate group-hover:text-[var(--accent)] transition-colors">
                      {item.title}
                    </span>
                    <span className="text-[11px] text-muted truncate">{item.episodeInfo}</span>
                  </div>

                  {/* Library / Air Status Chip */}
                  {(() => {
                    const status = getCalendarStatus(item);
                    return (
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded whitespace-nowrap flex-shrink-0 ${status.className}`}
                      >
                        {t(status.labelKey)}
                      </span>
                    );
                  })()}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
