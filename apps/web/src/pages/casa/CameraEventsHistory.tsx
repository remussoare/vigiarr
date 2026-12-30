import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { fmtBytes } from '../../ui/format';
import { useConfirm } from '../../ui/kit';
import type { Device } from './types';

interface CameraEventItem {
  id: number;
  cameraId: string;
  cameraName: string;
  kind: 'motion' | 'person' | 'vehicle' | 'line' | 'intrusion' | 'tamper';
  topic: string | null;
  hasPhoto: boolean;
  hasClip: boolean;
  starred?: boolean;
  clipBytes?: number | null;
  durationSec?: number | null;
  createdAt: number;
}

function clipMetaLabel(ev: CameraEventItem): string {
  const parts = ['MP4'];
  if (ev.durationSec != null && ev.durationSec > 0) parts.push(`${ev.durationSec}s`);
  if (ev.clipBytes != null && ev.clipBytes > 0) parts.push(fmtBytes(ev.clipBytes, 1));
  return parts.join(' · ');
}

const KIND_ICON: Record<CameraEventItem['kind'], string> = {
  person: 'person',
  vehicle: 'directions_car',
  line: 'border_horizontal',
  intrusion: 'gpp_maybe',
  tamper: 'videocam_off',
  motion: 'directions_run',
};

const KIND_COLOR: Record<CameraEventItem['kind'], string> = {
  person: '#f87171',
  vehicle: '#60a5fa',
  line: '#c084fc',
  intrusion: '#fb7185',
  tamper: '#f43f5e',
  motion: '#fbbf24',
};

const KINDS: readonly CameraEventItem['kind'][] = ['person', 'vehicle', 'motion', 'line', 'intrusion', 'tamper'];

function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function dayLabel(ts: number, todayTxt: string, yesterdayTxt: string): string {
  const k = dayKey(ts);
  const now = new Date();
  if (k === dayKey(now.getTime())) return todayTxt;
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  if (k === dayKey(yest.getTime())) return yesterdayTxt;
  return new Date(ts).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

function fmtTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/**
 * Local ONVIF detection history (auto-saved snapshots + 15s MP4 clips):
 * - Desktop (`md:`): Split Master-Detail NVR (day-grouped list on left + fixed player on right).
 * - Mobile (`< md`): day-grouped timeline + immersive edge-to-edge fullscreen viewer on tap.
 */
export function CameraEventsHistory({ cameras, standalone = false }: { cameras: Device[]; standalone?: boolean }) {
  const { t } = useTranslation('casa');
  const qc = useQueryClient();
  const [camFilter, setCamFilter] = useState('');
  const [kindFilter, setKindFilter] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [activeId, setActiveId] = useState<number | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const { ask, dlg } = useConfirm();

  const onvifCams = cameras.filter((c) => c.attrs.source === 'onvif' || c.id.startsWith('onvif:'));
  const q = useQuery({
    queryKey: ['casa', 'camera-events', camFilter, kindFilter],
    queryFn: () => {
      const qs = new URLSearchParams();
      if (camFilter) qs.set('cameraId', camFilter);
      if (kindFilter) qs.set('kind', kindFilter);
      const qStr = qs.toString();
      return api<{ events: CameraEventItem[]; storageBytes?: number }>(`/casa/camera-events${qStr ? `?${qStr}` : ''}`);
    },
    enabled: onvifCams.length > 0,
    refetchInterval: 15_000,
  });

  const clearAll = useMutation({
    mutationFn: () => api('/casa/camera-events', { method: 'DELETE' }),
    onSuccess: () => {
      setActiveId(null);
      setMobileOpen(false);
      void qc.invalidateQueries({ queryKey: ['casa', 'camera-events'] });
    },
  });
  const storageBytes = q.data?.storageBytes ?? 0;

  const allEvents = q.data?.events ?? [];
  const events = useMemo(
    () => (dateFilter ? allEvents.filter((ev) => dayKey(ev.createdAt) === dateFilter) : allEvents),
    [allEvents, dateFilter],
  );

  // Keep desktop selection synced with the newest event when list loads or current item disappears
  const selectedIndex = useMemo(() => {
    if (!events.length) return -1;
    if (activeId == null) return 0;
    const idx = events.findIndex((e) => e.id === activeId);
    return idx >= 0 ? idx : 0;
  }, [events, activeId]);

  const selected = selectedIndex >= 0 ? events[selectedIndex] : null;
  const prevEv = selectedIndex > 0 ? events[selectedIndex - 1] : null;
  const nextEv = selectedIndex >= 0 && selectedIndex < events.length - 1 ? events[selectedIndex + 1] : null;

  const grouped = useMemo(() => {
    const map = new Map<string, { label: string; items: CameraEventItem[] }>();
    const todayTxt = t('cameras.history.today');
    const yesterdayTxt = t('cameras.history.yesterday');
    for (const ev of events) {
      const k = dayKey(ev.createdAt);
      const g = map.get(k);
      if (g) g.items.push(ev);
      else map.set(k, { label: dayLabel(ev.createdAt, todayTxt, yesterdayTxt), items: [ev] });
    }
    return [...map.entries()];
  }, [events, t]);

  const del = useMutation({
    mutationFn: (id: number) => api(`/casa/camera-events/${id}`, { method: 'DELETE' }),
    onSuccess: (_res, id) => {
      if (selected?.id === id) {
        const fallback = nextEv ?? prevEv;
        setActiveId(fallback ? fallback.id : null);
        if (!fallback) setMobileOpen(false);
      }
      void qc.invalidateQueries({ queryKey: ['casa', 'camera-events'] });
    },
  });

  const toggleStar = useMutation({
    mutationFn: ({ id, starred }: { id: number; starred: boolean }) =>
      api<CameraEventItem>(`/casa/camera-events/${id}/star`, { method: 'PATCH', json: { starred } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['casa', 'camera-events'] });
    },
  });

  // Keyboard navigation for fullscreen mobile viewer or desktop
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileOpen(false);
      else if (e.key === 'ArrowLeft' && prevEv) setActiveId(prevEv.id);
      else if (e.key === 'ArrowRight' && nextEv) setActiveId(nextEv.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileOpen, prevEv, nextEv]);

  if (!standalone && onvifCams.length === 0) return null;
  const kindLabel = (k: CameraEventItem['kind']) => (k === 'motion' ? t('cameras.motion') : t(`cameras.detection.${k}`));

  const openEvent = (ev: CameraEventItem) => {
    setActiveId(ev.id);
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setMobileOpen(true);
    }
  };

  return (
    <section
      className={`${standalone ? 'mt-0 md:h-[calc(100dvh-132px)]' : 'mt-4'} flex flex-col gap-3 min-h-0`}
      aria-label={t('cameras.history.title')}
    >
      {dlg}
      {/* Header + camera-first pills + date filter + compact type filter */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2.5 shrink-0">
        {/* Primary: Cameras */}
        <div className="flex items-center gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden pb-0.5">
          {!standalone && (
            <h2 className="text-[16px] font-bold flex items-center gap-1.5 m-0 shrink-0 mr-1">
              <span className="ms text-[19px] text-[var(--mu)]" aria-hidden="true">video_library</span>
              {t('cameras.history.title')}
            </h2>
          )}
          <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--s2)] border border-[var(--line)] shrink-0" role="group" aria-label={t('cameras.history.filterCamera')}>
            <button
              type="button"
              onClick={() => setCamFilter('')}
              className={`h-8 px-3 rounded-[9px] text-xs font-semibold transition-colors cursor-pointer ${camFilter === '' ? 'bg-[var(--acc)] text-white shadow-sm' : 'text-[var(--mu)] hover:text-[var(--ink)]'}`}
            >
              {t('cameras.filter.todas')}
            </button>
            {onvifCams.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setCamFilter(camFilter === c.id ? '' : c.id)}
                className={`h-8 px-3 rounded-[9px] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${camFilter === c.id ? 'bg-[var(--acc)] text-white shadow-sm' : 'text-[var(--mu)] hover:text-[var(--ink)]'}`}
              >
                <span className="ms text-[15px]" aria-hidden="true">videocam</span>
                {c.name}
              </button>
            ))}
          </div>
          <span className="text-xs text-[var(--mu)] whitespace-nowrap shrink-0 hidden sm:inline">
            {events.length} · {storageBytes > 0 ? fmtBytes(storageBytes) : t('cameras.history.localNote')}
          </span>
        </div>

        {/* Secondary: Date picker + compact Event-type dropdown */}
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <div className="inline-flex items-center gap-1 h-9 px-2.5 rounded-xl bg-[var(--s2)] border border-[var(--line)]">
            <span className="ms text-[16px] text-[var(--mu)]" aria-hidden="true">calendar_today</span>
            <input
              type="date"
              aria-label={t('cameras.history.filterDate')}
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className="bg-transparent text-xs font-medium text-[var(--ink)] outline-none cursor-pointer"
            />
            {dateFilter && (
              <button
                type="button"
                onClick={() => setDateFilter('')}
                aria-label={t('cameras.history.clearDate')}
                className="text-[var(--mu)] hover:text-[var(--ink)] grid place-items-center cursor-pointer"
              >
                <span className="ms text-[15px]" aria-hidden="true">close</span>
              </button>
            )}
          </div>

          <select
            aria-label={t('cameras.history.filterKind')}
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value)}
            className="h-9 rounded-xl bg-[var(--s2)] border border-[var(--line)] px-2.5 text-xs font-medium text-[var(--ink)] outline-none cursor-pointer"
          >
            <option value="">{t('cameras.history.allKinds')}</option>
            {KINDS.map((k) => (
              <option key={k} value={k}>{kindLabel(k)}</option>
            ))}
          </select>

          {allEvents.length > 0 && (
            <button
              type="button"
              disabled={clearAll.isPending}
              onClick={() =>
                ask({
                  title: t('cameras.history.clearAllTitle'),
                  message: t('cameras.history.clearAllConfirm', { count: allEvents.length }),
                  confirmLabel: t('cameras.history.clearAll'),
                  danger: true,
                  run: () => clearAll.mutate(),
                })
              }
              title={t('cameras.history.clearAll')}
              aria-label={t('cameras.history.clearAll')}
              className="h-9 px-2.5 rounded-xl bg-red-500/10 hover:bg-red-500/20 border border-red-500/20 text-red-400 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors"
            >
              <span className="ms text-[16px]" aria-hidden="true">delete_sweep</span>
              <span className="hidden lg:inline">{t('cameras.history.clearAll')}</span>
            </button>
          )}
        </div>
      </div>

      {events.length === 0 ? (
        <p className="zlabel">{t('cameras.history.empty')}</p>
      ) : (
        /* Desktop: Full-height Split Master-Detail NVR | Mobile: Day-grouped Timeline */
        <div className={`grid grid-cols-1 md:grid-cols-[310px_minmax(0,1fr)] lg:grid-cols-[340px_minmax(0,1fr)] gap-4 ${standalone ? 'md:flex-1 md:min-h-0' : 'items-start'}`}>
          {/* Left list (both mobile & desktop) */}
          <div className={`flex flex-col gap-3 ${standalone ? 'md:h-full md:min-h-0' : 'md:max-h-[540px]'} md:overflow-y-auto md:pr-1`}>
            {grouped.map(([k, grp]) => (
              <div key={k} className="flex flex-col gap-1.5">
                <div className="flex items-center gap-2 px-1">
                  <span className="text-xs font-bold text-[var(--ink)] capitalize">{grp.label}</span>
                  <span className="flex-1 h-px bg-[var(--line)]" />
                  <span className="text-[11px] text-[var(--mu)] tabular-nums">{grp.items.length}</span>
                </div>
                {grp.items.map((ev) => {
                  const isSel = selected?.id === ev.id;
                  return (
                    <button
                      key={ev.id}
                      type="button"
                      onClick={() => openEvent(ev)}
                      className={`w-full text-left flex items-center gap-2.5 p-2 rounded-2xl border transition-colors cursor-pointer ${
                        isSel
                          ? 'bg-[var(--s2)] border-[var(--acc)]'
                          : 'bg-[var(--s1)] border-[var(--line)] hover:bg-[var(--s2)]'
                      }`}
                    >
                      <div className="relative w-[104px] md:w-[88px] aspect-video rounded-xl overflow-hidden bg-[var(--s3)] shrink-0 grid place-items-center">
                        {ev.hasPhoto ? (
                          <img
                            src={`/api/casa/camera-events/${ev.id}/photo`}
                            alt=""
                            loading="lazy"
                            className="absolute inset-0 w-full h-full object-cover"
                          />
                        ) : (
                          <span className="ms text-[22px] text-[var(--mu)]" aria-hidden="true">videocam</span>
                        )}
                        {ev.hasClip && (
                          <span className="relative z-10 w-6 h-6 rounded-full bg-black/60 text-white grid place-items-center">
                            <span className="ms text-[15px]" aria-hidden="true">play_arrow</span>
                          </span>
                        )}
                        {ev.hasClip && (
                          <span className="absolute bottom-1 right-1 px-1 py-0.2 rounded bg-black/75 text-white text-[9.5px] font-mono font-semibold">
                            {ev.durationSec ? `${ev.durationSec}s` : 'MP4'}
                          </span>
                        )}
                        {ev.starred && (
                          <span
                            className="absolute top-1 left-1 w-5 h-5 rounded-full bg-black/70 text-amber-400 grid place-items-center"
                            title={t('cameras.history.starred')}
                          >
                            <span className="ms text-[13px]" aria-hidden="true">star</span>
                          </span>
                        )}
                      </div>
                      <div className="flex-1 min-w-0 flex flex-col gap-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[13px] font-bold text-[var(--ink)] truncate">{ev.cameraName}</span>
                          <span className="text-[11px] font-mono text-[var(--mu)] tabular-nums shrink-0">{fmtTime(ev.createdAt)}</span>
                        </div>
                        <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold truncate" style={{ color: KIND_COLOR[ev.kind] }}>
                          <span className="ms text-[14px]" aria-hidden="true">{KIND_ICON[ev.kind]}</span>
                          {kindLabel(ev.kind)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>

          {/* Right fixed player (Desktop only: md+) */}
          {selected && (
            <div className={`hidden md:flex flex-col gap-3.5 p-4 rounded-2xl bg-[var(--s1)] border border-[var(--line)] shadow-lg ${standalone ? 'h-full min-h-0' : 'sticky top-4'}`}>
              <div className={`relative w-full rounded-xl overflow-hidden bg-black ring-1 ring-white/10 ${standalone ? 'flex-1 min-h-0' : 'aspect-video'}`}>
                {selected.hasClip ? (
                  <video
                    key={`desk-${selected.id}`}
                    src={`/api/casa/camera-events/${selected.id}/clip`}
                    poster={selected.hasPhoto ? `/api/casa/camera-events/${selected.id}/photo` : undefined}
                    controls
                    preload="metadata"
                    playsInline
                    className="absolute inset-0 w-full h-full object-contain bg-black"
                  />
                ) : selected.hasPhoto ? (
                  <img
                    src={`/api/casa/camera-events/${selected.id}/photo`}
                    alt={selected.cameraName}
                    className="absolute inset-0 w-full h-full object-contain bg-black"
                  />
                ) : (
                  <div className="absolute inset-0 grid place-items-center">
                    <span className="ms text-[40px] text-[var(--mu)]" aria-hidden="true">videocam_off</span>
                  </div>
                )}
                <span className="pointer-events-none absolute top-2.5 left-2.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/70 backdrop-blur-md text-[11px] font-semibold text-white border border-white/10">
                  <span className="w-2 h-2 rounded-full" style={{ background: KIND_COLOR[selected.kind] }} />
                  {kindLabel(selected.kind)}
                </span>
                {selected.hasClip && (
                  <span className="pointer-events-none absolute top-2.5 right-2.5 px-2 py-0.5 rounded-md bg-black/70 backdrop-blur-md text-[10.5px] font-mono font-bold text-white/90 border border-white/10">
                    {clipMetaLabel(selected)}
                  </span>
                )}
              </div>

              <div className="flex items-center justify-between gap-3 flex-wrap pt-0.5">
                <div className="min-w-0 flex flex-col gap-0.5">
                  <div className="text-[15px] font-bold text-[var(--ink)] truncate flex items-center gap-2">
                    <span className="ms text-[18px] text-[var(--mu)]" aria-hidden="true">videocam</span>
                    <span>{selected.cameraName}</span>
                  </div>
                  <div className="text-xs text-[var(--mu)] tabular-nums pl-[26px]">
                    {new Date(selected.createdAt).toLocaleString()}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <div className="inline-flex items-center rounded-xl bg-[var(--s2)] border border-[var(--line)] p-0.5">
                    <button
                      type="button"
                      disabled={!prevEv}
                      onClick={() => prevEv && setActiveId(prevEv.id)}
                      className="w-8 h-8 rounded-[9px] grid place-items-center text-[var(--ink)] hover:bg-[var(--s3)] disabled:opacity-30 cursor-pointer transition-colors"
                      title={t('cameras.history.prev')}
                      aria-label={t('cameras.history.prev')}
                    >
                      <span className="ms text-[19px]" aria-hidden="true">chevron_left</span>
                    </button>
                    <button
                      type="button"
                      disabled={!nextEv}
                      onClick={() => nextEv && setActiveId(nextEv.id)}
                      className="w-8 h-8 rounded-[9px] grid place-items-center text-[var(--ink)] hover:bg-[var(--s3)] disabled:opacity-30 cursor-pointer transition-colors"
                      title={t('cameras.history.next')}
                      aria-label={t('cameras.history.next')}
                    >
                      <span className="ms text-[19px]" aria-hidden="true">chevron_right</span>
                    </button>
                  </div>
                  {selected.hasClip && (
                    <a
                      href={`/api/casa/camera-events/${selected.id}/clip`}
                      download={`evento-${selected.id}.mp4`}
                      className="btn pri !h-9 !px-3.5 !text-xs !rounded-xl"
                    >
                      <span className="ms text-[16px]" aria-hidden="true">download</span>
                      {t('cameras.history.downloadClip')}
                    </a>
                  )}
                  {!selected.hasClip && selected.hasPhoto && (
                    <a
                      href={`/api/casa/camera-events/${selected.id}/photo`}
                      download={`evento-${selected.id}.jpg`}
                      className="btn pri !h-9 !px-3.5 !text-xs !rounded-xl"
                    >
                      <span className="ms text-[16px]" aria-hidden="true">download</span>
                      {t('cameras.snapshot')}
                    </a>
                  )}
                  <button
                    type="button"
                    disabled={toggleStar.isPending}
                    className={`w-9 h-9 rounded-xl border grid place-items-center cursor-pointer transition-colors ${
                      selected.starred
                        ? 'bg-amber-500/20 border-amber-500/40 text-amber-400 hover:bg-amber-500/30'
                        : 'bg-[var(--s2)] border-[var(--line)] text-[var(--mu)] hover:text-amber-400 hover:bg-[var(--s3)]'
                    }`}
                    title={selected.starred ? t('cameras.history.unstar') : t('cameras.history.star')}
                    aria-label={selected.starred ? t('cameras.history.unstar') : t('cameras.history.star')}
                    onClick={() => toggleStar.mutate({ id: selected.id, starred: !selected.starred })}
                  >
                    <span className="ms text-[18px]" aria-hidden="true">{selected.starred ? 'star' : 'star_border'}</span>
                  </button>
                  <button
                    type="button"
                    className="w-9 h-9 rounded-xl bg-red-500/10 hover:bg-red-500/20 border border-red-500/20 text-red-400 grid place-items-center cursor-pointer transition-colors"
                    title={t('cameras.history.delete')}
                    aria-label={t('cameras.history.delete')}
                    onClick={() => del.mutate(selected.id)}
                  >
                    <span className="ms text-[18px]" aria-hidden="true">delete</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Mobile Fullscreen Edge-to-Edge Viewer */}
      {mobileOpen &&
        selected &&
        createPortal(
          <div
            className="fixed inset-0 z-[9999] bg-black text-white flex flex-col"
            role="dialog"
            aria-modal="true"
            aria-label={selected.cameraName}
          >
            {/* Floating top bar */}
            <div className="flex items-center justify-between gap-3 px-4 pt-[max(14px,env(safe-area-inset-top))] pb-3 bg-gradient-to-b from-black/90 to-transparent shrink-0">
              <div className="min-w-0">
                <div className="text-[15px] font-bold truncate">
                  {selected.cameraName} · <span style={{ color: KIND_COLOR[selected.kind] }}>{kindLabel(selected.kind)}</span>
                </div>
                <div className="text-xs text-white/70 tabular-nums">
                  {new Date(selected.createdAt).toLocaleString()}
                </div>
              </div>
              <button
                type="button"
                aria-label={t('cameras.close')}
                onClick={() => setMobileOpen(false)}
                className="w-10 h-10 rounded-full bg-white/15 active:bg-white/25 grid place-items-center shrink-0"
              >
                <span className="ms text-[22px]" aria-hidden="true">close</span>
              </button>
            </div>

            {/* Full-area video / snapshot */}
            <div className="relative flex-1 min-h-0 bg-black">
              {selected.hasClip ? (
                <video
                  key={`mob-${selected.id}`}
                  src={`/api/casa/camera-events/${selected.id}/clip`}
                  poster={selected.hasPhoto ? `/api/casa/camera-events/${selected.id}/photo` : undefined}
                  controls
                  preload="metadata"
                  playsInline
                  className="absolute inset-0 w-full h-full object-contain bg-black"
                />
              ) : selected.hasPhoto ? (
                <img
                  src={`/api/casa/camera-events/${selected.id}/photo`}
                  alt={selected.cameraName}
                  className="absolute inset-0 w-full h-full object-contain bg-black"
                />
              ) : (
                <div className="absolute inset-0 grid place-items-center">
                  <span className="ms text-[48px] text-white/40" aria-hidden="true">videocam_off</span>
                </div>
              )}
            </div>

            {/* Floating bottom controls */}
            <div className="px-4 pt-3 pb-[max(18px,env(safe-area-inset-bottom))] bg-gradient-to-t from-black/95 to-transparent shrink-0">
              <div className="grid grid-cols-[1fr_auto_auto_1fr] gap-2 items-center">
                <button
                  type="button"
                  disabled={!prevEv}
                  onClick={() => prevEv && setActiveId(prevEv.id)}
                  className="h-11 rounded-2xl bg-white/15 active:bg-white/25 disabled:opacity-30 text-sm font-semibold inline-flex items-center justify-center gap-1"
                >
                  <span className="ms text-[20px]" aria-hidden="true">chevron_left</span>
                  {t('cameras.history.prev')}
                </button>
                {selected.hasClip ? (
                  <a
                    href={`/api/casa/camera-events/${selected.id}/clip`}
                    download={`evento-${selected.id}.mp4`}
                    aria-label={t('cameras.history.downloadClip')}
                    className="w-11 h-11 rounded-2xl bg-white/15 active:bg-white/25 grid place-items-center"
                  >
                    <span className="ms text-[20px]" aria-hidden="true">download</span>
                  </a>
                ) : selected.hasPhoto ? (
                  <a
                    href={`/api/casa/camera-events/${selected.id}/photo`}
                    download={`evento-${selected.id}.jpg`}
                    aria-label={t('cameras.snapshot')}
                    className="w-11 h-11 rounded-2xl bg-white/15 active:bg-white/25 grid place-items-center"
                  >
                    <span className="ms text-[20px]" aria-hidden="true">download</span>
                  </a>
                ) : (
                  <span className="w-11" />
                )}
                <button
                  type="button"
                  aria-label={t('cameras.history.delete')}
                  onClick={() => del.mutate(selected.id)}
                  className="w-11 h-11 rounded-2xl bg-red-500/20 active:bg-red-500/35 text-red-400 grid place-items-center"
                >
                  <span className="ms text-[20px]" aria-hidden="true">delete</span>
                </button>
                <button
                  type="button"
                  disabled={!nextEv}
                  onClick={() => nextEv && setActiveId(nextEv.id)}
                  className="h-11 rounded-2xl bg-white/15 active:bg-white/25 disabled:opacity-30 text-sm font-semibold inline-flex items-center justify-center gap-1"
                >
                  {t('cameras.history.next')}
                  <span className="ms text-[20px]" aria-hidden="true">chevron_right</span>
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </section>
  );
}
