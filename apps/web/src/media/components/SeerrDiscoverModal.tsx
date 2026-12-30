import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Trans, useTranslation } from 'react-i18next';
import type { SeerrDiscoverItem } from '@vigiarr/shared';
import { fetchTrailerApi, fetchTvSeasonsApi, type TvSeasonInfo } from '../api.js';

interface SeerrDiscoverModalProps {
  item: SeerrDiscoverItem;
  onRequest: (item: SeerrDiscoverItem, seasons?: number[] | 'all') => void;
  onCancelRequest?: (item: SeerrDiscoverItem) => void;
  onClose: () => void;
  autoPlayTrailers?: boolean;
  seerrBaseUrl?: string;
}

export function SeerrDiscoverModal({
  item,
  onRequest,
  onCancelRequest,
  onClose,
  autoPlayTrailers = false,
  seerrBaseUrl,
}: SeerrDiscoverModalProps) {
  const { t } = useTranslation('media');
  const [currentStatus, setCurrentStatus] = useState<SeerrDiscoverItem['status']>(item.status);

  useEffect(() => {
    setCurrentStatus(item.status);
  }, [item.status]);

  const isRequested = currentStatus === 'requested';
  const [selectedSeason, setSelectedSeason] = useState<'all' | number>('all');
  const [availableSeasons, setAvailableSeasons] = useState<TvSeasonInfo[]>([]);
  const [isLoadingSeasons, setIsLoadingSeasons] = useState(item.type === 'tv');
  const [altIndex, setAltIndex] = useState(0);
  const [trailerKey, setTrailerKey] = useState<string | null>(item.trailerKey ?? null);
  const [isLoadingTrailer, setIsLoadingTrailer] = useState(!item.trailerKey);
  const [showCancelConfirmModal, setShowCancelConfirmModal] = useState(false);

  const seerrLink =
    item.seerrUrl ||
    (seerrBaseUrl && item.tmdbId && item.tmdbId > 0
      ? `${seerrBaseUrl.replace(/\/+$/, '')}/${item.type === 'tv' ? 'tv' : 'movie'}/${item.tmdbId}`
      : null);

  useEffect(() => {
    if (item.type !== 'tv') return;
    let active = true;
    setIsLoadingSeasons(true);
    fetchTvSeasonsApi(item.tmdbId, item.title)
      .then((seasons) => {
        if (active) {
          setAvailableSeasons(seasons || []);
          setIsLoadingSeasons(false);
        }
      })
      .catch(() => {
        if (active) setIsLoadingSeasons(false);
      });
    return () => {
      active = false;
    };
  }, [item.tmdbId, item.type, item.title]);

  useEffect(() => {
    if (item.trailerKey && altIndex === 0) {
      setTrailerKey(item.trailerKey);
      setIsLoadingTrailer(false);
      return;
    }
    let active = true;
    setIsLoadingTrailer(true);
    fetchTrailerApi(item.tmdbId, item.type, item.title, item.year, altIndex)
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
  }, [item.tmdbId, item.type, item.trailerKey, item.title, item.year, altIndex]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showCancelConfirmModal) setShowCancelConfirmModal(false);
      else onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, showCancelConfirmModal]);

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
              <span className="material-symbols-rounded animate-spin text-red-500 text-3xl">progress_activity</span>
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
          {/* Header Title & Status */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-xl font-bold text-ink flex items-center gap-2">
                {item.title}
                <span className="text-sm font-normal text-muted">({item.year})</span>
              </h2>
              <span className="text-xs text-muted uppercase tracking-wide font-semibold">
                {item.type === 'movie' ? t('seerr.movieInSeerr') : t('seerr.seriesInSeerr')}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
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

              {/* Request or Available Status */}
              {item.status === 'available' ? (
                <span className="inline-flex items-center gap-1.5 bg-emerald-500/15 text-emerald-500 border border-emerald-500/30 rounded-lg px-4 py-2 text-xs font-bold">
                  <span className="material-symbols-rounded text-sm text-emerald-500">check_circle</span>
                  <span>{t('seerr.inYourLibrary')}</span>
                </span>
              ) : isRequested ? (
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 bg-surface-2 text-ink border border-border rounded-lg px-3 py-2 text-xs font-bold">
                    <span className="material-symbols-rounded text-sm text-amber-500">hourglass_top</span>
                    <span>{t('seerr.requestedInSeerr')}</span>
                  </span>
                  {onCancelRequest && (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1.5 bg-rose-500/15 hover:bg-rose-500/25 text-rose-500 border border-rose-500/30 rounded-lg px-3 py-2 text-xs font-bold transition-all cursor-pointer shadow-sm active:scale-95"
                      onClick={() => setShowCancelConfirmModal(true)}
                      title={t('seerr.deleteRequestTitle')}
                    >
                      <span className="material-symbols-rounded text-sm text-rose-500">delete</span>
                      <span>{t('seerr.deleteRequest')}</span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  {item.type === 'tv' && (
                    <select
                      aria-label={t('seerr.selectSeason')}
                      value={selectedSeason}
                      onChange={(e) => setSelectedSeason(e.target.value === 'all' ? 'all' : parseInt(e.target.value, 10))}
                      className="h-8 px-2.5 rounded-lg bg-surface-2 border border-border text-xs font-semibold text-ink cursor-pointer focus:outline-none"
                      disabled={isLoadingSeasons}
                    >
                      <option value="all">{t('seerr.allSeasons')}</option>
                      {availableSeasons.map((s) => (
                        <option key={s.seasonNumber} value={s.seasonNumber}>
                          {s.name || t('seerr.season', { number: s.seasonNumber })}
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs px-4 py-2 rounded-lg shadow-lg hover:shadow-indigo-500/20 transition-all cursor-pointer"
                    onClick={() => {
                      setCurrentStatus('requested');
                      if (item.type === 'tv') {
                        onRequest(item, selectedSeason === 'all' ? 'all' : [selectedSeason]);
                      } else {
                        onRequest(item);
                      }
                    }}
                  >
                    <span className="material-symbols-rounded text-base">add_circle</span>
                    <span>{item.type === 'tv' && selectedSeason !== 'all' ? t('seerr.requestSeason', { number: selectedSeason }) : t('seerr.requestContent')}</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Description */}
          {item.overview && (
            <div className="flex flex-col gap-1 border-t border-border pt-3">
              <span className="text-xs font-bold text-ink">{t('seerr.synopsis')}</span>
              <p className="text-xs leading-relaxed text-muted">{item.overview}</p>
            </div>
          )}
        </div>
      </div>

      {/* Confirmation Modal for Cancelling Request */}
      {showCancelConfirmModal && (
        <div
          className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-black/75 backdrop-blur-md animate-in fade-in duration-150"
          onClick={(e) => e.target === e.currentTarget && setShowCancelConfirmModal(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('seerr.confirmTitle')}
            className="relative w-full max-w-sm bg-surface text-ink border border-border rounded-2xl p-5 shadow-2xl flex flex-col gap-4"
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-rose-500/15 text-rose-500 flex items-center justify-center shrink-0 mt-0.5">
                <span className="material-symbols-rounded text-xl">delete_forever</span>
              </div>
              <div>
                <h3 className="text-sm font-bold text-ink">{t('seerr.confirmTitle')}</h3>
                <p className="text-xs text-muted mt-1 leading-relaxed">
                  <Trans
                    i18nKey="seerr.confirmMessage"
                    ns="media"
                    values={{ title: item.title }}
                    components={{ b: <strong className="text-ink" /> }}
                  />
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
              <button
                type="button"
                className="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-muted hover:text-ink hover:bg-surface-2 transition-all cursor-pointer"
                onClick={() => setShowCancelConfirmModal(false)}
              >
                {t('seerr.cancel')}
              </button>
              <button
                type="button"
                className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white shadow-md transition-all cursor-pointer flex items-center gap-1.5"
                onClick={() => {
                  setShowCancelConfirmModal(false);
                  setCurrentStatus('not_requested');
                  onCancelRequest?.(item);
                  onClose();
                }}
              >
                <span className="material-symbols-rounded text-sm">delete</span>
                <span>{t('seerr.confirmYes')}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
