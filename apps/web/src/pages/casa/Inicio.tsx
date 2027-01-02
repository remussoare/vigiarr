import { lazy, Suspense, useEffect, useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { PublicUser, MediaItem } from '@vigiarr/shared';
import { CasaScope } from './CasaScope';
import { EmptyCasa } from './Empty';
import { useCasa, useEnergyDay, useEnergyNow } from './useCasa';
import { EnergyPill } from './EnergyPill';
import { Presence } from './Presence';
import { QuickActions } from './QuickActions';
import { RoomTile } from './RoomTile';
import { CameraGrid } from './CameraGrid';
import { ServerContainersBar, ServerContainersSummary } from './ServerContainersSummary';
import { RecentMediaVertical } from './RecentMediaVertical';
import { RecentMediaUnderCams } from './RecentMediaUnderCams';
import { useCasaActions } from './actions';
import { capitalize, condition, longDate, pct, temp } from './format';
import { hasControls, lightsPhrase, litCount, zoneDevices } from './summary';
import type { CasaState } from './types';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { useFeatures } from '../../ui/features';
import { useMediaOverview, useMediaQueueLive, useMediaMutations } from '../../media/useMedia';
import { DownloadsPill } from '../../media/components/DownloadsPill';
import { MediaCard } from '../../media/components/MediaCard';

// Modals are only mounted on user interaction: keep them out of Home's critical path.
const RoomDialog = lazy(() => import('./RoomDialog').then((m) => ({ default: m.RoomDialog })));
const DownloadsDialog = lazy(() => import('../../media/components/DownloadsPill').then((m) => ({ default: m.DownloadsDialog })));
const MediaDetailModal = lazy(() => import('../../media/components/MediaDetailModal').then((m) => ({ default: m.MediaDetailModal })));
const DeleteMediaConfirmModal = lazy(() => import('../../media/components/DeleteMediaConfirmModal').then((m) => ({ default: m.DeleteMediaConfirmModal })));

function Weather({ w, className = '', compact = false, onClick }: { w: NonNullable<CasaState['weather']>; className?: string; compact?: boolean; onClick?: () => void }) {
  const { t } = useTranslation('home');
  const [text, icon] = condition(w.condition);
  if (compact) {
    const subParts = [
      w.feels != null ? t('weather.feels', { temp: temp(w.feels) }) : null,
      w.humidity != null ? pct(w.humidity) : null,
      w.wind != null ? `${Math.round(w.wind)} km/h` : null,
    ].filter(Boolean);
    return (
      <button type="button" onClick={onClick} className={`wx wx-card ${className}`.trim()} aria-label={t('weather.aria')}>
        <span className="ms f" aria-hidden="true">{icon}</span>
        <span className="wx-card-body">
          <span className="wx-card-top">
            <b>{temp(w.temp)}</b>
            <span>{text}</span>
          </span>
          {subParts.length > 0 && <span className="wx-card-sub">{subParts.join(' · ')}</span>}
        </span>
      </button>
    );
  }
  const parts = [text, w.feels != null ? t('weather.feels', { temp: temp(w.feels) }) : null, w.humidity != null ? pct(w.humidity) : null, w.wind != null ? `${Math.round(w.wind)} km/h` : null].filter(Boolean);
  return (
    <button type="button" onClick={onClick} className={`wx ${className}`.trim()} aria-label={t('weather.aria')}>
      <span className="ms f" aria-hidden="true">{icon}</span>
      <b>{temp(w.temp)}</b>
      <span>{parts.join(' · ')}</span>
    </button>
  );
}

function WeatherDialog({ w, onClose }: { w: NonNullable<CasaState['weather']>; onClose: () => void }) {
  const { t } = useTranslation('home');
  const [text, icon] = condition(w.condition);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const fmtHour = (iso: string) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso.slice(11, 16) : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };
  const fmtDay = (iso: string, idx: number) => {
    if (idx === 0) return t('weather.today');
    const d = new Date(`${iso}T12:00:00`);
    return Number.isNaN(d.getTime()) ? iso : capitalize(d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' }));
  };

  const metrics = [
    w.feels != null ? { label: t('weather.feelsLabel'), value: temp(w.feels), icon: 'thermostat' } : null,
    w.humidity != null ? { label: t('weather.humidity'), value: pct(w.humidity), icon: 'water_drop' } : null,
    w.wind != null ? { label: t('weather.wind'), value: `${Math.round(w.wind)} km/h`, icon: 'air' } : null,
    w.pressure != null ? { label: t('weather.pressure'), value: `${Math.round(w.pressure)} hPa`, icon: 'compress' } : null,
    w.visibility != null ? { label: t('weather.visibility'), value: `${w.visibility} km`, icon: 'visibility' } : null,
    w.uvIndex != null ? { label: t('weather.uvIndex'), value: String(w.uvIndex), icon: 'wb_sunny' } : null,
    w.sunrise ? { label: t('weather.sunrise'), value: fmtHour(w.sunrise), icon: 'wb_twilight' } : null,
    w.sunset ? { label: t('weather.sunset'), value: fmtHour(w.sunset), icon: 'nights_stay' } : null,
  ].filter((m): m is { label: string; value: string; icon: string } => m !== null);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={t('weather.title')}
    >
      <div
        className="w-full max-w-lg max-h-[88dvh] overflow-y-auto rounded-2xl bg-[var(--surface)] border border-[var(--border)] shadow-2xl p-5 flex flex-col gap-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-title text-lg font-bold text-[var(--ink)]">{t('weather.title')}</h2>
            {w.name && <p className="text-xs text-[var(--muted)]">{w.name}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('weather.close')}
            className="w-8 h-8 rounded-lg grid place-items-center text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-2)] transition-colors cursor-pointer"
          >
            <span className="ms text-[18px]" aria-hidden="true">close</span>
          </button>
        </div>

        <div className="flex items-center gap-4 px-4 py-3 rounded-xl bg-[var(--surface-2)] border border-[var(--border)]">
          <span className="ms f text-[44px] text-[#e9d27a]" aria-hidden="true">{icon}</span>
          <div className="min-w-0">
            <div className="text-3xl font-bold tracking-tight text-[var(--ink)] leading-none">{temp(w.temp)}</div>
            <div className="text-sm text-[var(--muted)] mt-1">{text}</div>
          </div>
        </div>

        {metrics.length > 0 && (
          <div className="grid grid-cols-2 gap-2.5">
            {metrics.map((m) => (
              <div key={m.label} className="flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)]">
                <span className="ms text-[18px] text-[var(--muted)]" aria-hidden="true">{m.icon}</span>
                <div className="min-w-0">
                  <div className="text-[11px] text-[var(--muted)] leading-tight">{m.label}</div>
                  <div className="text-sm font-semibold text-[var(--ink)]">{m.value}</div>
                </div>
              </div>
            ))}
          </div>
        )}

        {w.hourly && w.hourly.length > 0 && (
          <div className="flex flex-col gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--muted)] m-0">{t('weather.hourly')}</h3>
            <div className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {w.hourly.slice(0, 18).map((h) => {
                const [, hIcon] = condition(h.condition);
                return (
                  <div
                    key={h.time}
                    className="shrink-0 w-[62px] flex flex-col items-center gap-1 py-2 px-1.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)]"
                  >
                    <span className="text-[11px] text-[var(--muted)] tabular-nums">{fmtHour(h.time)}</span>
                    <span className="ms f text-[20px] text-[#e9d27a]" aria-hidden="true">{hIcon}</span>
                    <span className="text-xs font-bold text-[var(--ink)] tabular-nums">{temp(h.temp)}</span>
                    {h.precipProb != null && h.precipProb > 0 && (
                      <span className="text-[10px] font-semibold text-sky-400 tabular-nums">{h.precipProb}%</span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {w.daily && w.daily.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--muted)] m-0">{t('weather.daily')}</h3>
            <div className="rounded-xl bg-[var(--surface-2)] border border-[var(--border)] divide-y divide-[var(--border)]">
              {w.daily.map((d, idx) => {
                const [, dIcon] = condition(d.condition);
                return (
                  <div key={d.date} className="grid grid-cols-[minmax(0,1fr)_auto_44px_auto] items-center gap-3 px-3 py-2 text-xs">
                    <span className="font-semibold text-[var(--ink)] truncate">{fmtDay(d.date, idx)}</span>
                    <span className="ms f text-[18px] text-[#e9d27a]" aria-hidden="true">{dIcon}</span>
                    <span className="text-[11px] font-semibold text-sky-400 text-right tabular-nums">
                      {d.precipProb != null && d.precipProb > 0 ? `${d.precipProb}%` : ''}
                    </span>
                    <span className="tabular-nums text-right">
                      <span className="text-[var(--muted)]">{temp(d.min)}</span>
                      <span className="text-[var(--muted)] mx-1">/</span>
                      <span className="font-bold text-[var(--ink)]">{temp(d.max)}</span>
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {w.provider === 'open-meteo' && (
          <p className="text-[11px] text-[var(--muted)] text-right m-0">{t('weather.sourceOpenMeteo')}</p>
        )}
      </div>
    </div>
  );
}

/** Full-width horizontal strip of recently added movies and series (below Outdoor). */
function RecentMediaStrip({
  items,
  onSelectItem,
}: {
  items: MediaItem[];
  onSelectItem: (item: MediaItem) => void;
}) {
  const { t } = useTranslation('home');
  const [filter, setFilter] = useState<'all' | 'movie' | 'tv'>('all');
  const scrollRef = useRef<HTMLDivElement>(null);

  const filtered = items.filter((i) => {
    if (filter === 'all') return true;
    return i.type === filter;
  });

  const scroll = (dir: 'left' | 'right') => {
    if (!scrollRef.current) return;
    scrollRef.current.scrollBy({ left: dir === 'left' ? -500 : 500, behavior: 'smooth' });
  };

  if (items.length === 0) {
    return (
      <section className="media-strip" aria-label={t('media.recentAria')}>
        <div className="media-strip-head">
          <div className="media-strip-left">
            <h2 className="media-strip-title">
              <span className="ms" aria-hidden="true">movie</span>
              {t('media.recentlyAdded')}
            </h2>
          </div>
        </div>
        <div style={{ padding: '24px 16px', textAlign: 'center', background: 'var(--s1)', border: '1px solid var(--line)', borderRadius: '14px', color: 'var(--mu)', fontSize: '13px' }}>
          {t('media.emptyStrip')}
        </div>
      </section>
    );
  }

  return (
    <section className="media-strip" aria-label={t('media.recentAria')}>
      <div className="media-strip-head">
        <div className="media-strip-left flex-wrap">
          <Link to="/multimedia" className="media-strip-title hover:text-[var(--accent)] transition-colors no-underline">
            {t('media.recentlyAdded')}
          </Link>
          <div className="inline-flex items-center gap-1 bg-[var(--surface-2)] p-0.5 rounded-full border border-[var(--border)] text-[11px]">
            <button
              type="button"
              className={`px-2.5 py-0.5 rounded-full font-medium transition-all cursor-pointer ${
                filter === 'all'
                  ? 'bg-[var(--selected-bg)] text-[var(--selected-ink)] font-bold'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
              onClick={() => setFilter('all')}
            >
              {t('media.all', { count: items.length })}
            </button>
            <button
              type="button"
              className={`px-2.5 py-0.5 rounded-full font-medium transition-all cursor-pointer ${
                filter === 'movie'
                  ? 'bg-[var(--selected-bg)] text-[var(--selected-ink)] font-bold'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
              onClick={() => setFilter('movie')}
            >
              {t('media.movies')}
            </button>
            <button
              type="button"
              className={`px-2.5 py-0.5 rounded-full font-medium transition-all cursor-pointer ${
                filter === 'tv'
                  ? 'bg-[var(--selected-bg)] text-[var(--selected-ink)] font-bold'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
              onClick={() => setFilter('tv')}
            >
              {t('media.series')}
            </button>
          </div>
        </div>

        <div className="media-strip-actions">
          <button
            type="button"
            className="ib sm"
            onClick={() => scroll('left')}
            title={t('media.scrollLeft')}
          >
            <span className="ms" style={{ fontSize: '18px' }}>chevron_left</span>
          </button>
          <button
            type="button"
            className="ib sm"
            onClick={() => scroll('right')}
            title={t('media.scrollRight')}
          >
            <span className="ms" style={{ fontSize: '18px' }}>chevron_right</span>
          </button>
        </div>
      </div>

      <div ref={scrollRef} className="media-strip-row">
        {filtered.map((item) => (
          <MediaCard
            key={item.id}
            item={item}
            onClick={() => onSelectItem(item)}
          />
        ))}
      </div>
    </section>
  );
}

/** Home: greeting, energy, presence, weather, quick access, downloads, rooms and recent media. */
export function Inicio({ user }: { user: PublicUser }) {
  const { t } = useTranslation('home');
  const { state, loading } = useCasa();
  const connected = state && state.status !== 'unset';
  const CASA_CONNECTED_KEY = 'vigiarr.home.casaConnected';
  const likelyConnected = (() => {
    if (state) return Boolean(connected);
    try {
      return localStorage.getItem(CASA_CONNECTED_KEY) === '1';
    } catch {
      return false;
    }
  })();
  useEffect(() => {
    if (!state) return;
    try {
      if (connected) localStorage.setItem(CASA_CONNECTED_KEY, '1');
      else localStorage.removeItem(CASA_CONNECTED_KEY);
    } catch {
      /* ignore */
    }
  }, [state, connected]);
  const energy = useEnergyNow(likelyConnected);
  const day = useEnergyDay(likelyConnected);
  const { lightsOff } = useCasaActions();
  const [open, setOpen] = useState<string | null>(null);
  const DISMISS_EMPTY_KEY = 'vigiarr.home.dismissEmptyCasa';
  const [emptyDismissed, setEmptyDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(DISMISS_EMPTY_KEY) === '1';
    } catch {
      return false;
    }
  });
  const dismissEmptyCasa = () => {
    setEmptyDismissed(true);
    try {
      localStorage.setItem(DISMISS_EMPTY_KEY, '1');
    } catch {
      /* ignore */
    }
  };
  const features = useFeatures();
  const down = state?.status === 'down' || state?.status === 'connecting';
  const openZone = state && open ? state.floors.flatMap((f) => f.zones.map((z) => ({ z, f })) ).find((x) => x.z.id === open) : undefined;

  // Media and Downloads integration
  const [isWeatherOpen, setIsWeatherOpen] = useState(false);
  const [isDownloadsOpen, setIsDownloadsOpen] = useState(false);
  const [selectedMedia, setSelectedMedia] = useState<MediaItem | null>(null);
  const [deleteTargetItem, setDeleteTargetItem] = useState<MediaItem | null>(null);
  const { data: overview, isPending: overviewPending } = useMediaOverview();
  const { downloads: liveDownloads } = useMediaQueueLive(overview?.downloads);
  const mutations = useMediaMutations();

  const downloads = liveDownloads ?? overview?.downloads ?? [];
  const recentItems = overview?.recentlyAdded ?? [];

  const handlePlay = (item: MediaItem) => {
    const playUrl =
      item.jellyfinUrl ||
      item.webUrl ||
      (item.mediaSource === 'plex' ? item.plexUrl : null) ||
      overview?.jellyfinUrl ||
      (overview?.plexUrl ? overview.plexUrl : null);
    if (playUrl) {
      window.open(playUrl, '_blank', 'noopener,noreferrer');
    }
  };

  const handleToggleWatched = (id: string) => {
    mutations.watchedMutation.mutate(id, {
      onSuccess: ({ isWatched }) => {
        if (selectedMedia?.id === id) {
          setSelectedMedia({ ...selectedMedia, isWatched });
        }
      },
    });
  };

  const HOME_SETTINGS_CACHE_KEY = 'vigiarr.home.layoutSettings';
  type HomeSettings = {
    casaRoomsView?: 'tarjetas' | 'tarjetas-2' | 'baldosas' | 'baldosas-v3';
    casaRoomsCols?: number;
    casaRoomsUniformSize?: boolean;
    casaHomeTitle?: string;
    weatherProvider?: 'ha' | 'open-meteo';
    weatherLocation?: { name: string; lat: number; lon: number; country?: string; admin1?: string } | null;
    casaHeaderLayout?: 'actual' | 'estado' | 'sistema-arriba';
    casaShowServerSummary?: boolean;
    casaServerSummaryView?: 'lateral' | 'horizontal' | 'oculto';
    casaMediaView?: 'horizontal' | 'vertical' | 'debajo-camaras' | 'oculto';
    casaMediaLimit?: number;
    casaCamerasLimit?: number;
    casaCameraOrder?: string[];
  };

  const settings = useQuery({
    queryKey: ['ui-defaults'],
    queryFn: async () => {
      const res = await api<HomeSettings>('/ui-defaults');
      try {
        localStorage.setItem(HOME_SETTINGS_CACHE_KEY, JSON.stringify(res));
      } catch {
        /* ignore */
      }
      return res;
    },
    initialData: () => {
      try {
        const raw = localStorage.getItem(HOME_SETTINGS_CACHE_KEY);
        return raw ? (JSON.parse(raw) as HomeSettings) : undefined;
      } catch {
        return undefined;
      }
    },
    initialDataUpdatedAt: 0,
    staleTime: 60_000,
    retry: false,
  });
  const roomsView = settings.data?.casaRoomsView ?? 'baldosas';
  const roomsCols = settings.data?.casaRoomsCols ?? 3;
  const roomsUniformSize = settings.data?.casaRoomsUniformSize ?? false;
  const useOpenMeteo = settings.data?.weatherProvider === 'open-meteo' && Boolean(settings.data?.weatherLocation);
  const weatherQ = useQuery({
    queryKey: ['casa', 'weather', settings.data?.weatherLocation?.lat, settings.data?.weatherLocation?.lon],
    queryFn: () => api<{ weather: CasaState['weather'] }>('/casa/weather'),
    enabled: useOpenMeteo,
    staleTime: 5 * 60_000,
    refetchInterval: 15 * 60_000,
    retry: false,
  });
  const activeWeather = (useOpenMeteo ? weatherQ.data?.weather : null) ?? state?.weather ?? null;
  const homeHeading = settings.data?.casaHomeTitle?.trim() || t('greeting', { name: capitalize(user.username) });
  const renderHeading = () => <h1 className="truncate">{homeHeading}</h1>;
  const headerLayout = settings.data?.casaHeaderLayout ?? 'actual';
  const serverSummaryView =
    settings.data?.casaServerSummaryView ??
    (settings.data?.casaShowServerSummary === false ? 'oculto' : 'lateral');
  const showServerSummary = serverSummaryView === 'lateral';
  const showServerBar = serverSummaryView === 'horizontal';
  const mediaView = settings.data?.casaMediaView ?? 'debajo-camaras';
  const mediaLimit = settings.data?.casaMediaLimit ?? 4;
  const camerasLimit = settings.data?.casaCamerasLimit ?? 4;
  const cameraOrder = settings.data?.casaCameraOrder;
  const hasCameras = !!connected && Object.values(state?.devices ?? {}).some((d) => d.kind === 'camera');
  const hasCenterCol = hasCameras || (mediaView === 'debajo-camaras' && recentItems.length > 0);
  const hasSideCol = showServerSummary || (mediaView === 'vertical' && (overviewPending || recentItems.length > 0));
  const showUnsetDownloads = downloads.length > 0 || Boolean(overview) || features?.multimedia === true;

  return (
    <CasaScope>
      {headerLayout === 'sistema-arriba' ? (
        <header className="hd hd-sys-top">
          <div>
            {renderHeading()}
            <p>{longDate()}</p>
          </div>
          {connected ? (
            <div className="hd-sys-right">
              {showServerBar && <ServerContainersBar inline />}
              <DownloadsPill
                downloads={downloads}
                onClick={() => setIsDownloadsOpen(true)}
              />
              <span className="hd-sep" aria-hidden="true" />
              <Presence people={state!.people} />
            </div>
          ) : (
            state?.status === 'unset' && (activeWeather || showUnsetDownloads) && (
              <div className="hd-sys-right">
                {activeWeather && (
                  <Weather w={activeWeather} compact onClick={() => setIsWeatherOpen(true)} />
                )}
                {showUnsetDownloads && (
                  <DownloadsPill
                    downloads={downloads}
                    onClick={() => setIsDownloadsOpen(true)}
                  />
                )}
              </div>
            )
          )}
        </header>
      ) : (
        <header className={`hd hd-home${headerLayout === 'estado' ? ' hd-home-estado' : ''}`}>
          <div className="hd-brand">
            <div className="hd-greet">
              {renderHeading()}
              <p>{longDate()}</p>
            </div>
            {activeWeather && (
              <Weather
                w={activeWeather}
                compact
                className={headerLayout === 'estado' || !connected ? '' : 'wx-mobile-hero'}
                onClick={() => setIsWeatherOpen(true)}
              />
            )}
          </div>
          {connected && (
            <div className="hd-energy">
              {energy && <EnergyPill now={energy} day={day} />}
            </div>
          )}
          {connected && (
            <div className="hd-presence">
              <Presence people={state!.people} />
            </div>
          )}
          {!connected && state?.status === 'unset' && showUnsetDownloads && (
            <div className="hd-presence">
              <DownloadsPill
                downloads={downloads}
                onClick={() => setIsDownloadsOpen(true)}
              />
            </div>
          )}
        </header>
      )}

      {loading && !state && <p className="zlabel" role="status">{t('loading')}</p>}
      {state && state.status === 'unset' && (
        <div className="flex flex-col gap-4">
          {!emptyDismissed && <EmptyCasa admin={user.role === 'admin'} onDismiss={dismissEmptyCasa} />}
          {showServerBar && <ServerContainersBar inline={false} />}
          {showServerSummary ? (
            <div className="flex flex-col gap-4">
              <ServerContainersSummary />
              {recentItems.length > 0 && (
                <RecentMediaStrip items={recentItems} onSelectItem={setSelectedMedia} />
              )}
            </div>
          ) : (
            recentItems.length > 0 && (
              <RecentMediaStrip items={recentItems} onSelectItem={setSelectedMedia} />
            )
          )}
        </div>
      )}
      {connected && state && (
        <>
          {down && (
            <div className="down" role="status">
              <span className="ms" aria-hidden="true">cloud_off</span>
              {t('haDown')}
            </div>
          )}
          {headerLayout === 'sistema-arriba' ? (
            <div className="actrow actrow-d">
              <div className="actrow-d-left">
                {activeWeather && <Weather w={activeWeather} onClick={() => setIsWeatherOpen(true)} />}
              </div>
              <div className="actrow-d-center">
                {energy && <EnergyPill now={energy} day={day} />}
              </div>
              <div className="actrow-d-right">
                <div className="qa-wrap"><QuickActions state={state} /></div>
              </div>
            </div>
          ) : (
            <div className="actrow">
              {headerLayout === 'actual' && activeWeather && <Weather w={activeWeather} className="wx-row" onClick={() => setIsWeatherOpen(true)} />}
              <div className="qa-wrap"><QuickActions state={state} /></div>
              <div className="actrow-right">
                {showServerBar && <ServerContainersBar inline />}
                <DownloadsPill
                  downloads={downloads}
                  onClick={() => setIsDownloadsOpen(true)}
                />
              </div>
            </div>
          )}
          <div className={`cols${hasCenterCol ? ' with-cams' : ' no-cams'}${hasSideCol ? ' with-side' : ' no-side'}`}>
            <div className={`casa-rooms-col ${down ? 'stale' : ''}`} {...(down ? { 'aria-disabled': true } : {})}>
              {state.floors.map((f) => ({ ...f, zones: f.zones.filter((z) => hasControls(zoneDevices(state, z))) })).filter((f) => f.zones.length > 0).map((f) => {
                const devs = f.zones.flatMap((z) => zoneDevices(state, z));
                const lights = devs.filter((d) => d.kind === 'light');
                const lit = litCount(devs);
                const tail = f.outdoor && state.weather?.temp != null ? temp(state.weather.temp) : undefined;
                return (
                  <section key={f.id} className="floor" aria-label={f.name}>
                    <div className="fh">
                      <h2>{f.name}</h2>
                      <span>{lightsPhrase(lit, tail)}</span>
                      <button
                        type="button"
                        className={`lnk lnk-icon${lit > 0 ? ' lit' : ''}`}
                        aria-label={t('turnOffFloor')}
                        title={t('turnOffFloor')}
                        onClick={() => void lightsOff(`/casa/floor/${encodeURIComponent(f.id)}/off`, lights, f.name.toLowerCase())}
                      >
                        <span className="ms" aria-hidden="true">power_settings_new</span>
                      </button>
                    </div>
                    <ul
                      className={`rooms ${roomsView === 'baldosas' || roomsView === 'baldosas-v3' ? 'view-baldosas' : ''}`}
                      style={
                        roomsView === 'baldosas' || roomsView === 'baldosas-v3'
                          ? ({
                              '--rb-cols': roomsUniformSize
                                ? roomsCols
                                : Math.max(1, Math.min(roomsCols, f.zones.length)),
                            } as React.CSSProperties)
                          : undefined
                      }
                    >
                      {f.zones.map((z) => (
                        <RoomTile
                          key={z.id}
                          zone={z}
                          devs={zoneDevices(state, z)}
                          onOpen={() => setOpen(z.id)}
                          view={roomsView}
                        />
                      ))}
                    </ul>
                  </section>
                );
              })}
            </div>
            {hasCenterCol && (
              <div className="casa-center-col">
                <CameraGrid state={state} limit={camerasLimit} order={cameraOrder} />
                {mediaView === 'debajo-camaras' && recentItems.length > 0 && (
                  <RecentMediaUnderCams
                    items={recentItems}
                    limit={mediaLimit}
                    onSelectItem={setSelectedMedia}
                  />
                )}
              </div>
            )}
            {hasSideCol && (
              <aside className="casa-side-col">
                {showServerSummary && <ServerContainersSummary />}
                {mediaView === 'vertical' && recentItems.length > 0 && (
                  <RecentMediaVertical
                    items={recentItems}
                    limit={mediaLimit}
                    onSelectItem={setSelectedMedia}
                  />
                )}
              </aside>
            )}
          </div>

          {/* Horizontal carousel of recently added movies and series (only if mediaView is horizontal — shows all items) */}
          {mediaView === 'horizontal' && (
            <RecentMediaStrip
              items={recentItems}
              onSelectItem={setSelectedMedia}
            />
          )}

          {openZone && (
            <Suspense fallback={null}>
              <RoomDialog state={state} zone={openZone.z} floorName={openZone.f.name} onClose={() => setOpen(null)} />
            </Suspense>
          )}
        </>
      )}

      {isWeatherOpen && activeWeather && (
        <WeatherDialog
          w={activeWeather}
          onClose={() => setIsWeatherOpen(false)}
        />
      )}

      {isDownloadsOpen && (
        <Suspense fallback={null}>
          <DownloadsDialog
            downloads={downloads}
            cleanuparr={overview?.cleanuparr}
            onClose={() => setIsDownloadsOpen(false)}
          />
        </Suspense>
      )}

      {selectedMedia && (
        <Suspense fallback={null}>
          <MediaDetailModal
            item={selectedMedia}
            onPlay={handlePlay}
            onToggleWatched={handleToggleWatched}
            onDelete={() => setDeleteTargetItem(selectedMedia)}
            onClose={() => setSelectedMedia(null)}
          />
        </Suspense>
      )}

      {deleteTargetItem && (
        <Suspense fallback={null}>
          <DeleteMediaConfirmModal
            item={deleteTargetItem}
            isDeleting={mutations.deleteLibraryMutation.isPending}
            onCancel={() => setDeleteTargetItem(null)}
            onConfirm={(options) => {
              mutations.deleteLibraryMutation.mutate(
                {
                  id: deleteTargetItem.id,
                  deleteFiles: options.deleteFiles,
                  deleteSeries: options.deleteSeries,
                  title: deleteTargetItem.title,
                },
                {
                  onSuccess: () => {
                    if (selectedMedia?.id === deleteTargetItem.id) setSelectedMedia(null);
                    setDeleteTargetItem(null);
                  },
                },
              );
            }}
          />
        </Suspense>
      )}
    </CasaScope>
  );
}
