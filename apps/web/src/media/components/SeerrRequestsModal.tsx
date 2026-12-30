import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { SeerrRequestItem } from '@vigiarr/shared';
import { useFormat } from '../../i18n/useFormat';

interface SeerrRequestsModalProps {
  connected: boolean;
  requests: SeerrRequestItem[];
  isLoading?: boolean;
  busyId?: number | null;
  onApprove: (req: SeerrRequestItem) => void;
  onDecline: (req: SeerrRequestItem) => void;
  onCancel: (req: SeerrRequestItem) => void;
  onClose: () => void;
}

export function SeerrRequestsModal({
  connected,
  requests,
  isLoading = false,
  busyId = null,
  onApprove,
  onDecline,
  onCancel,
  onClose,
}: SeerrRequestsModalProps) {
  const { t } = useTranslation('media');
  const fmt = useFormat();
  const [filter, setFilter] = useState<'all' | 'pending' | 'approved' | 'declined'>('all');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const pendingCount = requests.filter((r) => r.status === 1).length;
  const approvedCount = requests.filter((r) => r.status === 2).length;
  const declinedCount = requests.filter((r) => r.status === 3).length;

  const filtered = requests.filter((r) => {
    if (filter === 'pending') return r.status === 1;
    if (filter === 'approved') return r.status === 2;
    if (filter === 'declined') return r.status === 3;
    return true;
  });

  const statusBadge = (status: number) => {
    if (status === 1) {
      return {
        label: t('requests.status.pending'),
        cls: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
      };
    }
    if (status === 2) {
      return {
        label: t('requests.status.approved'),
        cls: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
      };
    }
    return {
      label: t('requests.status.declined'),
      cls: 'bg-red-500/15 text-red-400 border-red-500/30',
    };
  };

  const content = (
    <div
      className="fixed inset-0 z-[9998] flex items-center justify-center p-4 bg-black/75 backdrop-blur-md animate-in fade-in duration-200"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('requests.title')}
        className="relative w-full max-w-2xl bg-surface text-ink border border-border rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh]"
      >
        {/* Header */}
        <div className="p-5 border-b border-border flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <span className="material-symbols-rounded text-cyan-400 text-xl">inbox</span>
            <div>
              <h2 className="text-base font-bold text-ink leading-tight">{t('requests.title')}</h2>
              <span className="text-xs text-muted">{t('requests.subtitle')}</span>
            </div>
          </div>
          <button
            type="button"
            className="w-8 h-8 rounded-full bg-surface-2 hover:bg-surface-3 text-muted hover:text-ink flex items-center justify-center border border-border transition-all cursor-pointer"
            onClick={onClose}
            aria-label={t('close')}
            title={t('close')}
          >
            <span className="material-symbols-rounded text-base">close</span>
          </button>
        </div>

        {/* Filter bar */}
        {connected && (
          <div className="px-5 py-3 border-b border-border bg-surface-2 flex flex-wrap items-center gap-1.5">
            {(
              [
                { key: 'all', label: t('requests.filter.all', { count: requests.length }) },
                { key: 'pending', label: t('requests.filter.pending', { count: pendingCount }) },
                { key: 'approved', label: t('requests.filter.approved', { count: approvedCount }) },
                { key: 'declined', label: t('requests.filter.declined', { count: declinedCount }) },
              ] as const
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                className={`px-3 py-1 rounded-full text-xs font-medium transition-all cursor-pointer ${
                  filter === tab.key
                    ? 'bg-[var(--selected-bg)] text-[var(--selected-ink)] font-bold'
                    : 'text-muted hover:text-ink bg-surface border border-border'
                }`}
                onClick={() => setFilter(tab.key)}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}

        {/* Body */}
        <div className="p-4 overflow-y-auto flex flex-col gap-2 flex-1">
          {isLoading ? (
            <div className="py-10 text-center text-xs text-muted flex items-center justify-center gap-2">
              <span className="material-symbols-rounded animate-spin text-base">progress_activity</span>
              <span>{t('requests.loading')}</span>
            </div>
          ) : !connected ? (
            <div className="py-10 text-center text-xs text-muted">{t('requests.notConnected')}</div>
          ) : filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-muted">{t('requests.empty')}</div>
          ) : (
            filtered.map((req) => {
              const badge = statusBadge(req.status);
              const isBusy = busyId === req.id;
              const dateMs = req.createdAt ? Date.parse(req.createdAt) : NaN;
              const dateLabel = Number.isFinite(dateMs) ? fmt.dateTime(dateMs) : '';

              return (
                <div
                  key={req.id}
                  className="rounded-xl border border-border bg-surface-2/60 p-3 flex items-center gap-3"
                >
                  {req.poster ? (
                    <img
                      src={req.poster}
                      alt={req.title}
                      className="w-10 h-14 rounded-lg object-cover shrink-0 bg-surface"
                    />
                  ) : (
                    <div className="w-10 h-14 rounded-lg bg-surface border border-border flex items-center justify-center shrink-0 text-muted">
                      <span className="material-symbols-rounded text-lg">
                        {req.mediaType === 'tv' ? 'tv' : 'movie'}
                      </span>
                    </div>
                  )}

                  <div className="flex-1 min-w-0 flex flex-col gap-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-ink truncate">
                        {req.title}
                        {req.year ? ` (${req.year})` : ''}
                      </span>
                      <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-surface border border-border text-muted">
                        {req.mediaType === 'tv' ? t('card.type.series') : t('card.type.movie')}
                      </span>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${badge.cls}`}>
                        {badge.label}
                      </span>
                    </div>
                    <div className="text-xs text-muted flex items-center gap-2 flex-wrap">
                      <span>{t('requests.requestedBy', { name: req.requestedBy.displayName })}</span>
                      {dateLabel && (
                        <>
                          <span>·</span>
                          <span>{dateLabel}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {req.canModerate && req.status === 1 && (
                      <>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onApprove(req)}
                          className="h-8 px-2.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-400 border border-emerald-500/30 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <span className="material-symbols-rounded text-sm">check</span>
                          <span>{t('requests.approve')}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onDecline(req)}
                          className="h-8 px-2.5 rounded-lg bg-red-500/15 hover:bg-red-500/25 text-red-400 border border-red-500/30 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <span className="material-symbols-rounded text-sm">close</span>
                          <span>{t('requests.decline')}</span>
                        </button>
                      </>
                    )}
                    {req.canCancel && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => onCancel(req)}
                        title={t('requests.cancel')}
                        aria-label={`${t('requests.cancel')} ${req.title}`}
                        className="h-8 w-8 rounded-lg bg-surface hover:bg-red-500/15 text-muted hover:text-red-400 border border-border flex items-center justify-center cursor-pointer disabled:opacity-50"
                      >
                        <span className="material-symbols-rounded text-sm">delete</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}
