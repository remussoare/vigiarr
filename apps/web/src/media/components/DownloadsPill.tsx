import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { CleanuparrNotice, DownloadItem, DownloadPriority } from '@vigiarr/shared';
import { useMediaMutations } from '../useMedia.js';
import { ActiveDownloadsWidget } from './ActiveDownloadsWidget.js';
import { CleanuparrModal } from './CleanuparrModal.js';

/** Interactive downloads pill (used in Home and Media). */
export function DownloadsPill({
  downloads,
  onClick,
  className = '',
}: {
  downloads: DownloadItem[];
  onClick: () => void;
  className?: string;
}) {
  const { t } = useTranslation('home');
  const downloading = downloads.filter((d) => d.status === 'downloading' || d.status === 'queued');
  const seeding = downloads.filter((d) => d.status === 'seeding');

  const totalDownBytes = downloading.reduce((sum, d) => sum + (d.speedBytesPerSec || 0), 0);
  const totalUpBytes = seeding.reduce((sum, d) => sum + (d.speedBytesPerSec || 0), 0);

  const formatSpeedMb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB/s`;

  const avgProgress = downloading.length > 0
    ? Math.round(downloading.reduce((sum, d) => sum + (d.progress || 0), 0) / downloading.length)
    : downloads.length > 0
    ? Math.round(downloads.reduce((sum, d) => sum + (d.progress || 0), 0) / downloads.length)
    : 0;

  const count = downloads.length;
  const isBusy = downloading.length > 0 || totalDownBytes > 0;
  const isIdle = count === 0;

  return (
    <button
      type="button"
      className={`dl-pill inline-flex items-center gap-1.5 h-9 px-3 rounded-xl border text-xs font-semibold transition-all cursor-pointer whitespace-nowrap bg-[var(--surface-2)] hover:bg-[var(--surface-3,var(--surface))] text-[var(--ink)] ${
        isBusy ? 'active border-cyan-500/40' : 'border-[var(--border)]'
      } ${className}`.trim()}
      onClick={onClick}
      title={t('downloads.pillTitle')}
      aria-label={t('downloads.pillAria', { count, down: formatSpeedMb(totalDownBytes), up: formatSpeedMb(totalUpBytes) })}
    >
      <span className="ms text-[18px] text-cyan-400" aria-hidden="true">cloud_download</span>
      <b className="dl-num font-bold tabular-nums">{count}</b>
      <span className="dl-sep text-[var(--muted)]">·</span>
      {isIdle ? (
        <span className="dl-stat font-mono text-[11.5px] text-[var(--muted)]">0 B/s</span>
      ) : (
        <>
          <span className="dl-stat font-mono text-[11.5px] inline-flex items-center gap-0.5">
            <span>↓ {formatSpeedMb(totalDownBytes)}</span>
            <b className="dl-pct hidden sm:inline font-bold text-cyan-400 ml-0.5">({avgProgress}%)</b>
          </span>
          <span className="dl-sep hidden sm:inline text-[var(--muted)]">·</span>
          <span className="dl-stat hidden sm:inline font-mono text-[11.5px]">
            <span>↑ {formatSpeedMb(totalUpBytes)}</span>
          </span>
        </>
      )}
    </button>
  );
}

/** Modal popup that reuses the ActiveDownloadsWidget. */
export function DownloadsDialog({
  downloads,
  cleanuparr,
  onClose,
}: {
  downloads: DownloadItem[];
  cleanuparr?: CleanuparrNotice;
  onClose: () => void;
}) {
  const { t } = useTranslation('home');
  const mutations = useMediaMutations();
  const [isCleanuparrOpen, setIsCleanuparrOpen] = useState(false);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isCleanuparrOpen) onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose, isCleanuparrOpen]);

  const allPaused = downloads.length > 0 && downloads.every((d) => d.status === 'paused');

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="relative w-full max-w-2xl bg-[var(--s1,var(--surface))] border border-[var(--line,var(--border))] rounded-2xl shadow-2xl p-5 sm:p-6 overflow-hidden flex flex-col gap-4 text-[var(--ink)]"
        role="dialog"
        aria-modal="true"
        aria-label={t('downloads.dialogAria')}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 right-4 w-8 h-8 rounded-full bg-surface-2 hover:bg-surface-3 border border-border flex items-center justify-center text-muted hover:text-ink transition-colors cursor-pointer"
          aria-label={t('downloads.close')}
          title={t('downloads.close')}
        >
          <span className="material-symbols-rounded text-lg">close</span>
        </button>

        <div className="pt-1">
          <ActiveDownloadsWidget
            downloads={downloads}
            cleanuparr={cleanuparr}
            onTogglePause={(id, isPaused) =>
              mutations.pauseMutation.mutate({ id, isPaused, title: downloads.find((d) => d.id === id)?.title })
            }
            onCyclePriority={(id, currentPriority: DownloadPriority) => {
              const nextPriority =
                currentPriority === 'normal'
                  ? 'high'
                  : currentPriority === 'high'
                  ? 'low'
                  : 'normal';
              mutations.priorityMutation.mutate({ id, priority: nextPriority });
            }}
            onCancel={(id) => mutations.cancelMutation.mutate({ id, title: downloads.find((d) => d.id === id)?.title })}
            onToggleAll={() => mutations.toggleAllMutation.mutate(!allPaused)}
            onOpenCleanuparr={() => setIsCleanuparrOpen(true)}
          />
        </div>

        {isCleanuparrOpen && cleanuparr && (
          <CleanuparrModal
            notice={cleanuparr}
            onClose={() => setIsCleanuparrOpen(false)}
          />
        )}
      </div>
    </div>,
    document.body
  );
}
