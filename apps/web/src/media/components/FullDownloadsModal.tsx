import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { CleanuparrNotice, DownloadItem, DownloadPriority } from '@vigiarr/shared';
import { useFormat } from '../../i18n/useFormat';

interface FullDownloadsModalProps {
  downloads: DownloadItem[];
  cleanuparr?: CleanuparrNotice;
  onTogglePause: (id: string, isPaused: boolean) => void;
  onCyclePriority: (id: string, currentPriority: DownloadPriority) => void;
  onCancel: (id: string) => void;
  onToggleAll: () => void;
  onClose: () => void;
}

export function FullDownloadsModal({
  downloads,
  cleanuparr: _cleanuparr,
  onTogglePause,
  onCyclePriority,
  onCancel,
  onToggleAll,
  onClose,
}: FullDownloadsModalProps) {
  const { t } = useTranslation('media');
  const fmt = useFormat();
  const [filter, setFilter] = useState<'all' | 'downloading' | 'seeding'>('all');
  const [searchTerm, setSearchTerm] = useState('');

  const downloadingItems = downloads.filter((d) => d.status === 'downloading' || d.status === 'queued');
  const seedingItems = downloads.filter((d) => d.status === 'seeding');
  const allPaused = downloads.length > 0 && downloads.every((d) => d.status === 'paused');

  const totalDownBytesPerSec = downloads
    .filter((d) => d.status === 'downloading')
    .reduce((acc, curr) => acc + (curr.speedBytesPerSec || 0), 0);

  const totalUpBytesPerSec = downloads
    .filter((d) => d.status === 'seeding')
    .reduce((acc, curr) => acc + (curr.speedBytesPerSec || 0), 0);

  const formatSpeedMb = (bytesPerSec?: number) => {
    if (!bytesPerSec || bytesPerSec <= 0) return '0 KB/s';
    const mb = bytesPerSec / (1024 * 1024);
    if (mb >= 1) return `${fmt.number(mb, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB/s`;
    return `${Math.round(bytesPerSec / 1024)} KB/s`;
  };

  const speedDisplay =
    totalDownBytesPerSec > 0 && totalUpBytesPerSec > 0
      ? `↓ ${formatSpeedMb(totalDownBytesPerSec)}  ↑ ${formatSpeedMb(totalUpBytesPerSec)}`
      : totalDownBytesPerSec > 0
      ? `↓ ${formatSpeedMb(totalDownBytesPerSec)}`
      : totalUpBytesPerSec > 0
      ? `↑ ${formatSpeedMb(totalUpBytesPerSec)}`
      : '0 KB/s';

  const formatItemSpeed = (item: DownloadItem) => {
    if (item.status === 'paused') {
      const sz =
        item.downloadedFormatted && item.sizeFormatted
          ? ` (${item.downloadedFormatted} / ${item.sizeFormatted})`
          : item.sizeFormatted
            ? ` (${item.sizeFormatted})`
            : '';
      return `${t('downloads.pausedItem')}${sz}`;
    }
    if (item.status === 'seeding') {
      const up = item.speedBytesPerSec && item.speedBytesPerSec > 0 ? `↑ ${formatSpeedMb(item.speedBytesPerSec)}` : t('downloads.seeding');
      const sz = item.sizeFormatted ? ` (${item.sizeFormatted})` : '';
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

  const filtered = downloads.filter((d) => {
    if (filter === 'downloading' && !(d.status === 'downloading' || d.status === 'queued')) return false;
    if (filter === 'seeding' && d.status !== 'seeding') return false;
    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase().trim();
      return (d.title && d.title.toLowerCase().includes(q)) || (d.rawTitle && d.rawTitle.toLowerCase().includes(q));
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
        aria-label={t('downloads.title')}
        className="relative w-full max-w-3xl bg-surface text-ink border border-border rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh]"
      >
        {/* Header */}
        <div className="p-5 border-b border-border flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <span className="material-symbols-rounded text-cyan-500 text-xl">cloud_download</span>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-ink leading-tight">
                  {t('downloads.title')}
                </h2>
                <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-500 border border-emerald-500/25">
                  {speedDisplay}
                </span>
              </div>
              <span className="text-xs text-muted font-mono">
                {t('downloads.queueSummary', { count: downloads.length, downloading: downloadingItems.length, seeding: seedingItems.length })}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {downloads.length > 0 && (
              <button
                type="button"
                className="inline-flex items-center gap-1.5 bg-surface-2 hover:bg-surface-3 border border-border rounded-lg px-2.5 py-1 text-xs font-semibold text-ink transition-all cursor-pointer"
                onClick={onToggleAll}
                title={allPaused ? t('downloads.resumeAllTitle') : t('downloads.pauseAllTitle')}
              >
                <span className="material-symbols-rounded text-sm">
                  {allPaused ? 'play_arrow' : 'pause'}
                </span>
                <span>{allPaused ? t('downloads.resumeAll') : t('downloads.pauseAll')}</span>
              </button>
            )}

            <button
              type="button"
              className="w-8 h-8 rounded-full bg-surface-2 hover:bg-surface-3 text-muted hover:text-ink flex items-center justify-center border border-border transition-all cursor-pointer"
              onClick={onClose}
              title={t('close')}
            >
              <span className="material-symbols-rounded text-base">close</span>
            </button>
          </div>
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
              {t('downloads.filter.all', { count: downloads.length })}
            </button>
            <button
              type="button"
              className={`px-3 py-1 rounded-full font-medium transition-all cursor-pointer ${
                filter === 'downloading'
                  ? 'bg-selected-bg text-selected-ink font-bold'
                  : 'text-muted hover:text-ink'
              }`}
              onClick={() => setFilter('downloading')}
            >
              {t('downloads.filter.downloading', { count: downloadingItems.length })}
            </button>
            <button
              type="button"
              className={`px-3 py-1 rounded-full font-medium transition-all cursor-pointer ${
                filter === 'seeding'
                  ? 'bg-selected-bg text-selected-ink font-bold'
                  : 'text-muted hover:text-ink'
              }`}
              onClick={() => setFilter('seeding')}
            >
              {t('downloads.filter.seeding', { count: seedingItems.length })}
            </button>
          </div>

          {/* Search Input */}
          <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
            <span className="material-symbols-rounded absolute left-2.5 top-1/2 -translate-y-1/2 text-muted text-base">
              search
            </span>
            <input
              type="text"
              placeholder={t('downloads.searchPlaceholder')}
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
              <span className="material-symbols-rounded text-3xl text-muted">cloud_off</span>
              <span>{t('downloads.noResults')}</span>
            </div>
          ) : (
            filtered.map((item) => {
              const isPaused = item.status === 'paused';
              const isSeeding = item.status === 'seeding';
              const eta = formatEta(item.etaSeconds, item.status);

              return (
                <div
                  key={item.id}
                  className="pt-2 first:pt-0 bg-transparent hover:bg-surface-2 rounded-lg p-2.5 flex items-center gap-2.5 transition-all group"
                >
                  {/* Status / Client Badge */}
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
                        <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-purple-500/15 text-purple-500 border border-purple-500/30 flex items-center gap-0.5">
                          <span className="material-symbols-rounded text-[11px]">upload</span>
                          {t('downloads.seedBadge')}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Main Info */}
                  <div className="flex-1 min-w-0 flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-ink truncate" title={item.title}>
                        {item.title}
                      </span>
                      <span className="text-[10.5px] text-muted font-mono whitespace-nowrap flex-shrink-0">
                        {formatItemSpeed(item)} {eta && `• ${eta}`}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="flex-1 h-1 bg-surface-3 rounded-full overflow-hidden">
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
                            ? 'text-muted'
                            : isSeeding
                            ? 'text-purple-500'
                            : 'text-emerald-500'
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
                      className="w-6 h-6 rounded flex items-center justify-center text-muted hover:text-ink hover:bg-surface-2 transition-all cursor-pointer"
                      onClick={() => onCyclePriority(item.id, item.priority)}
                      title={t('downloads.priorityTitle', {
                        priority: t(`downloads.priority.${item.priority}`),
                      })}
                    >
                      <span
                        className={`material-symbols-rounded text-sm ${
                          item.priority === 'high'
                            ? 'text-emerald-500'
                            : item.priority === 'normal'
                            ? 'text-ink'
                            : 'text-muted'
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
                      className="w-6 h-6 rounded flex items-center justify-center text-muted hover:text-amber-500 hover:bg-amber-500/10 transition-all cursor-pointer"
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
                      className="w-6 h-6 rounded flex items-center justify-center text-muted hover:text-red-500 hover:bg-red-500/10 transition-all cursor-pointer"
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
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
