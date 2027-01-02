import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import i18n from '../../i18n';
import { useFormat } from '../../i18n/useFormat';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../api';
import { Button, Card, useConfirm } from '../../ui/kit';
import { fmtBytes } from '../../ui/format';
import { ago, errorMsg } from './ContainerBits';

type ImageItem = { id: string; tags: string[]; sizeBytes: number; inUse: boolean };
type VolumeItem = { name: string; sizeBytes: number; inUse: boolean; containers?: string[] };
type NetworkItem = { id: string; name: string; builtin: boolean; inUse: boolean };
type BackupItem = {
  container: string;
  image: string;
  createdAt: number;
  sizeBytes: number;
  version?: string;
  originalTag?: string | null;
};

type LeftoverItem = {
  name: string; kind: 'old' | 'task' | 'compose'; state: string; createdAt: number;
  base?: string; baseState?: string | null; actions: ('delete' | 'restore')[];
};

/** Docker status in plain words (if unknown, as is). */
const stateText = (s: string) => (i18n.exists(`docker-space:state.${s}`) ? i18n.t(`docker-space:state.${s}`) : s);

/** What each leftover is and which container it comes from, in plain language. */
function leftoverText(i: LeftoverItem, t: TFunction<'docker-space'>): string {
  const state = stateText(i.state);
  if (i.kind === 'old') {
    const cur = i.baseState ? t('leftovers.text.baseIs', { base: i.base, state: stateText(i.baseState) }) : t('leftovers.text.baseGone', { base: i.base });
    return t('leftovers.text.old', { state, current: cur });
  }
  if (i.kind === 'task') return i.createdAt > 0 ? t('leftovers.text.taskAge', { state, ago: ago(i.createdAt) }) : t('leftovers.text.task', { state });
  return t('leftovers.text.compose', { state, base: i.base });
}

const LEFT_ROW = 'grid grid-cols-[auto_minmax(0,1fr)_auto] lg:grid-cols-[40px_minmax(220px,1.6fr)_110px_210px] gap-x-2.5 items-center';

function LeftoversSection({ items, busy, onAct }: { items: LeftoverItem[]; busy: boolean; onAct: (i: LeftoverItem, a: 'delete' | 'restore') => void }) {
  const { t } = useTranslation('docker-space');
  return (
    <>
      <SectionTop
        title={t('leftovers.title')}
        summary={items.length ? t('leftovers.summary', { count: items.length }) : t('leftovers.none')}
      />
      <Card className="!p-3 sm:!p-4 flex flex-col gap-3">
        {items.length === 0 ? (
          <p className="c-sub">{t('leftovers.empty')}</p>
        ) : (
          <>
            <div className={`${LEFT_ROW} hidden lg:grid c-head px-2.5 pb-0.5`}>
              <span /><span>{t('leftovers.cols.container')}</span><span>{t('leftovers.cols.state')}</span><span />
            </div>
            <ul className="flex flex-col gap-1.5">
              {items.map((i) => (
                <li key={i.name} className={`${LEFT_ROW} item rounded-2xl px-2.5 py-2`}>
                  <span aria-hidden className="d-ico ms">{i.kind === 'old' ? 'history' : i.kind === 'task' ? 'build_circle' : 'content_copy'}</span>
                  <div className="min-w-0">
                    <div className="c-name truncate" title={i.name}>{i.name}</div>
                    <div className="c-sub">{leftoverText(i, t)}</div>
                    {i.actions.length === 0 && <div className="c-sub">{t('leftovers.manual')}</div>}
                  </div>
                  <span className={`d-chip ${i.state === 'running' ? 'd-chip-run' : 'd-chip-warn'} w-fit`}>{stateText(i.state)}</span>
                  <div className="flex gap-1.5 justify-end flex-wrap col-span-3 lg:col-span-1 mt-1 lg:mt-0">
                    {i.actions.includes('restore') && (
                      <button type="button" className="c-btn" disabled={busy} onClick={() => onAct(i, 'restore')} title={t('leftovers.restoreTitle', { base: i.base })}>
                        <span aria-hidden className="ms text-[16px]">restore</span>{t('leftovers.restore')}
                      </button>
                    )}
                    {i.actions.includes('delete') && (
                      <button type="button" className="c-btn" disabled={busy} onClick={() => onAct(i, 'delete')}>
                        <span aria-hidden className="ms text-[16px]">delete</span>{t('actions.delete')}
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="d-why">
          <span aria-hidden className="ms text-[20px]">info</span>
          <div>
            <b className="text-[13px]">{t('leftovers.volumesNote.title')}</b>
            <div className="c-sub">{t('leftovers.volumesNote.text')}</div>
          </div>
        </div>
      </Card>
    </>
  );
}

/** Create a network or a volume: centered popup with a name field. */
function CreateDialog({ kind, error, pending, onCreate, onClose }: {
  kind: 'network' | 'volume'; error?: string; pending: boolean;
  onCreate: (name: string) => void; onClose: () => void;
}) {
  const { t } = useTranslation('docker-space');
  const [name, setName] = useState('');
  const title = kind === 'network' ? t('create.network') : t('create.volume');
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (n) onCreate(n);
  };
  const body = (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()} className="bg-surface text-ink border border-border rounded-card p-5 w-full max-w-md flex flex-col gap-3 shadow-xl" style={{ background: 'var(--menu-bg, var(--surface))', color: 'var(--ink)' }}>
        <h3 className="font-semibold text-lg text-ink">{title}</h3>
        <form onSubmit={submit} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="text-muted">{t('create.nameHint')}</span>
            <input aria-label={t('create.name')} value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === 'network' ? t('create.networkPlaceholder') : t('create.volumePlaceholder')} maxLength={255} autoFocus
              className="h-11 rounded-xl bg-surface-2 border border-border px-3 text-ink font-mono outline-none focus:ring-2 focus:ring-[var(--selected-bg)]" />
          </label>
          {error && <p role="alert" className="text-sm text-error">{error}</p>}
          <div className="flex gap-2 justify-end mt-1">
            <button type="button" className="kit-btn h-9 px-4 rounded-full bg-surface-2 text-ink text-sm font-semibold" onClick={onClose}>{t('actions.cancel')}</button>
            <button type="submit" disabled={pending || !name.trim()} className="kit-btn kit-btn-pri h-9 px-4 rounded-full font-semibold text-sm disabled:opacity-50" style={{ background: 'var(--selected-bg)', color: 'var(--selected-ink)' }}>{t('create.submit')}</button>
          </div>
        </form>
      </div>
    </div>
  );
  return typeof document === 'undefined' ? body : createPortal(body, document.body);
}

/** Delete an orphan volume: centered popup; the name must be typed (deletes its data). */
function DeleteVolumeDialog({ name, error, pending, onDelete, onClose }: {
  name: string; error?: string; pending: boolean;
  onDelete: (typed: string) => void; onClose: () => void;
}) {
  const { t } = useTranslation('docker-space');
  const [typed, setTyped] = useState('');
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  const body = (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={t('deleteVolume.title', { name })} onClick={(e) => e.stopPropagation()} className="bg-surface text-ink border border-border rounded-card p-5 w-full max-w-md flex flex-col gap-3 shadow-xl" style={{ background: 'var(--menu-bg, var(--surface))', color: 'var(--ink)' }}>
        <h3 className="font-semibold text-lg min-w-0 break-words [overflow-wrap:anywhere] text-ink">{t('deleteVolume.title', { name })}</h3>
        <p className="text-sm text-muted">{t('deleteVolume.note')}</p>
        <label className="flex flex-col gap-1.5 text-sm">
          {t('deleteVolume.typeName')}
          <input aria-label={t('deleteVolume.typeName')} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={name} className="h-11 rounded-xl bg-surface-2 border border-border px-3 font-mono text-ink" autoFocus />
        </label>
        {error && <p role="alert" className="text-sm text-error">{error}</p>}
        <div className="flex gap-2 justify-end mt-1">
          <button type="button" className="kit-btn h-9 px-4 rounded-full bg-surface-2 text-ink text-sm font-semibold" onClick={onClose}>{t('actions.cancel')}</button>
          <button type="button" disabled={pending || typed !== name} onClick={() => onDelete(typed)} className="kit-btn h-9 px-4 rounded-full font-semibold text-sm disabled:opacity-40" style={{ background: 'var(--error)', color: '#ffffff' }}>{t('deleteVolume.confirm')}</button>
        </div>
      </div>
    </div>
  );
  return typeof document === 'undefined' ? body : createPortal(body, document.body);
}

/** Header of each section: large title + summary, with the action on the right. */
function SectionTop({ title, summary, action }: { title: string; summary: string; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end gap-3 justify-between">
      <div>
        <h3 className="c-title">{title}</h3>
        <div className="c-sub mt-0.5">{summary}</div>
      </div>
      {action}
    </div>
  );
}

/** Text search for the Space lists. */
function Search({ value, onChange, label, placeholder }: { value: string; onChange: (v: string) => void; label: string; placeholder: string }) {
  return (
    <label className="c-search">
      <span aria-hidden className="ms text-[18px] text-muted">search</span>
      <input aria-label={label} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

/** Filter by status with the sketch's segmented control (the active option, blue). */
function Seg<T extends string>({ label, options, value, onChange }: { label: string; options: readonly { id: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="c-seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={value === o.id} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

const shortId = (id: string) => `${id.replace(/^sha256:/, '').slice(0, 4)}…`;

/** Link to the image's repository (Docker Hub, GitHub/ghcr or the private registry). */
function repoUrl(tag: string): string | undefined {
  const name = tag.split(':')[0];
  const parts = name.split('/').filter(Boolean);
  const host = parts[0];
  if (!name || !host) return undefined;
  if (host.includes('.') || host.includes(':')) {
    if (host === 'ghcr.io' && parts.length >= 3) return `https://github.com/${parts[1]}/${parts[2]}/pkgs/container/${parts[2]}`;
    if (host === 'docker.io') return parts.length >= 3 ? `https://hub.docker.com/r/${parts[1]}/${parts[2]}` : `https://hub.docker.com/_/${parts[1]}`;
    return `https://${name}`;
  }
  return parts.length >= 2 ? `https://hub.docker.com/r/${parts[0]}/${parts[1]}` : `https://hub.docker.com/_/${parts[0]}`;
}

const IMG_ROW = 'grid grid-cols-[auto_minmax(0,1fr)_auto] lg:grid-cols-[40px_minmax(180px,1.5fr)_110px_130px_90px] gap-x-2.5 items-center';
const IMG_FILTERS = [{ id: 'all', label: 'filters.all' }, { id: 'used', label: 'filters.used' }, { id: 'unused', label: 'filters.unused' }] as const;
type ImgFilter = (typeof IMG_FILTERS)[number]['id'];

function ImagesSection({ images, unusedBytes, cacheBytes, backups, onClean, onRemove, onRollback }: {
  images: ImageItem[]; unusedBytes: number; cacheBytes: number;
  backups: { list: BackupItem[]; totalBytes: number };
  onClean: () => void; onRemove: (id: string, label: string) => void;
  onRollback?: (container: string) => void;
}) {
  const { t } = useTranslation('docker-space');
  const f10 = useFormat();
  const [q, setQ] = useState('');
  const [f, setF] = useState<ImgFilter>('all');
  const inUse = images.filter((i) => i.inUse).length;
  const totalBytes = images.reduce((a, i) => a + (i.sizeBytes ?? 0), 0);
  const list = images.filter((i) =>
    (!q.trim() || `${i.tags.join(' ')} ${i.id}`.toLowerCase().includes(q.trim().toLowerCase())) &&
    (f === 'all' || (f === 'used') === i.inUse));
  return (
    <>
      <SectionTop
        title={t('images.title')}
        summary={t('images.summary', { count: images.length, inUse, total: fmtBytes(totalBytes), unused: fmtBytes(unusedBytes), cache: fmtBytes(cacheBytes) })}
        action={<Button onClick={onClean}><span aria-hidden className="ms text-[18px]">cleaning_services</span>{t('images.clean')}</Button>}
      />
      <Card className="!p-3 sm:!p-4 flex flex-col gap-3">
        <div className="flex gap-2 flex-wrap items-center">
          <Search value={q} onChange={setQ} label={t('images.search')} placeholder={t('images.searchPlaceholder')} />
          <Seg label={t('images.filterAria')} options={IMG_FILTERS.map((o) => ({ id: o.id, label: t(o.label) }))} value={f} onChange={setF} />
          <span className="c-sub ml-auto">{t('showing', { shown: list.length, total: images.length })}</span>
        </div>
        <div className={`${IMG_ROW} hidden lg:grid c-head px-2.5 pb-0.5`}>
          <span /><span>{t('images.cols.tag')}</span><span className="text-right">{t('cols.size')}</span><span>{t('cols.state')}</span><span />
        </div>
        {list.length === 0 ? (
          <p className="c-sub">{q.trim() ? t('noResultsFor', { query: q.trim() }) : t('noResults')}</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {list.map((i) => {
              const tag = i.tags[0];
              const name = tag ? tag.split(':')[0] : `sha256:${shortId(i.id).slice(0, 4)}`;
              const url = tag ? repoUrl(tag) : undefined;
              const desc = [tag, `sha256:${shortId(i.id)}`, tag ? null : t('images.untagged')].filter(Boolean).join(' · ');
              return (
                <li key={i.id} className={`${IMG_ROW} item rounded-2xl px-2.5 py-2`}>
                  <span aria-hidden className="d-ico ms">image</span>
                  <div className="min-w-0">
                    {url
                      ? <a href={url} target="_blank" rel="noopener noreferrer" className="c-name truncate name-link block" title={t('images.open', { tag })}>{name}</a>
                      : <div className="c-name truncate">{name}</div>}
                    <div className="c-sub truncate" title={i.id}>
                      {desc}
                      <span className="lg:hidden"> · {fmtBytes(i.sizeBytes)} · {i.inUse ? t('status.inUse') : t('status.unused')}</span>
                    </div>
                  </div>
                  <span className="hidden lg:block text-right text-[12.5px] tabular-nums">{fmtBytes(i.sizeBytes)}</span>
                  <span className={`hidden lg:inline-flex d-chip ${i.inUse ? 'd-chip-run' : 'd-chip-ok'}`}>{i.inUse ? t('status.inUse') : t('status.unused')}</span>
                  <div className="flex justify-end">
                    {!i.inUse && <button type="button" className="c-btn" onClick={() => onRemove(i.id, tag ?? i.id)}>{t('actions.delete')}</button>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {backups.list.length > 0 && (
          <details className="text-sm mt-3 border-t border-[var(--border)] pt-3" open>
            <summary className="c-sub cursor-pointer font-semibold flex items-center gap-1.5 mb-2.5">
              <span aria-hidden className="ms text-[16px]">history</span>
              {t('images.backups', { count: backups.list.length, total: fmtBytes(backups.totalBytes) })}
            </summary>
            <ul className="flex flex-col gap-2">
              {backups.list.map((b) => {
                const dateStr = b.createdAt ? `${ago(b.createdAt)} (${f10.dateTime(b.createdAt)})` : t('images.unknownDate');
                const versionStr = b.version && b.version !== '—' ? b.version : b.originalTag ?? b.image;
                return (
                  <li key={`${b.container}-${b.image}`} className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-[var(--surface-2)] border border-[var(--border)] flex-wrap">
                    <div className="flex items-center gap-3 min-w-0">
                      <span aria-hidden className="ms text-muted text-[20px] p-2 rounded-xl bg-[var(--surface)]">history_toggle_off</span>
                      <div className="flex flex-col min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-[14px] text-[var(--ink)]">{b.container}</span>
                          <span className="text-xs px-2 py-0.5 rounded-full font-mono bg-indigo-500/10 text-indigo-400 border border-indigo-500/25 font-semibold">
                            {versionStr}
                          </span>
                        </div>
                        <div className="text-xs text-[var(--muted)] mt-0.5 flex items-center gap-1.5 flex-wrap">
                          <span>{t('images.copyCreated')} <b className="text-[var(--ink)] font-normal">{dateStr}</b></span>
                          <span>·</span>
                          <span>{fmtBytes(b.sizeBytes)}</span>
                          {b.originalTag && b.version !== b.originalTag && (
                            <>
                              <span>·</span>
                              <span className="font-mono text-[11px] truncate max-w-[260px]" title={b.originalTag}>{b.originalTag}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                    {onRollback && (
                      <div className="flex items-center gap-2 ml-auto">
                        <button
                          type="button"
                          className="c-btn text-xs flex items-center gap-1.5 py-1 px-3 rounded-xl hover:bg-[var(--surface)]"
                          onClick={() => onRollback(b.container)}
                          title={t('images.rollbackTitle', { container: b.container })}
                        >
                          <span aria-hidden className="ms text-[16px]">restore</span>
                          {t('images.rollback')}
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </details>
        )}
      </Card>
    </>
  );
}

const VOL_ROW = 'grid grid-cols-[auto_minmax(0,1fr)_auto] lg:grid-cols-[40px_minmax(180px,1.5fr)_110px_130px_130px] gap-x-2.5 items-center';
const VOL_FILTERS = [{ id: 'all', label: 'filters.all' }, { id: 'used', label: 'filters.used' }, { id: 'unused', label: 'filters.orphans' }] as const;
type VolFilter = (typeof VOL_FILTERS)[number]['id'];

function VolumesSection({ vols, onCreate, onDelete, onClean }: {
  vols: VolumeItem[]; onCreate: () => void; onDelete: (name: string) => void; onClean: () => void;
}) {
  const { t } = useTranslation('docker-space');
  const [q, setQ] = useState('');
  const [f, setF] = useState<VolFilter>('all');
  const used = vols.filter((v) => v.inUse).length;
  const orphans = vols.length - used;
  const totalBytes = vols.reduce((a, v) => a + (v.sizeBytes ?? 0), 0);
  const list = vols.filter((v) => {
    const needle = q.trim().toLowerCase();
    const matchesQ =
      !needle ||
      v.name.toLowerCase().includes(needle) ||
      (v.containers ?? []).some((c) => c.toLowerCase().includes(needle));
    return matchesQ && (f === 'all' || (f === 'used') === v.inUse);
  });
  return (
    <>
      <SectionTop
        title={t('volumes.title')}
        summary={t('volumes.summary', { count: vols.length, used, total: fmtBytes(totalBytes) })}
        action={
          <div className="flex gap-2">
            {orphans > 0 && <button type="button" className="c-btn" onClick={onClean}><span aria-hidden className="ms text-[16px]">cleaning_services</span>{t('volumes.cleanOrphans')}</button>}
            <button type="button" className="c-btn" onClick={onCreate}>{t('create.volume')}</button>
          </div>
        }
      />
      <Card className="!p-3 sm:!p-4 flex flex-col gap-3">
        <div className="flex gap-2 flex-wrap items-center">
          <Search value={q} onChange={setQ} label={t('volumes.search')} placeholder={t('volumes.searchPlaceholder')} />
          <Seg label={t('volumes.filterAria')} options={VOL_FILTERS.map((o) => ({ id: o.id, label: t(o.label) }))} value={f} onChange={setF} />
          <span className="c-sub ml-auto">{t('showing', { shown: list.length, total: vols.length })}</span>
        </div>
        <div className={`${VOL_ROW} hidden lg:grid c-head px-2.5 pb-0.5`}>
          <span /><span>{t('cols.name')}</span><span className="text-right">{t('cols.size')}</span><span>{t('cols.state')}</span><span />
        </div>
        {list.length === 0 ? (
          <p className="c-sub">{q.trim() ? t('noResultsFor', { query: q.trim() }) : t('noResults')}</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {list.map((v) => (
              <li key={v.name} className={`${VOL_ROW} item rounded-2xl px-2.5 py-2`}>
                <span aria-hidden className="d-ico ms">storage</span>
                <div className="min-w-0">
                  <div className="c-name truncate">{v.name}</div>
                  {v.containers && v.containers.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1 mt-1">
                      {v.containers.map((cName) => (
                        <Link
                          key={cName}
                          to={`/docker/contenedores/${encodeURIComponent(cName)}`}
                          className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-[var(--surface-2)] border border-[var(--border)] text-[var(--muted)] hover:text-[var(--ink)] hover:border-[var(--accent)] transition-colors no-underline max-w-full"
                        >
                          <span aria-hidden className="ms text-[12px]">deployed_code</span>
                          <span className="truncate">{cName}</span>
                        </Link>
                      ))}
                    </div>
                  )}
                  <div className="c-sub truncate lg:hidden mt-0.5">{fmtBytes(v.sizeBytes)} · {v.inUse ? t('status.inUse') : t('status.orphan')}</div>
                </div>
                <span className="hidden lg:block text-right text-[12.5px] tabular-nums">{fmtBytes(v.sizeBytes)}</span>
                <span className={`hidden lg:inline-flex d-chip ${v.inUse ? 'd-chip-run' : 'd-chip-warn'}`}>{v.inUse ? t('status.inUse') : t('status.orphan')}</span>
                <div className="flex justify-end">
                  {!v.inUse && <button type="button" className="c-btn" onClick={() => onDelete(v.name)}>{t('deleteVolume.confirm')}</button>}
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="d-why">
          <span aria-hidden className="ms text-[20px]">warning</span>
          <div>
            <b className="text-[13px]">{t('volumes.warning.title')}</b>
            <div className="c-sub">{t('volumes.warning.text')}</div>
          </div>
        </div>
      </Card>
    </>
  );
}

const NET_ROW = 'grid grid-cols-[auto_minmax(0,1fr)_auto] lg:grid-cols-[40px_minmax(180px,1.5fr)_minmax(120px,1fr)_130px_110px] gap-x-2.5 items-center';

function NetworkChip({ n }: { n: NetworkItem }) {
  const { t } = useTranslation('docker-space');
  if (n.builtin) return <span className="d-chip d-chip-ok">{t('status.builtin')}</span>;
  return <span className={`d-chip ${n.inUse ? 'd-chip-run' : 'd-chip-ok'}`}>{n.inUse ? t('status.inUse') : t('status.free')}</span>;
}

function NetRow({ n, onRemove }: { n: NetworkItem; onRemove?: (id: string, name: string) => void }) {
  const { t } = useTranslation('docker-space');
  const id = n.id.slice(0, 12);
  return (
    <li className={`${NET_ROW} item rounded-2xl px-2.5 py-2`}>
      <span aria-hidden className="d-ico ms" style={n.builtin ? { color: 'var(--muted)', background: 'var(--track)' } : undefined}>lan</span>
      <div className="min-w-0">
        <div className="c-name truncate">{n.name}</div>
        <div className="c-sub truncate font-mono lg:hidden">{id} · {n.builtin ? t('status.builtin') : n.inUse ? t('status.inUse') : t('status.free')}</div>
      </div>
      <span className="hidden lg:block truncate font-mono text-[12px] text-[var(--ink-2)]">{id}</span>
      <span className="hidden lg:inline-flex"><NetworkChip n={n} /></span>
      <div className="flex justify-end">
        {!n.builtin && !n.inUse && onRemove && <button type="button" className="c-btn" onClick={() => onRemove(n.id, n.name)}>{t('actions.delete')}</button>}
      </div>
    </li>
  );
}

function NetworksSection({ networks, onCreate, onRemove, onClean }: {
  networks: NetworkItem[]; onCreate: () => void; onRemove: (id: string, name: string) => void; onClean: () => void;
}) {
  const { t } = useTranslation('docker-space');
  const [q, setQ] = useState('');
  const custom = networks.filter((n) => !n.builtin);
  const builtin = networks.filter((n) => n.builtin);
  const free = custom.filter((n) => !n.inUse).length;
  const list = custom.filter((n) => !q.trim() || `${n.name} ${n.id}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <>
      <SectionTop
        title={t('networks.title')}
        summary={t('networks.summary', { total: t('networks.total', { count: networks.length }), own: t('networks.own', { count: custom.length }), builtin: t('networks.builtin', { count: builtin.length }) })}
        action={
          <div className="flex gap-2">
            {free > 0 && <button type="button" className="c-btn" onClick={onClean}><span aria-hidden className="ms text-[16px]">cleaning_services</span>{t('networks.cleanFree')}</button>}
            <button type="button" className="c-btn" onClick={onCreate}>{t('create.network')}</button>
          </div>
        }
      />
      <Card className="!p-3 sm:!p-4 flex flex-col gap-3">
        <div className="flex gap-2 flex-wrap items-center">
          <Search value={q} onChange={setQ} label={t('networks.search')} placeholder={t('networks.searchPlaceholder')} />
          <span className="c-sub ml-auto">{t('showing', { shown: list.length, total: custom.length })}</span>
        </div>
        <div className={`${NET_ROW} hidden lg:grid c-head px-2.5 pb-0.5`}>
          <span /><span>{t('cols.name')}</span><span>{t('networks.cols.id')}</span><span>{t('cols.state')}</span><span />
        </div>
        {list.length === 0 ? (
          <p className="c-sub">{q.trim() ? t('noResultsFor', { query: q.trim() }) : t('noResults')}</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {list.map((n) => <NetRow key={n.id} n={n} onRemove={onRemove} />)}
          </ul>
        )}
      </Card>
      {builtin.length > 0 && (
        <Card className="!p-3 sm:!p-4 flex flex-col gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <b className="text-[15px]">{t('networks.builtinTitle')}</b>
            <span className="c-sub">{t('networks.builtinNote')}</span>
          </div>
          <div className={`${NET_ROW} hidden lg:grid c-head px-2.5 pb-0.5`}>
            <span /><span>{t('cols.name')}</span><span>{t('networks.cols.id')}</span><span>{t('cols.state')}</span><span />
          </div>
          <ul className="flex flex-col gap-1.5">
            {builtin.map((n) => <NetRow key={n.id} n={n} />)}
          </ul>
        </Card>
      )}
    </>
  );
}

type SpaceTab = 'imagenes' | 'volumenes' | 'restos';

/** Docker Space (admin only): images and volumes (section 'espacio') or networks (section 'redes'), with search, filters and management. */
export function DockerSpace({ section }: { section: 'espacio' | 'redes' }) {
  const { t } = useTranslation('docker-space');
  const qc = useQueryClient();
  const usage = useQuery({
    queryKey: ['admin', 'docker', 'usage'],
    queryFn: () =>
      api<{
        images: { total: number; unusedBytes: number };
        volumes: VolumeItem[];
        buildCacheBytes: number;
        backups: { container: string; image: string; createdAt: number; sizeBytes: number; version?: string; originalTag?: string | null }[];
        imageList: { id: string; tags: string[]; sizeBytes: number; inUse: boolean }[];
        networks: { id: string; name: string; builtin: boolean; inUse?: boolean }[];
      }>('/admin/docker/usage'),
    staleTime: 30_000,
  });
  const { ask, dlg } = useConfirm();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');
  const tab: SpaceTab = rawTab === 'volumenes' || rawTab === 'restos' ? rawTab : 'imagenes';
  const setTab = (next: SpaceTab) => {
    setSearchParams(next === 'imagenes' ? {} : { tab: next }, { replace: true });
  };
  const redes = section === 'redes';
  const leftovers = useQuery({
    queryKey: ['admin', 'docker', 'leftovers'],
    queryFn: () => api<{ items: LeftoverItem[] }>('/admin/docker/leftovers'),
    staleTime: 20_000,
    enabled: !redes,
  });
  const leftoverItems = leftovers.data?.items ?? [];
  const SPACE_TABS: readonly { id: SpaceTab; label: string }[] = [
    { id: 'imagenes', label: t('tabs.images') },
    { id: 'volumenes', label: t('tabs.volumes') },
    { id: 'restos', label: leftoverItems.length ? t('tabs.leftoversCount', { count: leftoverItems.length }) : t('tabs.leftovers') },
  ];
  const actOnLeftover = useMutation({
    mutationFn: ({ item, action }: { item: LeftoverItem; action: 'delete' | 'restore' }) =>
      api(`/admin/docker/leftovers/${encodeURIComponent(item.name)}/${action}`, { method: 'POST' }),
    onSuccess: (_r, { item, action }) => {
      setMsg(action === 'restore' ? t('leftovers.restored', { base: item.base }) : t('leftovers.deleted', { name: item.name }));
      qc.invalidateQueries({ queryKey: ['admin', 'docker', 'leftovers'] });
      qc.invalidateQueries({ queryKey: ['server', 'containers'] });
    },
    onError: (e: ApiError) => {
      setMsg(errorMsg(e.code, e.detail));
      qc.invalidateQueries({ queryKey: ['admin', 'docker', 'leftovers'] });
    },
  });
  const askLeftover = (item: LeftoverItem, action: 'delete' | 'restore') => {
    const restore = action === 'restore';
    ask({
      title: restore ? t('leftovers.restoreAsk', { base: item.base }) : t('leftovers.deleteAsk', { name: item.name }),
      message: restore
        ? t(item.baseState ? 'leftovers.restoreMessageReplace' : 'leftovers.restoreMessage', { base: item.base, name: item.name })
        : t('leftovers.deleteMessage'),
      confirmLabel: restore ? t('leftovers.restore') : t('actions.delete'),
      danger: !restore,
      run: () => actOnLeftover.mutate({ item, action }),
    });
  };
  const rollback = useMutation({
    mutationFn: (name: string) => api(`/admin/docker/containers/${encodeURIComponent(name)}/rollback`, { method: 'POST' }),
    onSuccess: () => {
      setMsg(t('rollback.done'));
      qc.invalidateQueries({ queryKey: ['admin', 'docker', 'usage'] });
      qc.invalidateQueries({ queryKey: ['server', 'containers'] });
    },
    onError: (e: ApiError) => {
      setMsg(errorMsg(e.code, e.detail) || t('rollback.error'));
    },
  });
  const handleRollback = (name: string) => {
    ask({
      title: t('rollback.title', { name }),
      message: t('rollback.message'),
      confirmLabel: t('rollback.confirm'),
      run: () => rollback.mutate(name),
    });
  };
  function askRemove(kind: 'images' | 'networks', id: string, name: string) {
    ask({ title: t(kind === 'images' ? 'remove.imageTitle' : 'remove.networkTitle', { name }), confirmLabel: t('actions.delete'), danger: true, run: () => void remove(kind, id, name) });
  }
  async function remove(kind: 'images' | 'networks', id: string, name: string) {
    try {
      await api(`/admin/docker/${kind}/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setMsg(t(kind === 'images' ? 'remove.imageDone' : 'remove.networkDone', { name }));
      qc.invalidateQueries({ queryKey: ['admin', 'docker', 'usage'] });
    } catch (e) {
      setMsg(errorMsg((e as ApiError).code));
    }
  }
  const [msg, setMsg] = useState<string>();
  const clean = useMutation({
    mutationFn: () => api<{ freedBytes: number }>('/admin/docker/clean', { method: 'POST' }),
    onSuccess: (r) => {
      setMsg(t('images.freed', { size: fmtBytes(r.freedBytes) }));
      qc.invalidateQueries({ queryKey: ['admin', 'docker', 'usage'] });
    },
  });
  const [creating, setCreating] = useState<null | { kind: 'network' | 'volume' }>(null);
  const [createError, setCreateError] = useState<string>();
  const create = useMutation({
    mutationFn: ({ kind, name }: { kind: 'network' | 'volume'; name: string }) =>
      api(kind === 'network' ? '/admin/docker/networks' : '/admin/docker/volumes', { method: 'POST', json: { name } }),
    onSuccess: (_r, { kind, name }) => {
      setCreating(null);
      setCreateError(undefined);
      setMsg(kind === 'network' ? t('create.networkDone', { name }) : t('create.volumeDone', { name }));
      qc.invalidateQueries({ queryKey: ['admin', 'docker', 'usage'] });
    },
    onError: (e: ApiError) => setCreateError(
      e.code === 'name_taken' ? t('create.taken') : e.code === 'invalid_body' ? t('create.invalid') : t('error', { code: e.code })),
  });
  function askCreate(kind: 'network' | 'volume') {
    setCreateError(undefined);
    setCreating({ kind });
  }
  const [delVolume, setDelVolume] = useState<string | null>(null);
  const [delVolumeError, setDelVolumeError] = useState<string>();
  const [delVolumePending, setDelVolumePending] = useState(false);
  async function deleteVolume(name: string, typed: string) {
    setDelVolumePending(true);
    try {
      await api(`/admin/docker/volumes/${encodeURIComponent(name)}`, { method: 'DELETE', json: { confirm: typed } });
      setDelVolume(null);
      setDelVolumeError(undefined);
      setMsg(t('deleteVolume.done', { name }));
      qc.invalidateQueries({ queryKey: ['admin', 'docker', 'usage'] });
    } catch (e) {
      setDelVolumeError((e as ApiError).code === 'confirm_mismatch' ? t('deleteVolume.mismatch') : t('error', { code: (e as ApiError).code }));
    } finally {
      setDelVolumePending(false);
    }
  }
  async function cleanVolumes(orphans: VolumeItem[]) {
    try {
      const res = await api<{ deleted: string[]; freedBytes: number }>('/admin/docker/volumes/prune', { method: 'POST' });
      const done = res.deleted ? res.deleted.length : orphans.length;
      setMsg(t('volumes.orphansDeleted', { count: done }));
    } catch {
      let done = 0;
      for (const v of orphans) {
        try {
          await api(`/admin/docker/volumes/${encodeURIComponent(v.name)}`, { method: 'DELETE', json: { confirm: v.name } });
          done++;
        } catch {
          /* the one that fails stays */
        }
      }
      setMsg(t('volumes.orphansDeleted', { count: done }));
    }
    qc.invalidateQueries({ queryKey: ['admin', 'docker', 'usage'] });
  }
  async function cleanNetworks(free: NetworkItem[]) {
    let done = 0;
    for (const n of free) {
      try {
        await api(`/admin/docker/networks/${encodeURIComponent(n.id)}`, { method: 'DELETE' });
        done++;
      } catch {
        /* the one that fails stays */
      }
    }
    setMsg(t('networks.freeDeleted', { count: done }));
    qc.invalidateQueries({ queryKey: ['admin', 'docker', 'usage'] });
  }
  if (!usage.data) {
    return (
      <div className="flex flex-col gap-4">
        {!redes && (
          <div className="c-seg self-start" role="group" aria-label={t('tabs.aria')}>
            {SPACE_TABS.map((st) => (
              <button key={st.id} type="button" aria-pressed={tab === st.id} onClick={() => setTab(st.id)}>{st.label}</button>
            ))}
          </div>
        )}
        <Card className="!p-4 flex items-center gap-2">
          {usage.isError ? (
            <><span aria-hidden className="ms text-[20px] text-error">error</span><span role="alert" className="c-sub">{redes ? t('loading.errorNetworks') : t('loading.errorSpace')}</span></>
          ) : (
            <><span aria-hidden className="ms text-[20px] animate-spin text-[var(--accent)]">progress_activity</span><span role="status" className="c-sub">{redes ? t('loading.networks') : t('loading.space')}</span></>
          )}
        </Card>
      </div>
    );
  }
  const images = usage.data.imageList ?? [];
  const vols = usage.data.volumes ?? [];
  const networks = (usage.data.networks ?? []).map((n) => ({ ...n, inUse: !!n.inUse }));
  const backups = usage.data.backups ?? [];
  return (
    <div className="flex flex-col gap-4">
      {!redes && (
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="c-seg" role="group" aria-label={t('tabs.aria')}>
            {SPACE_TABS.map((st) => (
              <button key={st.id} type="button" aria-pressed={tab === st.id} onClick={() => { setTab(st.id); setMsg(undefined); }}>
                {st.label}
              </button>
            ))}
          </div>
          <Link
            to="/ajustes/servidor"
            className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-ink px-2.5 py-1.5 rounded-full border border-border bg-surface transition-colors"
          >
            <span className="ms text-[15px]" aria-hidden>schedule</span>
            {t('autoCleanupLink')}
          </Link>
        </div>
      )}
      {msg && <span role="status" className="c-sub">{msg}</span>}
      {dlg}
      {creating && (
        <CreateDialog kind={creating.kind} error={createError} pending={create.isPending}
          onCreate={(name) => create.mutate({ kind: creating.kind, name })} onClose={() => { setCreating(null); setCreateError(undefined); }} />
      )}
      {!redes && tab === 'imagenes' && (
        <ImagesSection images={images} unusedBytes={usage.data.images.unusedBytes} cacheBytes={usage.data.buildCacheBytes}
          backups={{ list: backups, totalBytes: backups.reduce((a, b) => a + (b.sizeBytes ?? 0), 0) }}
          onClean={() => ask({ title: t('images.cleanTitle'), message: t('images.cleanMessage'), confirmLabel: t('images.clean'), run: () => clean.mutate() })}
          onRemove={(id, label) => askRemove('images', id, label)}
          onRollback={handleRollback} />
      )}
      {!redes && tab === 'volumenes' && (
        <VolumesSection vols={vols} onCreate={() => askCreate('volume')}
          onDelete={(name) => { setDelVolumeError(undefined); setDelVolume(name); }}
          onClean={() => {
            const orphans = vols.filter((v) => !v.inUse);
            ask({ title: t('volumes.cleanTitle', { count: orphans.length }), message: t('deleteVolume.note'), confirmLabel: t('actions.delete'), danger: true, run: () => void cleanVolumes(orphans) });
          }} />
      )}
      {!redes && tab === 'restos' && <LeftoversSection items={leftoverItems} busy={actOnLeftover.isPending} onAct={askLeftover} />}
      {!redes && delVolume && (
        <DeleteVolumeDialog name={delVolume} error={delVolumeError} pending={delVolumePending}
          onDelete={(typed) => void deleteVolume(delVolume, typed)} onClose={() => { setDelVolume(null); setDelVolumeError(undefined); }} />
      )}
      {redes && (
        <NetworksSection networks={networks} onCreate={() => askCreate('network')} onRemove={(id, label) => askRemove('networks', id, label)}
          onClean={() => {
            const free = networks.filter((n) => !n.builtin && !n.inUse);
            ask({ title: t('networks.cleanTitle', { count: free.length }), message: t('networks.cleanMessage'), confirmLabel: t('actions.delete'), danger: true, run: () => void cleanNetworks(free) });
          }} />
      )}
    </div>
  );
}
