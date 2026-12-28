import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { MediaItem, SeerrDiscoverItem } from '@vigiarr/shared';
import { searchMediaApi } from '../api.js';

interface OmniSearchProps {
  onPlay: (item: MediaItem) => void;
  onRequest: (item: SeerrDiscoverItem) => void;
  onSelectItem: (item: MediaItem | SeerrDiscoverItem) => void;
}

export function OmniSearch({ onPlay, onRequest, onSelectItem }: OmniSearchProps) {
  const { t } = useTranslation('media');
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<'all' | 'library' | 'seerr'>('all');
  const [results, setResults] = useState<{ library: MediaItem[]; seerr: SeerrDiscoverItem[] }>({
    library: [],
    seerr: [],
  });
  const [loading, setLoading] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);

  // Close on Escape
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  // Auto-focus input when popup opens
  useEffect(() => {
    if (!isOpen) return;
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [isOpen]);

  // Search API fetcher
  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await searchMediaApi(query);
        if (active) {
          setResults(res);
        }
      } catch {
        if (active) {
          setResults({ library: [], seerr: [] });
        }
      } finally {
        if (active) setLoading(false);
      }
    }, 150);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, isOpen]);

  const visibleLibrary = tab === 'all' || tab === 'library' ? results.library : [];
  const visibleSeerr = tab === 'all' || tab === 'seerr' ? results.seerr : [];
  const totalCount = results.library.length + results.seerr.length;

  return (
    <>
      {/* Trigger button: compact icon on mobile, pill search bar on desktop */}
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        aria-label={t('search.placeholder')}
        className="flex items-center justify-center sm:justify-start gap-2 h-9 w-9 sm:w-[240px] lg:w-[300px] xl:w-[360px] bg-[var(--surface-2)] hover:border-indigo-400/50 border border-[var(--border)] rounded-xl sm:px-3 transition-all shadow-inner cursor-pointer text-[var(--muted)]"
      >
        <span className="material-symbols-rounded text-lg">search</span>
        <span className="hidden sm:inline text-xs truncate flex-1 text-left">
          {query || t('search.placeholder')}
        </span>
      </button>

      {/* Centered Search Modal Popup */}
      {isOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-[9998] flex items-start justify-center pt-12 sm:pt-20 px-3 bg-black/65 backdrop-blur-sm animate-in fade-in duration-150"
            role="dialog"
            aria-modal="true"
            aria-label={t('search.placeholder')}
            onClick={() => setIsOpen(false)}
          >
            <div
              className="w-full max-w-xl bg-[var(--surface)] border border-[var(--border)] rounded-2xl shadow-2xl flex flex-col max-h-[80vh] overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Search Input inside Popup */}
              <div className="flex items-center gap-2 h-12 px-3.5 border-b border-[var(--border)] bg-[var(--surface-2)]">
                <span className="material-symbols-rounded text-[var(--muted)] text-xl">search</span>
                <input
                  ref={inputRef}
                  type="text"
                  className="bg-transparent border-none text-sm text-[var(--ink)] placeholder-[var(--muted)] focus:outline-none flex-1 min-w-0"
                  placeholder={t('search.placeholder')}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                {query && (
                  <button
                    type="button"
                    className="text-[var(--muted)] hover:text-[var(--ink)] transition-colors p-1"
                    onClick={() => setQuery('')}
                    title={t('search.clear')}
                  >
                    <span className="material-symbols-rounded text-base">backspace</span>
                  </button>
                )}
                <button
                  type="button"
                  className="w-8 h-8 rounded-lg grid place-items-center text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--surface)] transition-colors"
                  onClick={() => setIsOpen(false)}
                  aria-label={t('close')}
                >
                  <span className="material-symbols-rounded text-lg">close</span>
                </button>
              </div>

              {/* Tabs Bar */}
              <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-2 bg-[var(--surface-2)]">
            <div className="flex items-center gap-1">
              <button
                type="button"
                className={`px-2.5 py-1 rounded text-xs font-bold transition-all ${
                  tab === 'all'
                    ? 'bg-[var(--selected-bg)] text-[var(--selected-ink)] shadow-sm'
                    : 'text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-3,var(--surface))]'
                }`}
                onClick={() => setTab('all')}
              >
                {t('search.tabs.all', { count: totalCount })}
              </button>
              <button
                type="button"
                className={`px-2.5 py-1 rounded text-xs font-bold transition-all ${
                  tab === 'library'
                    ? 'bg-[var(--selected-bg)] text-[var(--selected-ink)] shadow-sm'
                    : 'text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-3,var(--surface))]'
                }`}
                onClick={() => setTab('library')}
              >
                {t('search.tabs.library', { count: results.library.length })}
              </button>
              <button
                type="button"
                className={`px-2.5 py-1 rounded text-xs font-bold transition-all ${
                  tab === 'seerr'
                    ? 'bg-[var(--selected-bg)] text-[var(--selected-ink)] shadow-sm'
                    : 'text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-3,var(--surface))]'
                }`}
                onClick={() => setTab('seerr')}
              >
                {t('search.tabs.seerr', { count: results.seerr.length })}
              </button>
            </div>
            {loading && <span className="text-[11px] text-[var(--muted)] font-mono">{t('search.searching')}</span>}
          </div>

          {/* Results List */}
          <div className="overflow-y-auto p-2 flex flex-col gap-3">
            {/* Library Group */}
            {visibleLibrary.length > 0 && (
              <div className="flex flex-col gap-1">
                <span className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-500 px-2 py-0.5">
                  {t('search.groupLibrary')}
                </span>
                {visibleLibrary.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 p-2 rounded-lg hover:bg-[var(--surface-2)] border border-transparent hover:border-[var(--border)] transition-all cursor-pointer group"
                    onClick={() => {
                      onSelectItem(item);
                      setIsOpen(false);
                    }}
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      {item.poster ? (
                        <img src={item.poster} alt={item.title} className="w-8 h-12 rounded object-cover flex-shrink-0" />
                      ) : (
                        <div className="w-8 h-12 rounded bg-[var(--surface-2)] flex items-center justify-center flex-shrink-0">
                          <span className="material-symbols-rounded text-[var(--muted)] text-xs">movie</span>
                        </div>
                      )}
                      <div className="flex flex-col min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-[var(--ink)] truncate">{item.title}</span>
                          <span className="text-[11px] text-[var(--muted)]">{item.year}</span>
                        </div>
                        <span className="text-[10.5px] text-[var(--muted)] truncate">
                          {item.specs?.resolution ?? '2160p 4K UHD'} • {item.specs?.audio ?? 'Atmos'}
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      className="inline-flex items-center gap-1 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs px-2.5 py-1 rounded-md transition-all flex-shrink-0 shadow cursor-pointer"
                      onClick={(e) => {
                        e.stopPropagation();
                        onPlay(item);
                        setIsOpen(false);
                      }}
                    >
                      <span className="material-symbols-rounded text-sm">play_arrow</span>
                      <span>{t('search.play')}</span>
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Seerr Group */}
            {visibleSeerr.length > 0 && (
              <div className="flex flex-col gap-1">
                <span className="text-[10px] font-extrabold uppercase tracking-wider text-cyan-500 px-2 py-0.5">
                  {t('search.groupSeerr')}
                </span>
                {visibleSeerr.map((item) => {
                  const isRequested = item.status === 'requested';
                  return (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-3 p-2 rounded-lg hover:bg-[var(--surface-2)] border border-transparent hover:border-[var(--border)] transition-all cursor-pointer group"
                      onClick={() => {
                        onSelectItem(item);
                        setIsOpen(false);
                      }}
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        {item.poster ? (
                          <img src={item.poster} alt={item.title} className="w-8 h-12 rounded object-cover flex-shrink-0" />
                        ) : (
                          <div className="w-8 h-12 rounded bg-[var(--surface-2)] flex items-center justify-center flex-shrink-0">
                            <span className="material-symbols-rounded text-[var(--muted)] text-xs">movie</span>
                          </div>
                        )}
                        <div className="flex flex-col min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-[var(--ink)] truncate">{item.title}</span>
                            <span className="text-[11px] text-[var(--muted)]">{item.year}</span>
                          </div>
                          <span className="text-[10.5px] text-[var(--muted)] truncate">{item.overview}</span>
                        </div>
                      </div>

                      {isRequested ? (
                        <span className="inline-flex items-center gap-1 bg-[var(--surface-2)] text-[var(--muted)] text-xs px-2.5 py-1 rounded-md font-semibold border border-[var(--border)] flex-shrink-0">
                          <span className="material-symbols-rounded text-xs">hourglass_top</span> {t('search.requested')}
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs px-2.5 py-1 rounded-md transition-all flex-shrink-0 shadow cursor-pointer"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRequest(item);
                            setResults((prev) => ({
                              ...prev,
                              seerr: prev.seerr.map((s) =>
                                s.id === item.id || s.tmdbId === item.tmdbId ? { ...s, status: 'requested' } : s
                              ),
                            }));
                          }}
                        >
                          <span className="material-symbols-rounded text-sm">add</span>
                          <span>{t('search.request')}</span>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {visibleLibrary.length === 0 && visibleSeerr.length === 0 && (
              <div className="py-8 text-center text-xs text-[var(--muted)]">
                {query ? t('search.noResults', { query }) : t('search.typeToSearch')}
              </div>
            )}
          </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
