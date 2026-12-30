import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DownloadItem, DownloadPriority, CleanuparrNotice } from '@vigiarr/shared';
import { FullDownloadsModal } from './FullDownloadsModal.js';
import { useFormat } from '../../i18n/useFormat';

interface ActiveDownloadsWidgetProps {
  downloads: DownloadItem[];
  cleanuparr?: CleanuparrNotice;
  onTogglePause: (id: string, isPaused: boolean) => void;
  onCyclePriority: (id: string, currentPriority: DownloadPriority) => void;
  onCancel: (id: string) => void;
  onToggleAll: () => void;
  onOpenCleanuparr: () => void;
}

export function ActiveDownloadsWidget({
  downloads,
  cleanuparr,
  onTogglePause,
  onCyclePriority,
  onCancel,
  onToggleAll,
  onOpenCleanuparr,
}: ActiveDownloadsWidgetProps) {
  const { t } = useTranslation('media');
  const fmt = useFormat();
  const [filter, setFilter] = useState<'all' | 'downloading' | 'seeding'>('all');
  const [isModalOpen, setIsModalOpen] = useState(false);

  const allPaused = downloads.length > 0 && downloads.every((d) => d.status === 'paused');
  const downloadingItems = downloads.filter((d) => d.status === 'downloading');
  const seedingItems = downloads.filter((d) => d.status === 'seeding');

  const totalDownSpeed = downloadingItems.reduce((sum, d) => sum + d.speedBytesPerSec, 0);
  const totalUpSpeed = seedingItems.reduce((sum, d) => sum + d.speedBytesPerSec, 0);

  const formatSpeedMb = (bytes: number) => `${fmt.number(bytes / (1024 * 1024), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB/s`;

  let speedDisplay = '0 B/s';
  if (allPaused) {
    speedDisplay = t('downloads.paused');
  } else if (totalDownSpeed > 0 && totalUpSpeed > 0) {
    speedDisplay = `↓ ${formatSpeedMb(totalDownSpeed)} • ↑ ${formatSpeedMb(totalUpSpeed)}`;
  } else if (totalDownSpeed > 0) {
    speedDisplay = `↓ ${formatSpeedMb(totalDownSpeed)}`;
  } else if (totalUpSpeed > 0) {
    speedDisplay = `↑ ${formatSpeedMb(totalUpSpeed)} (${t('downloads.seedingParen')})`;
  }

  const formatItemSpeed = (item: DownloadItem) => {
    if (item.status === 'paused') return `${t('downloads.pausedItem')} • 0 B/s`;
    if (item.status === 'seeding') {
      const up = item.speedBytesPerSec > 0 ? `${formatSpeedMb(item.speedBytesPerSec)} ↑` : t('downloads.seeding');
      const sz = item.sizeFormatted ? ` • ${item.sizeFormatted}` : '';
      return `${up}${sz}`;
    }
    const sz =
      item.downloadedFormatted && item.sizeFormatted
        ? ` (${item.downloadedFormatted} / ${item.sizeFormatted})`
        : item.sizeFormatted
          ? ` (${item.sizeFormatted})`
          : '';
    return `${formatSpeedMb(item.speedBytesPerSec)}${sz}`;
  };

  const formatEta = (seconds: number, status: string) => {
    if (status === 'paused' || status === 'seeding' || !seconds || seconds <= 0) return '';
    if (seconds >= 3600) {
      const hours = Math.floor(seconds / 3600);
      const mins = Math.floor((seconds % 3600) / 60);
      return `${hours}h ${mins}m`;
    }
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return t('downloads.eta', { mins, secs });
  };

  const displayedDownloads = downloads.filter((d) => {
    if (filter === 'downloading') return d.status === 'downloading' || d.status === 'queued';
    if (filter === 'seeding') return d.status === 'seeding';
    return true;
  });

  const visibleDownloads = displayedDownloads.slice(0, 5);

  return (
    <>
      <div className="flex flex-col gap-3 min-w-0 bg-transparent border-0 p-0" id="sec-downloads">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <span className="material-symbols-rounded text-cyan-400 text-lg">cloud_download</span>
            <h2 className="text-sm font-bold text-[var(--ink)]">{t('downloads.title')}</h2>
            <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/25">
              {speedDisplay}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {/* Filter Pills */}
            {downloads.length > 0 && (
              <div className="inline-flex items-center bg-[var(--surface-2)] p-0.5 rounded-lg border border-[var(--border)] text-[11px]">
                <button
                  type="button"
                  className={`px-2 py-0.5 rounded-md font-semibold transition-all cursor-pointer ${
                    filter === 'all'
                      ? 'bg-[var(--selected-bg)] text-[var(--selected-ink)] font-bold'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                  onClick={() => setFilter('all')}
                >
                  {t('downloads.filter.all', { count: downloads.length })}
                </button>
                <button
                  type="button"
                  className={`px-2 py-0.5 rounded-md font-semibold transition-all cursor-pointer ${
                    filter === 'downloading'
                      ? 'bg-[var(--selected-bg)] text-[var(--selected-ink)] font-bold'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                  onClick={() => setFilter('downloading')}
                >
                  {t('downloads.filter.downloading', { count: downloadingItems.length })}
                </button>
                <button
                  type="button"
                  className={`px-2 py-0.5 rounded-md font-semibold transition-all cursor-pointer ${
                    filter === 'seeding'
                      ? 'bg-[var(--selected-bg)] text-[var(--selected-ink)] font-bold'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                  onClick={() => setFilter('seeding')}
                >
                  {t('downloads.filter.seeding', { count: seedingItems.length })}
                </button>
              </div>
            )}

            {downloads.length > 0 && (
              <button
                type="button"
                className="inline-flex items-center gap-1.5 bg-transparent border border-[var(--border)] hover:border-[var(--line)] rounded-md px-2 py-0.5 text-xs font-semibold text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-2)] transition-all cursor-pointer"
                onClick={onToggleAll}
                title={allPaused ? t('downloads.resumeAllTitle') : t('downloads.pauseAllTitle')}
              >
                <span className="material-symbols-rounded text-sm">
                  {allPaused ? 'play_arrow' : 'pause'}
                </span>
                <span>{allPaused ? t('downloads.resumeAll') : t('downloads.pauseAll')}</span>
              </button>
            )}

            {cleanuparr && (cleanuparr.live !== false || Boolean(cleanuparr.error)) && (
              <div
                className="inline-flex items-center gap-1.5 bg-[var(--surface-2)] hover:bg-[var(--surface-3)] border border-[var(--border)] hover:border-indigo-400/40 rounded-full px-2.5 py-0.5 text-xs text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer transition-all whitespace-nowrap"
                onClick={onOpenCleanuparr}
                title={t('downloads.cleanuparrTitle')}
              >
                <span className="material-symbols-rounded text-emerald-400 text-sm">cleaning_services</span>
                <span>
                  <strong className="text-[var(--ink)]">Cleanuparr:</strong>{' '}
                  {cleanuparr.live
                    ? t('downloads.cleanuparrRemoved', { count: cleanuparr.removals?.total ?? 0 })
                    : cleanuparr.error
                    ? t('downloads.cleanuparrOffline')
                    : t('downloads.cleanuparrOrphans', { count: cleanuparr.orphanCount })}
                  {cleanuparr.live && (cleanuparr.health ?? []).some((h) => !h.isHealthy) && (
                    <span className="text-red-400 font-bold"> · {t('downloads.cleanuparrUnresponsive', { count: (cleanuparr.health ?? []).filter((h) => !h.isHealthy).length })}</span>
                  )}
                </span>
                <span className="text-indigo-400 font-bold underline ml-0.5">{t('downloads.view')}</span>
              </div>
            )}
          </div>
        </div>

        {/* Vertical List limited to 5 */}
        <div className="flex flex-col gap-1.5 flex-1">
          {displayedDownloads.length === 0 ? (
            <div className="py-4 text-center text-xs text-[var(--muted)]">
              {filter === 'seeding'
                ? t('downloads.empty.seeding')
                : filter === 'downloading'
                ? t('downloads.empty.downloading')
                : t('downloads.empty.all')}
            </div>
          ) : (
            visibleDownloads.map((item) => {
              const isPaused = item.status === 'paused';
              const isSeeding = item.status === 'seeding';
              const eta = formatEta(item.etaSeconds, item.status);

              return (
                <div
                  key={item.id}
                  className="bg-transparent hover:bg-[var(--surface-2)] border border-transparent hover:border-[var(--border)] rounded-lg px-2.5 py-1.5 flex items-center gap-2.5 transition-all group"
                >
                  {/* Status / Client Badge (No transmission, No TORRENT) */}
                  {(isSeeding || (item.client && item.client !== 'transmission')) && (
                    <div className="flex items-center gap-1 flex-shrink-0">
                      {item.client && item.client !== 'transmission' && (
                        <span
                          className={`text-[9.5px] font-extrabold px-1.5 py-0.5 rounded uppercase ${
                            item.client === 'radarr'
                              ? 'bg-amber-500 text-black'
                              : item.client === 'qbittorrent'
                                ? 'bg-blue-500 text-white'
                                : item.client === 'sabnzbd'
                                  ? 'bg-yellow-400 text-black'
                                  : 'bg-cyan-500 text-black'
                          }`}
                        >
                          {item.client === 'qbittorrent' ? 'qBit' : item.client === 'sabnzbd' ? 'SABnzbd' : item.client}
                        </span>
                      )}
                      {isSeeding && (
                        <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-purple-500/25 text-purple-300 border border-purple-500/30 flex items-center gap-0.5">
                          <span className="material-symbols-rounded text-[11px]">upload</span>
                          {t('downloads.seedBadge')}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Main Info */}
                  <div className="flex-1 min-w-0 flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--ink)] truncate" title={item.title}>
                        {item.title}
                      </span>
                      {item.problem && (
                        <span
                          role="img"
                          aria-label={item.problem.message}
                          title={item.problem.message}
                          className={`material-symbols-rounded text-sm flex-shrink-0 ${item.problem.level === 'error' ? 'text-red-400' : 'text-amber-400'}`}
                        >
                          {item.problem.level === 'error' ? 'error' : 'warning'}
                        </span>
                      )}
                      <span className="text-[10.5px] text-[var(--muted)] font-mono whitespace-nowrap flex-shrink-0">
                        {formatItemSpeed(item)} {eta && `• ${eta}`}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="flex-1 h-1 bg-[var(--border)] rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            isPaused
                              ? 'bg-neutral-500'
                              : isSeeding
                              ? 'bg-gradient-to-r from-indigo-500 to-purple-400'
                              : 'bg-gradient-to-r from-blue-500 to-emerald-400'
                          }`}
                          style={{ width: `${item.progress}%` }}
                        />
                      </div>
                      <span
                        className={`font-mono text-[10.5px] font-bold w-16 text-right ${
                          isPaused
                            ? 'text-neutral-500'
                            : isSeeding
                            ? 'text-purple-400'
                            : 'text-emerald-400'
                        }`}
                      >
                        {isSeeding ? t('downloads.seed100') : `${item.progress}%`}
                      </span>
                    </div>
                  </div>

                  {/* Action Controls */}
                  <div className="flex items-center gap-1 flex-shrink-0">
                    {/* Priority Toggle */}
                    <button
                      type="button"
                      className="w-6 h-6 rounded flex items-center justify-center text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-2)] transition-all cursor-pointer"
                      onClick={() => onCyclePriority(item.id, item.priority)}
                      title={t('downloads.priorityTitle', {
                        priority: t(`downloads.priority.${item.priority}`),
                      })}
                    >
                      <span
                        className={`material-symbols-rounded text-sm ${
                          item.priority === 'high'
                            ? 'text-emerald-400'
                            : item.priority === 'normal'
                            ? 'text-[var(--ink)]'
                            : 'text-[var(--muted)]'
                        }`}
                      >
                        {item.priority === 'high'
                          ? 'keyboard_double_arrow_up'
                          : item.priority === 'normal'
                          ? 'arrow_upward'
                          : 'arrow_downward'}
                      </span>
                    </button>

                    {/* Pause / Resume Button */}
                    <button
                      type="button"
                      className="w-6 h-6 rounded flex items-center justify-center text-[var(--muted)] hover:text-amber-400 hover:bg-amber-400/10 transition-all cursor-pointer"
                      onClick={() => onTogglePause(item.id, isPaused)}
                      title={isPaused ? t('downloads.resumeTask') : isSeeding ? t('downloads.pauseSeeding') : t('downloads.pauseDownload')}
                    >
                      <span className="material-symbols-rounded text-sm">
                        {isPaused ? 'play_arrow' : 'pause'}
                      </span>
                    </button>

                    {/* Cancel / Delete Button */}
                    <button
                      type="button"
                      className="w-6 h-6 rounded flex items-center justify-center text-[var(--muted)] hover:text-red-400 hover:bg-red-400/10 transition-all cursor-pointer"
                      onClick={() => onCancel(item.id)}
                      title={isSeeding ? t('downloads.removeTorrent') : t('downloads.cancelDownload')}
                    >
                      <span className="material-symbols-rounded text-sm">close</span>
                    </button>
                  </div>
                </div>
              );
            })
          )}

          {/* Button to open full downloads modal if more than 5 */}
          {displayedDownloads.length > 5 && (
            <button
              type="button"
              className="mt-1 w-full py-1.5 px-3 rounded-lg bg-[var(--surface-2)] hover:bg-[var(--surface-3,var(--surface))] border border-[var(--border)] text-xs font-semibold text-[var(--ink)] flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-sm group"
              onClick={() => setIsModalOpen(true)}
            >
              <span className="material-symbols-rounded text-sm text-cyan-400 group-hover:scale-110 transition-transform">
                cloud_download
              </span>
              <span>{t('downloads.viewAll', { count: displayedDownloads.length })}</span>
            </button>
          )}
        </div>
      </div>

      {/* Full Downloads Modal */}
      {isModalOpen && (
        <FullDownloadsModal
          downloads={downloads}
          cleanuparr={cleanuparr}
          onTogglePause={onTogglePause}
          onCyclePriority={onCyclePriority}
          onCancel={onCancel}
          onToggleAll={onToggleAll}
          onClose={() => setIsModalOpen(false)}
        />
      )}
    </>
  );
}
