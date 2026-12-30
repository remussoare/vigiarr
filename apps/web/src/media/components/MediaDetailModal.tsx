import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { MediaItem } from '@vigiarr/shared';
import { fetchTrailerApi } from '../api.js';

interface MediaDetailModalProps {
  item: MediaItem;
  onPlay: (item: MediaItem) => void;
  onToggleWatched: (id: string) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
  autoPlayTrailers?: boolean;
  seerrBaseUrl?: string;
}

export function MediaDetailModal({
  item,
  onPlay,
  onToggleWatched,
  onDelete,
  onClose,
  autoPlayTrailers = false,
  seerrBaseUrl,
}: MediaDetailModalProps) {
  const { t } = useTranslation('media');
  const [altIndex, setAltIndex] = useState(0);
  const [trailerKey, setTrailerKey] = useState<string | null>(item.trailerKey ?? null);
  const [isLoadingTrailer, setIsLoadingTrailer] = useState(!item.trailerKey);

  const seerrLink =
    item.seerrUrl ||
    (seerrBaseUrl && item.tmdbId && item.tmdbId > 0
      ? `${seerrBaseUrl.replace(/\/+$/, '')}/${item.type === 'tv' ? 'tv' : 'movie'}/${item.tmdbId}`
      : null);

  useEffect(() => {
    if (item.trailerKey && altIndex === 0) {
      setTrailerKey(item.trailerKey);
      setIsLoadingTrailer(false);
      return;
    }
    let active = true;
    setIsLoadingTrailer(true);
    fetchTrailerApi(undefined, item.type, item.title, item.year, altIndex)
      .then((key) => {
        if (active) {
          setTrailerKey(key);
          setIsLoadingTrailer(false);
        }
      })
      .catch(() => {
        if (active) setIsLoadingTrailer(false);
      });
    return () => {
      active = false;
    };
  }, [item.title, item.year, item.type, item.trailerKey, altIndex]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const autoPlayParam = autoPlayTrailers ? '1' : '0';

  const modalContent = (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/75 backdrop-blur-md animate-in fade-in duration-200"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={item.title}
        className="relative w-full max-w-2xl sm:w-[672px] bg-surface text-ink border border-border rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Close Button */}
        <button
          type="button"
          className="absolute top-3 right-3 z-20 w-8 h-8 rounded-full bg-black/60 hover:bg-black/90 text-white flex items-center justify-center border border-white/15 transition-all cursor-pointer"
          onClick={onClose}
          aria-label={t('close')}
          title={t('close')}
        >
          <span className="material-symbols-rounded text-base">close</span>
        </button>

        {/* Video / Trailer Area (Fixed aspect-ratio, absolutely positioned iframe, zero layout shift) */}
        <div className="relative w-full aspect-video bg-black shrink-0 overflow-hidden flex items-center justify-center group/video">
          {item.poster && (
            <img
              src={item.poster}
              alt=""
              className="absolute inset-0 w-full h-full object-cover opacity-20 filter blur-sm pointer-events-none select-none"
            />
          )}

          {/* Alternative Trailer Button */}
          <button
            type="button"
            onClick={() => setAltIndex((prev) => prev + 1)}
            className="absolute top-3 left-3 z-20 px-2.5 py-1 rounded-full bg-black/65 hover:bg-black/90 text-white text-[11px] font-semibold border border-white/15 backdrop-blur-md flex items-center gap-1.5 transition-all shadow cursor-pointer"
            title={t('detail.altTrailerTitle')}
          >
            <span className="material-symbols-rounded text-sm text-cyan-400">switch_video</span>
            <span>{t('detail.altTrailer')}</span>
          </button>

          {trailerKey ? (
            <>
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                <span className="material-symbols-rounded animate-spin text-neutral-500 text-2xl">
                  progress_activity
                </span>
              </div>
              <iframe
                className="absolute inset-0 w-full h-full border-0 z-10"
                src={`https://www.youtube.com/embed/${trailerKey}?autoplay=${autoPlayParam}&mute=0&playsinline=1&rel=0`}
                title={t('detail.trailerTitle', { title: item.title })}
                referrerPolicy="strict-origin-when-cross-origin"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                allowFullScreen
              />
            </>
          ) : isLoadingTrailer ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-neutral-300 text-xs gap-2 z-10">
              <span className="material-symbols-rounded animate-spin text-red-500 text-3xl">
                progress_activity
              </span>
              <span className="text-neutral-200 font-medium">{t('detail.searchingTrailer')}</span>
            </div>
          ) : (
            <iframe
              className="absolute inset-0 w-full h-full border-0 z-10"
              src={`https://www.youtube.com/embed?listType=search&list=${encodeURIComponent(
                `${item.title} trailer español ${item.year || ''}`
              )}&autoplay=${autoPlayParam}&mute=0`}
              title={t('detail.trailerTitle', { title: item.title })}
              referrerPolicy="strict-origin-when-cross-origin"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              allowFullScreen
            />
          )}
        </div>

        {/* Content Body */}
        <div className="p-5 flex flex-col gap-4 overflow-y-auto">
          {/* Title & Actions Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-xl font-bold text-ink flex items-center gap-2">
                {item.title}
                <span className="text-sm font-normal text-muted">({item.year})</span>
              </h2>
              <div className="flex items-center gap-2.5 mt-0.5">
                <span className="text-xs text-muted uppercase tracking-wide font-semibold">
                  {item.type === 'movie' ? t('detail.movieInLibrary') : t('detail.seriesInLibrary')}
                </span>
                {item.addedLabel && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-emerald-500 bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 rounded-full font-medium">
                    <span className="material-symbols-rounded text-xs">schedule</span>
                    {item.addedLabel}
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="inline-flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs px-3.5 py-1.5 rounded-lg shadow-md transition-all cursor-pointer"
                onClick={() => onPlay(item)}
                title={t('detail.playTitle')}
              >
                <span className="material-symbols-rounded text-base">play_arrow</span>
                <span>{t('detail.play')}</span>
              </button>

              {item.type === 'movie' && item.radarrUrl && (
                <a
                  href={item.radarrUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-500 border border-amber-500/30 text-xs font-semibold transition-all shadow-sm"
                  title={t('detail.openRadarr')}
                >
                  <span className="material-symbols-rounded text-sm text-amber-500">movie</span>
                  <span>Radarr</span>
                </a>
              )}

              {item.type === 'tv' && item.sonarrUrl && (
                <a
                  href={item.sonarrUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 text-sky-500 border border-sky-500/30 text-xs font-semibold transition-all shadow-sm"
                  title={t('detail.openSonarr')}
                >
                  <span className="material-symbols-rounded text-sm text-sky-500">tv</span>
                  <span>Sonarr</span>
                </a>
              )}

              {item.mediaSource === 'plex' && item.plexUrl && (
                <a
                  href={item.plexUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600/15 hover:bg-amber-600/25 text-amber-500 border border-amber-600/30 text-xs font-semibold transition-all shadow-sm"
                  title={t('detail.openPlex')}
                >
                  <span className="material-symbols-rounded text-sm text-amber-500">play_circle</span>
                  <span>Plex</span>
                </a>
              )}

              {seerrLink && (
                <a
                  href={seerrLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-500 border border-indigo-500/30 text-xs font-semibold transition-all shadow-sm"
                  title={t('detail.openSeerr')}
                >
                  <span className="material-symbols-rounded text-sm text-indigo-500">travel_explore</span>
                  <span>Seerr</span>
                </a>
              )}

              <button
                type="button"
                className={`inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg border transition-all cursor-pointer ${
                  item.isWatched
                    ? 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30 hover:bg-emerald-500/25'
                    : 'bg-surface-2 text-ink border-border hover:bg-surface-3'
                }`}
                onClick={() => onToggleWatched(item.id)}
              >
                <span className="material-symbols-rounded text-sm">
                  {item.isWatched ? 'check_circle' : 'visibility'}
                </span>
                <span>{item.isWatched ? t('detail.watched') : t('detail.markWatched')}</span>
              </button>

              <button
                type="button"
                className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-500 border border-red-500/25 transition-all cursor-pointer"
                onClick={() => onDelete(item.id)}
                aria-label={t('detail.deleteTitle')}
                title={t('detail.deleteTitle')}
              >
                <span className="material-symbols-rounded text-base">delete</span>
              </button>
            </div>
          </div>

          {/* Ultra-compact Specs Pills */}
          {item.specs && (
            <div className="flex flex-wrap items-center gap-1.5 py-1">
              <span className="text-[11px] font-mono font-bold bg-surface-2 text-ink border border-border rounded px-2 py-0.5">
                {item.specs.resolution}
              </span>
              <span className="text-[11px] font-mono font-bold bg-surface-2 text-ink border border-border rounded px-2 py-0.5">
                {item.specs.codec}
              </span>
              <span className="text-[11px] font-mono font-bold bg-surface-2 text-ink border border-border rounded px-2 py-0.5">
                {item.specs.audio}
              </span>
              {item.specs.size && item.specs.size !== '0 B' && (
                <span className="text-[11px] font-mono font-bold bg-surface-2 text-ink border border-border rounded px-2 py-0.5">
                  {item.specs.size}
                </span>
              )}
            </div>
          )}

          {/* Synopsis */}
          {item.overview && (
            <p className="text-xs leading-relaxed text-muted border-t border-border pt-3">
              {item.overview}
            </p>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
