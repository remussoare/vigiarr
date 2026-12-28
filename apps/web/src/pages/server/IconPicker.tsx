import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../api';
import { errorMsg } from './ContainerBits';
import type { ContainerView } from './types';

interface Hit {
  slug: string;
  url: string;
}

/** dashboard-icons slug derived from the image, to preload the search. */
const imageSlug = (image: string) => (image.split('@')[0].split('/').pop() ?? image).split(':')[0].toLowerCase();

/**
 * Icon picker (dashboard-icons): opens with the image name, lets you choose one
 * and downloads it into the panel; or go back to the image's automatic icon.
 */
export function IconPicker({ c, onClose, onPicked }: { c: ContainerView; onClose: () => void; onPicked: (icon: string | null) => void }) {
  const { t } = useTranslation('containers');
  const qc = useQueryClient();
  const [q, setQ] = useState(imageSlug(c.image));
  const [deb, setDeb] = useState(imageSlug(c.image));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => setDeb(q.trim()), 250);
    return () => clearTimeout(timer);
  }, [q]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);

  const { data, isFetching } = useQuery({
    queryKey: ['icon-search', deb],
    queryFn: () => api<{ results: Hit[] }>(`/admin/docker/icons/search?q=${encodeURIComponent(deb)}`),
    enabled: deb.length > 0,
    staleTime: 5 * 60_000,
  });
  const results = data?.results ?? [];

  async function send(json: unknown, done: (icon: string | null) => void) {
    setBusy(true);
    setErr('');
    try {
      const r = await api<{ icon: string | null }>(`/admin/docker/containers/${encodeURIComponent(c.name)}/icon`, { method: 'POST', json });
      qc.invalidateQueries({ queryKey: ['server', 'containers'] });
      done(r.icon);
      onClose();
    } catch (e) {
      setErr(e instanceof ApiError ? errorMsg(e.code) : t('iconPicker.failed'));
      setBusy(false);
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={t('iconPicker.title')} onClick={(e) => e.stopPropagation()} className="bg-surface text-ink border border-border rounded-card p-5 w-full max-w-2xl max-h-[85vh] flex flex-col gap-3 shadow-xl" style={{ background: 'var(--menu-bg, var(--surface))', color: 'var(--ink)' }}>
        <div className="flex items-center gap-2">
          <h3 className="font-semibold text-lg text-ink">{t('iconPicker.title')}</h3>
          <button type="button" aria-label={t('iconPicker.close')} onClick={onClose} className="ml-auto w-8 h-8 rounded-full grid place-items-center text-muted hover:bg-surface-2"><span aria-hidden className="ms">close</span></button>
        </div>
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('iconPicker.placeholder')} className="h-11 rounded-xl bg-surface-2 border border-border px-3 text-sm" />
        <div className="flex-1 overflow-y-auto grid grid-cols-[repeat(auto-fill,minmax(84px,1fr))] gap-2 pr-1 content-start min-h-[8rem]">
          {results.map((r) => (
            <button key={r.slug} type="button" disabled={busy} onClick={() => send({ slug: r.slug }, onPicked)} title={r.slug} className="flex flex-col items-center gap-1 p-2 rounded-xl border border-border hover:bg-surface-2 disabled:opacity-50">
              <img src={r.url} alt="" loading="lazy" className="w-10 h-10 object-contain" />
              <span className="text-[11px] text-muted truncate w-full text-center">{r.slug}</span>
            </button>
          ))}
          {!isFetching && deb.length > 0 && results.length === 0 && <p className="c-sub col-span-full py-6 text-center">{t('iconPicker.noResults', { query: deb })}</p>}
          {deb.length === 0 && <p className="c-sub col-span-full py-6 text-center">{t('iconPicker.hint')}</p>}
        </div>
        <div className="flex items-center gap-2 flex-wrap border-t border-border pt-3">
          <button type="button" className="c-tab c-tab-act" disabled={busy} onClick={() => send({ auto: true }, onPicked)}><span aria-hidden className="ms">image</span>{t('iconPicker.useImage')}</button>
          {isFetching && <span className="c-sub">{t('iconPicker.searching')}</span>}
          {busy && <span className="c-sub">{t('iconPicker.downloading')}</span>}
          {err && <span role="alert" className="text-sm text-error">{err}</span>}
        </div>
      </div>
    </div>,
    document.body,
  );
}
