import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { CleanuparrBreakdown, CleanuparrNotice } from '@vigiarr/shared';
import { describeBreakdown } from '../cleanuparr-text';
import { useFormat } from '../../i18n/useFormat';

interface CleanuparrModalProps {
  notice: CleanuparrNotice;
  onClose: () => void;
}

const when = (iso: string | null | undefined, dateTime: (v: number) => string) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? dateTime(t) : '—';
};

function Counter({ icon, title, data, extra }: { icon: string; title: string; data?: CleanuparrBreakdown; extra?: string }) {
  const { t } = useTranslation('media');
  return (
    <div className="flex items-start gap-2.5 text-xs">
      <span className="material-symbols-rounded text-emerald-400 text-lg">{icon}</span>
      <div className="flex-1 min-w-0">
        <div className="flex items-baseline justify-between gap-2">
          <span className="font-semibold text-ink">{title}</span>
          <span className="font-mono font-bold text-ink">{data?.total ?? 0}</span>
        </div>
        <p className="text-muted">{data?.total ? describeBreakdown(data) : t('cleanuparr.nothing')}{extra}</p>
      </div>
    </div>
  );
}

/** What Cleanuparr reports (counters only, no titles), its jobs and the health of its clients. */
export function CleanuparrModal({ notice, onClose }: CleanuparrModalProps) {
  const { t } = useTranslation('media');
  const fmt = useFormat();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const live = notice.live === true;
  const sick = (notice.health ?? []).filter((h) => !h.isHealthy);
  const modalContent = (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-in fade-in duration-200" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Cleanuparr" className="relative w-full max-w-lg max-h-[90vh] overflow-y-auto bg-surface text-ink border border-border rounded-2xl shadow-2xl p-6 flex flex-col gap-5">
        <div className="flex items-center justify-between border-b border-border pb-3">
          <div className="flex items-center gap-2.5">
            <span className="material-symbols-rounded text-emerald-500 text-2xl">cleaning_services</span>
            <div>
              <h2 className="text-base font-bold text-ink">{t('cleanuparr.title')}</h2>
              <span className="text-xs text-muted">
                {live ? t('cleanuparr.subtitleLive', { hours: notice.timeframeHours ?? '—' }) : t('cleanuparr.subtitle')}
              </span>
            </div>
          </div>
          <button
            type="button"
            className="w-7 h-7 rounded-full bg-surface-2 hover:bg-surface-3 text-muted hover:text-ink border border-border flex items-center justify-center transition-all cursor-pointer"
            onClick={onClose}
            title={t('cleanuparr.close')}
          >
            <span className="material-symbols-rounded text-sm">close</span>
          </button>
        </div>

        {notice.error && (
          <p role="alert" className="text-xs text-amber-500 bg-amber-500/10 border border-amber-500/30 rounded-xl p-3">{notice.error}</p>
        )}

        {live ? (
          <>
            <div className="flex flex-col gap-3 bg-surface-2 border border-border rounded-xl p-4">
              <Counter icon="delete_sweep" title={t('cleanuparr.removals')} data={notice.removals} />
              <Counter icon="cleaning_services" title={t('cleanuparr.cleaned')} data={notice.cleaned} />
              <Counter icon="gavel" title={t('cleanuparr.strikes')} data={notice.strikes} extra={notice.strikes?.recovered ? t('cleanuparr.recovered', { count: notice.strikes.recovered }) : ''} />
            </div>

            <div className="flex flex-col gap-2 bg-surface-2 border border-border rounded-xl p-4">
              <span className="text-[11px] font-bold text-muted">{t('cleanuparr.jobs')}</span>
              {(notice.jobs ?? []).map((j) => (
                <div key={j.id} className="flex items-center justify-between gap-3 text-xs">
                  <span className="text-ink capitalize">{j.label}</span>
                  <span className="text-muted font-mono text-right">
                    {j.failed > 0 && <span className="text-red-500 font-bold">{t('cleanuparr.failed', { count: j.failed })} · </span>}
                    {t('cleanuparr.lastNext', { last: when(j.lastRunAt, fmt.dateTime), next: when(j.nextRunAt, fmt.dateTime) })}
                  </span>
                </div>
              ))}
            </div>

            <div className="flex flex-col gap-2 bg-surface-2 border border-border rounded-xl p-4">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-muted">{t('cleanuparr.health')}</span>
                <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${sick.length ? 'bg-red-500/15 text-red-500 border border-red-500/30' : 'bg-emerald-500/15 text-emerald-500 border border-emerald-500/30'}`}>
                  {sick.length ? t('cleanuparr.unresponsive', { count: sick.length }) : t('cleanuparr.allResponding')}
                </span>
              </div>
              {(notice.health ?? []).map((h) => (
                <div key={h.id} className="flex items-start justify-between gap-3 text-xs">
                  <span className="text-ink">{h.name}<span className="text-muted"> · {h.type}</span></span>
                  {h.isHealthy ? <span className="text-emerald-500">OK</span> : <span className="text-red-500 text-right">{h.errorMessage || t('cleanuparr.noResponse')}</span>}
                </div>
              ))}
            </div>
          </>
        ) : (
          !notice.error && (
            <div className="flex flex-col gap-1 bg-surface-2 border border-border rounded-xl p-4">
              <span className="text-[11px] font-bold text-muted">{t('cleanuparr.lastNotice')}</span>
              <p className="text-xs text-ink font-mono bg-surface p-2.5 rounded-lg border border-border">{notice.lastMessage}</p>
            </div>
          )
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
          <button
            type="button"
            className="px-3 py-1.5 rounded-lg text-xs font-semibold text-muted hover:text-ink hover:bg-surface-2 transition-all cursor-pointer"
            onClick={onClose}
          >
            {t('cleanuparr.close')}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
