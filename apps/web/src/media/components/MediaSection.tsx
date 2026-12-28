import React, { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { UnifiedMediaItem } from './MediaCard.js';
import { MediaCard } from './MediaCard.js';

interface MediaSectionProps {
  id?: string;
  title: string;
  badge?: string;
  items: UnifiedMediaItem[];
  onSelectItem: (item: UnifiedMediaItem) => void;
  onRequest?: (item: any) => void;
  onViewAll?: () => void;
}

export function MediaSection({ id, title, badge, items, onSelectItem, onRequest, onViewAll }: MediaSectionProps) {
  const { t } = useTranslation('media');
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const scroll = (direction: 'left' | 'right') => {
    if (!scrollContainerRef.current) return;
    const amount = direction === 'left' ? -600 : 600;
    scrollContainerRef.current.scrollBy({ left: amount, behavior: 'smooth' });
  };

  return (
    <section id={id} className="flex flex-col gap-3.5 bg-transparent border-0 p-0">
      {/* Section Head Bar */}
      <div className={`${!title && !badge ? 'hidden sm:flex' : 'flex'} items-center justify-between gap-4`}>
        <div className="flex items-center gap-3 min-w-0">
          {title && <h2 className="text-base font-bold text-[var(--ink)] tracking-tight truncate">{title}</h2>}
          {badge && (
            <button
              type="button"
              onClick={onViewAll}
              className="font-mono text-[10.5px] font-bold px-2.5 py-1 rounded-full bg-cyan-500/10 hover:bg-cyan-500/25 text-cyan-400 hover:text-cyan-300 border border-cyan-500/30 transition-all cursor-pointer inline-flex items-center gap-1 whitespace-nowrap shrink-0 group/badge"
              title={t('section.viewAll', { title })}
            >
              <span>{badge}</span>
              <span className="material-symbols-rounded text-xs opacity-70 group-hover/badge:opacity-100 group-hover/badge:translate-x-0.5 transition-transform">
                open_in_new
              </span>
            </button>
          )}
        </div>

        {/* Scroll Nav Arrows */}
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
      </div>

      {/* Grid / Horizontal Row */}
      <div
        ref={scrollContainerRef}
        className="grid grid-flow-col auto-cols-[165px] md:auto-cols-[185px] gap-4 overflow-x-auto pb-2 scrollbar-none scroll-smooth"
        style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
      >
        {items.map((item) => (
          <MediaCard key={item.id} item={item} onClick={onSelectItem} onRequest={onRequest} />
        ))}
      </div>
    </section>
  );
}
