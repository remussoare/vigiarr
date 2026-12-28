import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CalendarItem } from '@vigiarr/shared';
import { FullCalendarModal } from './FullCalendarModal.js';

interface ReleaseCalendarWidgetProps {
  calendar: CalendarItem[];
  onSelectItem: (item: CalendarItem) => void;
  layout?: 'vertical' | 'horizontal';
}

function getCalendarStatus(item: CalendarItem): { labelKey: string; className: string } {
  if (item.inLibrary) {
    return {
      labelKey: 'calendar.status.inLibrary',
      className: 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/25',
    };
  }
  const airTime = new Date(item.airDate).getTime();
  const todayStart = new Date().setHours(0, 0, 0, 0);
  const isPast = !isNaN(airTime) && airTime < todayStart;
  if (isPast) {
    return {
      labelKey: 'calendar.status.aired',
      className: 'bg-amber-500/15 text-amber-400 border border-amber-500/25',
    };
  }
  return {
    labelKey: 'calendar.status.upcoming',
    className: 'bg-cyan-500/15 text-cyan-400 border border-cyan-500/25',
  };
}

export function ReleaseCalendarWidget({ calendar, onSelectItem, layout = 'vertical' }: ReleaseCalendarWidgetProps) {
  const { t } = useTranslation('media');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const visibleItems = calendar.slice(0, 5);

  const scroll = (direction: 'left' | 'right') => {
    if (!scrollRef.current) return;
    scrollRef.current.scrollBy({ left: direction === 'left' ? -600 : 600, behavior: 'smooth' });
  };

  if (layout === 'horizontal') {
    return (
      <>
        <section id="sec-calendar" className="flex flex-col gap-3.5 bg-transparent border-0 p-0">
          {/* Header matching MediaSection */}
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <h2 className="text-base font-bold text-[var(--ink)] tracking-tight flex items-center gap-2">
                <span className="material-symbols-rounded text-indigo-400 text-lg">calendar_month</span>
                {t('calendar.title')}
              </h2>
              {calendar.length > 0 && (
                <button
                  type="button"
                  onClick={() => setIsModalOpen(true)}
                  className="font-mono text-[10.5px] font-bold px-2.5 py-1 rounded-full bg-indigo-500/10 hover:bg-indigo-500/25 text-indigo-300 border border-indigo-500/30 transition-all cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0 group/badge"
                  title={t('calendar.viewFull', { count: calendar.length })}
                >
                  <span>{t('calendar.count', { count: calendar.length })}</span>
                  <span className="material-symbols-rounded text-xs opacity-70 group-hover/badge:opacity-100 group-hover/badge:translate-x-0.5 transition-transform">
                    open_in_new
                  </span>
                </button>
              )}
            </div>

            {calendar.length > 0 && (
              <div className="hidden sm:flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  className="w-7 h-7 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] border border-[var(--border)] flex items-center justify-center text-[var(--muted)] hover:text-[var(--ink)] transition-all cursor-pointer"
                  onClick={() => scroll('left')}
                  title={t('section.previous')}
                >
                  <span className="material-symbols-rounded text-sm">keyboard_arrow_left</span>
                </button>
                <button
                  type="button"
                  className="w-7 h-7 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] border border-[var(--border)] flex items-center justify-center text-[var(--muted)] hover:text-[var(--ink)] transition-all cursor-pointer"
                  onClick={() => scroll('right')}
                  title={t('section.next')}
                >
                  <span className="material-symbols-rounded text-sm">keyboard_arrow_right</span>
                </button>
              </div>
            )}
          </div>

          {calendar.length === 0 ? (
            <div className="py-3 text-center text-xs text-[var(--muted)]">{t('calendar.empty')}</div>
          ) : (
            <div
              ref={scrollRef}
              className={`grid ${calendar.length > 2 ? 'grid-rows-2' : 'grid-rows-1'} grid-flow-col auto-cols-[215px] md:auto-cols-[235px] gap-2 overflow-x-auto pb-1.5 scrollbar-none scroll-smooth`}
              style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
            >
              {calendar.map((item) => {
                const isToday = item.isToday === true;
                const status = getCalendarStatus(item);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectItem(item)}
                    className="text-left bg-[var(--surface)] hover:bg-[var(--surface-2)] border border-[var(--border)] hover:border-indigo-400/40 rounded-xl px-2.5 py-2 flex items-center gap-2.5 transition-all cursor-pointer group min-w-0"
                  >
                    {item.thumb ? (
                      <img
                        src={item.thumb}
                        alt={item.title}
                        className="w-8 h-11 rounded-md object-cover flex-shrink-0 bg-black/40"
                      />
                    ) : (
                      <div className="w-8 h-11 rounded-md bg-[var(--surface-2)] border border-[var(--border)] flex items-center justify-center flex-shrink-0">
                        <span className="material-symbols-rounded text-sm text-[var(--muted)]">movie</span>
                      </div>
                    )}
                    <div className="flex-1 min-w-0 flex flex-col gap-0.5">
                      <div className="flex items-center justify-between gap-1">
                        <span
                          className={`text-[9.5px] font-extrabold uppercase px-1.5 py-0.25 rounded whitespace-nowrap font-mono ${
                            isToday
                              ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                              : 'bg-[var(--surface-2)] text-[var(--muted)] border border-[var(--border)]'
                          }`}
                        >
                          {item.dayLabel}
                        </span>
                        <span className={`text-[9px] font-bold px-1.5 py-0.25 rounded whitespace-nowrap ${status.className}`}>
                          {t(status.labelKey)}
                        </span>
                      </div>
                      <span className="text-[11.5px] font-bold text-[var(--ink)] truncate leading-tight">{item.title}</span>
                      <span className="text-[10px] text-[var(--muted)] truncate leading-tight">{item.episodeInfo}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {isModalOpen && (
          <FullCalendarModal
            calendar={calendar}
            onSelectItem={onSelectItem}
            onClose={() => setIsModalOpen(false)}
          />
        )}
      </>
    );
  }

  return (
    <>
      <div className="flex flex-col gap-3 min-w-0 bg-transparent border-0 p-0" id="sec-calendar">
        {/* Header */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="material-symbols-rounded text-indigo-400 text-lg">calendar_month</span>
            <h2 className="text-sm font-bold text-[var(--ink)]">{t('calendar.title')}</h2>
            <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-300 border border-indigo-500/25">
              {t('calendar.count', { count: calendar.length })}
            </span>
          </div>
        </div>

        {/* Vertical List limited to 5 */}
        <div className="flex flex-col gap-1.5 flex-1">
          {calendar.length === 0 ? (
            <div className="py-4 text-center text-xs text-[var(--muted)]">{t('calendar.empty')}</div>
          ) : (
            visibleItems.map((item) => {
              const isToday = item.isToday === true;
              return (
                <div
                  key={item.id}
                  className="bg-transparent hover:bg-[var(--surface-2)] border border-transparent hover:border-[var(--border)] rounded-lg px-2.5 py-1.5 flex items-center gap-2.5 transition-all cursor-pointer group"
                  onClick={() => onSelectItem(item)}
                >
                  {/* Day Badge */}
                  <span
                    className={`text-[10px] font-extrabold uppercase px-1.5 py-0.5 rounded whitespace-nowrap flex-shrink-0 font-mono ${
                      isToday
                        ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                        : 'bg-[var(--surface-2)] text-[var(--muted)] border border-[var(--border)]'
                    }`}
                  >
                    {item.dayLabel}
                  </span>

                  {/* Thumbnail */}
                  {item.thumb ? (
                    <img
                      src={item.thumb}
                      alt={item.title}
                      className="w-6 h-8 rounded object-cover flex-shrink-0 bg-black/40"
                    />
                  ) : (
                    <div className="w-6 h-8 rounded bg-neutral-800 flex items-center justify-center flex-shrink-0">
                      <span className="material-symbols-rounded text-xs text-neutral-600">movie</span>
                    </div>
                  )}

                  {/* Title & Episode info */}
                  <div className="flex-1 min-w-0 flex flex-col gap-0.5">
                    <span className="text-xs font-bold text-[var(--ink)] truncate">{item.title}</span>
                    <span className="text-[10.5px] text-[var(--muted)] truncate">{item.episodeInfo}</span>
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

          {/* Button to open full calendar modal if more than 5 */}
          {calendar.length > 5 && (
            <button
              type="button"
              className="mt-1 w-full py-1.5 px-3 rounded-lg bg-[var(--surface-2)] hover:bg-[var(--surface-3,var(--surface))] border border-[var(--border)] text-xs font-semibold text-[var(--ink)] flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-sm group"
              onClick={() => setIsModalOpen(true)}
            >
              <span className="material-symbols-rounded text-sm text-indigo-400 group-hover:scale-110 transition-transform">
                calendar_month
              </span>
              <span>{t('calendar.viewFull', { count: calendar.length })}</span>
            </button>
          )}
        </div>
      </div>

      {/* Full Calendar Modal */}
      {isModalOpen && (
        <FullCalendarModal
          calendar={calendar}
          onSelectItem={onSelectItem}
          onClose={() => setIsModalOpen(false)}
        />
      )}
    </>
  );
}

