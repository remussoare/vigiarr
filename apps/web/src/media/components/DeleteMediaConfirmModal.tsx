import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { MediaItem } from '@vigiarr/shared';

interface DeleteMediaConfirmModalProps {
  item: MediaItem;
  onConfirm: (options: { deleteFiles: boolean; deleteSeries?: boolean }) => void;
  onCancel: () => void;
  isDeleting?: boolean;
}

export function DeleteMediaConfirmModal({
  item,
  onConfirm,
  onCancel,
  isDeleting = false,
}: DeleteMediaConfirmModalProps) {
  const { t } = useTranslation('media');
  const isTv = item.type === 'tv';
  const [deleteFiles, setDeleteFiles] = useState(true);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isDeleting) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel, isDeleting]);

  const modalContent = (
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-black/75 backdrop-blur-md animate-in fade-in duration-200"
      onClick={(e) => e.target === e.currentTarget && !isDeleting && onCancel()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isTv ? t('delete.titleSeries') : t('delete.titleMovie')}
        className="relative w-full max-w-md bg-surface text-ink border border-red-500/30 rounded-2xl shadow-2xl overflow-hidden p-6 flex flex-col gap-5"
      >
        {/* Header Icon & Title */}
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-full bg-red-500/15 border border-red-500/30 flex items-center justify-center text-red-500 shrink-0">
            <span className="material-symbols-rounded text-2xl">delete_forever</span>
          </div>
          <div>
            <h3 className="text-lg font-bold text-ink">
              {isTv ? t('delete.titleSeries') : t('delete.titleMovie')}
            </h3>
            <p className="text-xs text-muted mt-0.5">
              {t('delete.subtitle')}
            </p>
          </div>
        </div>

        {/* Media Preview Card */}
        <div className="flex items-center gap-3.5 p-3 rounded-xl bg-surface-2 border border-border">
          {item.poster ? (
            <img
              src={item.poster}
              alt=""
              className="w-12 h-16 object-cover rounded-lg shrink-0 bg-surface"
            />
          ) : (
            <div className="w-12 h-16 bg-surface rounded-lg flex items-center justify-center shrink-0 border border-border">
              <span className="material-symbols-rounded text-muted">movie</span>
            </div>
          )}
          <div className="min-w-0 flex-1">
            <h4 className="text-sm font-bold text-ink truncate">{item.title}</h4>
            <div className="flex items-center gap-2 text-xs text-muted mt-0.5">
              <span>{item.year || ''}</span>
              {isTv && item.episodesCount && (
                <span className="font-semibold text-purple-500">
                  • {t('delete.episodes', { count: item.episodesCount })}
                </span>
              )}
              {item.specs?.size && <span>• {item.specs.size}</span>}
            </div>
          </div>
        </div>

        {/* Series vs Movie Explanation & File Deletion Option */}
        <div className="flex flex-col gap-3">
          {isTv ? (
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-ink leading-relaxed">
              <span className="font-bold text-amber-500 block mb-0.5">{t('delete.seriesNoteTitle')}</span>
              {t('delete.seriesNote')}
            </div>
          ) : null}

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-surface-2 border border-border cursor-pointer hover:bg-surface-3 transition-colors">
            <input
              type="checkbox"
              checked={deleteFiles}
              onChange={(e) => setDeleteFiles(e.target.checked)}
              className="mt-0.5 w-4 h-4 rounded accent-red-600"
            />
            <div className="text-xs">
              <span className="font-bold text-ink block">
                {t('delete.filesLabel')}
              </span>
              <span className="text-muted">
                {deleteFiles
                  ? t('delete.filesOn')
                  : t('delete.filesOff')}
              </span>
            </div>
          </label>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center justify-end gap-3 pt-2 border-t border-border">
          <button
            type="button"
            className="px-4 py-2 rounded-xl text-xs font-semibold text-ink bg-surface-2 hover:bg-surface-3 border border-border transition-all cursor-pointer"
            onClick={onCancel}
            disabled={isDeleting}
          >
            {t('delete.cancel')}
          </button>
          <button
            type="button"
            className="px-4 py-2 rounded-xl text-xs font-bold text-white bg-red-600 hover:bg-red-500 shadow-lg shadow-red-900/30 transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            onClick={() => onConfirm({ deleteFiles, deleteSeries: true })}
            disabled={isDeleting}
          >
            {isDeleting ? (
              <>
                <span className="material-symbols-rounded text-sm animate-spin">progress_activity</span>
                <span>{t('delete.deleting')}</span>
              </>
            ) : (
              <>
                <span className="material-symbols-rounded text-sm">delete</span>
                <span>{t('delete.confirm')}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
