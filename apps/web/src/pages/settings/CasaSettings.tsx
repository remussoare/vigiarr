import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import { Button, Card } from '../../ui/kit';
import { useFormat } from '../../i18n/useFormat';

const OnvifCamerasSettings = lazy(() => import('./OnvifCamerasSettings').then((m) => ({ default: m.OnvifCamerasSettings })));

type Kind = 'light' | 'blind' | 'garage' | 'climate' | 'media' | 'appliance' | 'camera' | 'sensor' | 'scene' | 'weather' | 'person';
interface AdminDevice { id: string; found: boolean; name: string; kind: Kind | null; zone: string | null; zoneName: string | null; visible: boolean; hidden: number | null; isNew: boolean; state: string; autoVisible?: boolean }
interface DevicesRes { status: string; devices: AdminDevice[] }
interface AdminZone { id: string; haName: string; name: string; floor: string; mergedInto: string | null; hidden: boolean; icon: string; devices: number }
interface AdminFloor { id: string; name: string; outdoor: boolean }
interface SensorsRes { sensors: { id: string; name: string; unit: string | null; deviceClass: string | null }[]; defaults: Record<string, string>; fields: string[]; defaultPrice: number }
interface WeatherLoc { name: string; lat: number; lon: number; country?: string; admin1?: string }
interface SettingsRes { casaQuick?: string[]; casaEnergy?: Record<string, string>; kwhPrice?: number; kwhSellPrice?: number; priceBuyEntity?: string; priceSellEntity?: string; casaRoomsView?: 'tarjetas' | 'tarjetas-2' | 'baldosas' | 'baldosas-v3'; casaRoomsCols?: number; casaRoomsUniformSize?: boolean; casaHomeTitle?: string; weatherProvider?: 'ha' | 'open-meteo'; weatherLocation?: WeatherLoc | null; casaHeaderLayout?: 'actual' | 'estado' | 'sistema-arriba'; casaShowServerSummary?: boolean; casaServerSummaryView?: 'lateral' | 'horizontal' | 'oculto'; casaMediaView?: 'horizontal' | 'vertical' | 'debajo-camaras' | 'oculto'; casaMediaLimit?: number; casaCamerasLimit?: number; casaCameraOrder?: string[]; casaCameraLiveHome?: boolean; casaCameraMobileLayout?: 'grid' | 'row'; onvifEventsRetentionDays?: number; onvifEventsMaxCount?: number; onvifEventsRecordClip?: boolean }

/** The texts for each type are in `settings-casa:kinds.<kind>`, and those for each energy field in `settings-casa:fields.<id>`. */
const KIND_ICON: Record<Kind, string> = { light: 'lightbulb', blind: 'blinds', garage: 'garage', climate: 'device_thermostat', media: 'tv', appliance: 'power', camera: 'videocam', sensor: 'sensors', scene: 'movie', weather: 'cloud', person: 'person' };
const SETTABLE: Kind[] = ['light', 'blind', 'garage', 'climate', 'media', 'appliance', 'camera', 'sensor', 'scene'];
const sel = 'h-9 rounded-xl bg-surface-2 border border-border px-2 text-sm text-ink';
const inp = 'h-9 rounded-xl bg-surface-2 border border-border px-3 text-sm text-ink min-w-0';

/** Settings › Home (admin only): Home Assistant (devices, zones, energy), native Integrations (cameras…) and Home layout. */
export function CasaSettings() {
  const { t } = useTranslation('settings-casa');
  const [searchParams, setSearchParams] = useSearchParams();
  type CasaTab = 'dispositivos' | 'zonas' | 'energia' | 'camaras' | 'inicio';
  const rawTab = searchParams.get('tab');
  const tab: CasaTab =
    rawTab === 'zonas' || rawTab === 'energia' || rawTab === 'camaras' || rawTab === 'inicio'
      ? rawTab
      : 'dispositivos';
  const setTab = (next: CasaTab) => {
    setSearchParams(next === 'dispositivos' ? {} : { tab: next }, { replace: true });
  };
  const groups = [
    { id: 'ha', label: t('tabGroups.ha'), tabs: ['dispositivos', 'zonas', 'energia'] as const },
    { id: 'integrations', label: t('tabGroups.integrations'), tabs: ['camaras'] as const },
    { id: 'home', label: t('tabGroups.home'), tabs: ['inicio'] as const },
  ];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-end gap-4 flex-wrap" role="tablist" aria-label={t('tabsAria')}>
        {groups.map((g) => (
          <div key={g.id} className="flex flex-col gap-1">
            <span className="text-[10.5px] font-semibold uppercase tracking-wider text-muted px-1">{g.label}</span>
            <div className="c-seg self-start">
              {g.tabs.map((id) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={tab === id}
                  aria-pressed={tab === id}
                  onClick={() => setTab(id)}
                >
                  {t(`tabs.${id}`)}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      {tab === 'dispositivos' && <Devices />}
      {tab === 'zonas' && <Zones />}
      {tab === 'energia' && <EnergyMap />}
      {tab === 'camaras' && (
        <Suspense fallback={null}>
          <OnvifCamerasSettings />
        </Suspense>
      )}
      {tab === 'inicio' && <CasaHomeLayout />}
    </div>
  );
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: ['admin', 'casa'] }), qc.invalidateQueries({ queryKey: ['casa'] })]);
}

function Devices() {
  const { t } = useTranslation('settings-casa');
  const q = useQuery({ queryKey: ['admin', 'casa', 'devices'], queryFn: () => api<DevicesRes>('/admin/casa/devices'), refetchInterval: 15_000 });
  const zonesQ = useQuery({ queryKey: ['admin', 'casa', 'zones'], queryFn: () => api<{ floors: AdminFloor[]; zones: AdminZone[] }>('/admin/casa/zones') });
  const inval = useInvalidate();
  const [showHidden, setShowHidden] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'problems'>('all');
  const [kindFilter, setKindFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const quick = useQuickSetting();
  const [editing, setEditing] = useState<string | null>(null);
  const addAll = useMutation({ mutationFn: () => api<{ added: number }>('/admin/casa/entity/add-all-new', { method: 'POST' }), onSuccess: inval });
  const patch = useMutation({ mutationFn: (v: { id: string; body: Record<string, unknown> }) => api(`/admin/casa/entity/${encodeURIComponent(v.id)}`, { method: 'PATCH', json: v.body }), onSuccess: inval });

  // Only Home Assistant entities live here (native ONVIF integrations live in Casa › Integrations).
  const list = (q.data?.devices ?? []).filter((d) => !d.id.startsWith('onvif:'));
  const norm = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const term = norm(search.trim());
  const isProblem = (d: AdminDevice) => !d.found || WARN_STATES.has((d.state ?? '').trim().toLowerCase());
  const isActive = (d: AdminDevice) => d.found && ACTIVE_STATES.has((d.state ?? '').trim().toLowerCase());
  // Base list before status/kind pills
  const baseList = term
    ? list.filter((d) => norm(`${d.name} ${d.id} ${d.zoneName ?? ''}`).includes(term))
    : list.filter((d) => (d.visible || showHidden || !d.found) && (d.kind !== null || !d.found));
  const counts = {
    all: baseList.length,
    active: baseList.filter(isActive).length,
    problems: baseList.filter(isProblem).length,
  };
  const shown = baseList.filter((d) => {
    if (statusFilter === 'active' && !isActive(d)) return false;
    if (statusFilter === 'problems' && !isProblem(d)) return false;
    if (kindFilter !== 'all' && d.kind !== kindFilter) return false;
    return true;
  });
  const fresh = shown.filter((d) => d.isNew);
  const byZone = useMemo(() => {
    const m = new Map<string, AdminDevice[]>();
    for (const d of shown.filter((x) => !x.isNew)) {
      const k = !d.found ? t('devices.notFoundGroup') : d.visible ? (d.zoneName ?? t('devices.noZone')) : term ? t('devices.notInHome') : (d.zoneName ?? t('devices.noZone'));
      m.set(k, [...(m.get(k) ?? []), d]);
    }
    return [...m.entries()];
  }, [shown, t]);

  if (q.data?.status === 'unset') return <Card><p className="text-muted">{t('devices.connectHa')}</p></Card>;
  return (
    <div className="flex flex-col gap-4">
      {(q.data?.status === 'down' || q.data?.status === 'connecting') && (
        <Card className="!p-3 border-amber-500/40 bg-amber-500/10 text-amber-500 text-sm flex items-center gap-2">
          <span aria-hidden className="ms text-[18px]">cloud_off</span>
          <span>{t('devices.haDown')}</span>
        </Card>
      )}
      <Card className="!p-4 flex flex-col gap-3">
        <div className="flex items-center gap-3 flex-wrap">
          <label className="flex-1 min-w-[200px] relative">
            <span aria-hidden className="ms absolute left-2.5 top-1/2 -translate-y-1/2 text-[18px] text-muted">search</span>
            <input type="search" role="searchbox" aria-label={t('devices.searchAria')} placeholder={t('devices.searchPlaceholder')} className={`${inp} w-full pl-9`} value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <select
            aria-label={t('devices.filters.kindAria')}
            className={sel}
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value)}
          >
            <option value="all">{t('devices.filters.allKinds')}</option>
            {SETTABLE.map((k) => (
              <option key={k} value={k}>{t(`kinds.${k}`)}</option>
            ))}
          </select>
          <label className="c-sub flex items-center gap-2 cursor-pointer"><input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} />{t('devices.showHidden')}</label>
        </div>
        <div className="c-seg self-start flex-wrap" role="radiogroup" aria-label={t('devices.filters.statusAria')}>
          <button type="button" role="radio" aria-checked={statusFilter === 'all'} onClick={() => setStatusFilter('all')}>
            {t('devices.filters.all')} <b className="ml-1 tabular-nums">{counts.all}</b>
          </button>
          <button type="button" role="radio" aria-checked={statusFilter === 'active'} onClick={() => setStatusFilter('active')}>
            {t('devices.filters.active')} <b className="ml-1 tabular-nums">{counts.active}</b>
          </button>
          <button type="button" role="radio" aria-checked={statusFilter === 'problems'} onClick={() => setStatusFilter('problems')}>
            {t('devices.filters.problems')} <b className="ml-1 tabular-nums">{counts.problems}</b>
          </button>
        </div>
      </Card>
      {fresh.length > 0 && (
        <Card className="!p-4 flex flex-col gap-2" >
          <div className="flex items-center gap-3 flex-wrap">
            <b className="text-[15px]">{t('devices.new')}</b>
            <span className="c-sub">{t('devices.unreviewed', { count: fresh.length })}</span>
            <Button size="sm" className="ml-auto" disabled={addAll.isPending} onClick={() => addAll.mutate()}>{t('devices.addAll')}</Button>
          </div>
          {fresh.map((d) => <Row key={d.id} d={d} zones={zonesQ.data?.zones ?? []} floors={zonesQ.data?.floors ?? []} quick={quick} open={editing === d.id} onToggle={() => setEditing(editing === d.id ? null : d.id)} onSave={(body) => patch.mutate({ id: d.id, body })} />)}
        </Card>
      )}
      <Card className="!p-4 flex flex-col gap-3">
        <b className="text-[15px]">{t('devices.title')}</b>
        {term && shown.length === 0 && <p className="c-sub">{t('devices.noMatch', { term: search.trim() })}</p>}
        {q.isLoading && <p className="c-sub">{t('loading')}</p>}
        {byZone.map(([zone, items]) => (
          <section key={zone} aria-label={zone} className="flex flex-col gap-1">
            <div className="c-head">{zone}</div>
            {items.map((d) => <Row key={d.id} d={d} zones={zonesQ.data?.zones ?? []} floors={zonesQ.data?.floors ?? []} quick={quick} open={editing === d.id} onToggle={() => setEditing(editing === d.id ? null : d.id)} onSave={(body) => patch.mutate({ id: d.id, body })} />)}
          </section>
        ))}
      </Card>
    </div>
  );
}

const ACTIVE_STATES = new Set(['on', 'open', 'opening', 'playing', 'heat', 'cool', 'heat_cool', 'auto', 'fan_only', 'dry', 'cleaning', 'returning', 'home']);
const WARN_STATES = new Set(['unavailable', 'unknown', 'problem', 'error']);

function DeviceStatePill({ state }: { state: string }) {
  const { t } = useTranslation('settings-casa');
  const raw = (state ?? '').trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  const label = t(`states.${lower}`, { defaultValue: raw });
  if (WARN_STATES.has(lower)) {
    return <span className="s-pill s-pill-warn">{label}</span>;
  }
  if (ACTIVE_STATES.has(lower)) {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-500 border border-amber-500/25 whitespace-nowrap">
        <span className="w-1.5 h-1.5 rounded-full bg-amber-500" aria-hidden />
        {label}
      </span>
    );
  }
  return <span className="s-pill">{label}</span>;
}

function Row({ d, zones, floors, quick, open, onToggle, onSave }: { d: AdminDevice; zones: AdminZone[]; floors: AdminFloor[]; quick: ReturnType<typeof useQuickSetting>; open: boolean; onToggle: () => void; onSave: (body: Record<string, unknown>) => void }) {
  const { t } = useTranslation('settings-casa');
  const [name, setName] = useState(d.name);
  const [zone, setZone] = useState(d.zone ?? '');
  const [kind, setKind] = useState<string>(d.kind ?? '');
  useEffect(() => { setName(d.name); setZone(d.zone ?? ''); setKind(d.kind ?? ''); }, [d.name, d.zone, d.kind]);
  // Zones grouped by floor (the Home Assistant ones, in their order).
  const groups = [...floors.map((f) => ({ id: f.id, name: f.name })), { id: '', name: t('floorNone') }]
    .map((f) => ({ ...f, zones: zones.filter((z) => !z.mergedInto && (f.id ? z.floor === f.id : !floors.some((x) => x.id === z.floor))) }))
    .filter((g) => g.zones.length);
  const adding = d.found && !d.visible;
  return (
    <div className={`item rounded-2xl ${d.visible || !d.found ? '' : 'opacity-70'}`}>
      <button type="button" aria-expanded={open} onClick={onToggle} className="w-full flex items-center gap-3 px-3 py-2 text-left rounded-2xl hover:bg-surface-2">
        <span aria-hidden className="ms s-ico shrink-0">{d.kind ? KIND_ICON[d.kind] : 'help'}</span>
        <span className="min-w-0 flex-1">
          <b className="c-name block truncate">{d.name}</b>
          <span className="c-sub font-mono !text-[11.5px] truncate block">{d.id}</span>
        </span>
        {d.isNew && <span className="s-pill">{t('row.new')}</span>}
        {!d.found && <span className="s-pill s-pill-warn">{t('row.notFound')}</span>}
        {d.found && <DeviceStatePill state={d.state} />}
        {d.found && !d.visible && <span className="s-pill">{t('row.hidden')}</span>}
        {d.kind && <span className="c-sub hidden md:inline">{t(`kinds.${d.kind}`)}</span>}
        <span aria-hidden className="ms text-[19px] text-muted">{open ? 'expand_less' : 'expand_more'}</span>
      </button>
      {open && (
        <form className="px-3 pb-3 grid gap-2 md:grid-cols-3 items-end" onSubmit={(e) => { e.preventDefault(); onSave({ name: name.trim() || null, zone: zone || null, kind: kind || null, ...(adding ? { hidden: 0 } : {}) }); }}>
          <label className="text-sm flex flex-col gap-1"><span className="text-muted">{t('row.name')}</span><input className={inp} value={name} onChange={(e) => setName(e.target.value)} aria-label={t('row.nameAria', { id: d.id })} /></label>
          <label className="text-sm flex flex-col gap-1"><span className="text-muted">{t('row.zone')}</span>
            <select className={sel} value={zone} onChange={(e) => setZone(e.target.value)} aria-label={t('row.zoneAria', { id: d.id })}>
              <option value="">{t('row.zoneAuto')}</option>
              {groups.map((g) => (
                <optgroup key={g.id || 'none'} label={g.name}>
                  {g.zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          <label className="text-sm flex flex-col gap-1"><span className="text-muted">{t('row.type')}</span>
            <select className={sel} value={kind} onChange={(e) => setKind(e.target.value)} aria-label={t('row.typeAria', { id: d.id })}>
              <option value="">{t('row.typeAuto')}</option>
              {SETTABLE.map((k) => <option key={k} value={k}>{t(`kinds.${k}`)}</option>)}
            </select>
          </label>
          <div className="md:col-span-3 flex gap-2 flex-wrap">
            {/* Adding it requires a type and a zone (its own Home Assistant zone is valid if it has one). */}
            <Button size="sm" disabled={adding && (!kind || (!zone && !d.zoneName))}>{adding ? t('row.addToHome') : t('save')}</Button>
            {d.visible && <Button type="button" variant="ghost" size="sm" onClick={() => onSave({ hidden: 1 })}>{t('row.hide')}</Button>}
            {d.visible && d.kind && QUICKABLE.includes(d.kind) && (
              <label className="c-sub flex items-center gap-2 ml-auto">
                <input type="checkbox" checked={quick.list.includes(d.id)} disabled={!quick.list.includes(d.id) && quick.list.length >= 4} onChange={() => quick.toggle(d.id)} aria-label={t('quickHome')} />
                {t('quickHome')}
              </label>
            )}
            {d.hidden != null && <Button type="button" variant="ghost" size="sm" onClick={() => onSave({ hidden: null })}>{t('row.backToAuto')}</Button>}
          </div>
        </form>
      )}
    </div>
  );
}

function Zones() {
  const { t } = useTranslation('settings-casa');
  const q = useQuery({ queryKey: ['admin', 'casa', 'zones'], queryFn: () => api<{ floors: AdminFloor[]; zones: AdminZone[] }>('/admin/casa/zones') });
  const inval = useInvalidate();
  const qc = useQueryClient();
  const floors = q.data?.floors ?? [];
  const saveOutdoor = useMutation({
    mutationFn: (casaOutdoor: string[]) => api('/admin/settings', { method: 'PUT', json: { casaOutdoor } }),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ['admin', 'casa', 'zones'] }), qc.invalidateQueries({ queryKey: ['casa'] })]),
  });
  const outdoor = floors.filter((f) => f.outdoor).map((f) => f.id);
  const patch = useMutation({ mutationFn: (v: { id: string; body: Record<string, unknown> }) => api(`/admin/casa/zone/${encodeURIComponent(v.id)}`, { method: 'PATCH', json: v.body }), onSuccess: inval });
  const zones = q.data?.zones ?? [];
  return (
    <Card className="!p-4 flex flex-col gap-2">
      <b className="text-[15px]">{t('zones.floors.title')}</b>
      <p className="c-sub">{t('zones.floors.hint')}</p>
      <div className="flex flex-wrap gap-3 mb-2">
        {floors.map((f) => (
          <label key={f.id} className="item rounded-2xl px-3 py-2 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={f.outdoor} aria-label={t('zones.floors.outdoorAria', { name: f.name })} onChange={(e) => saveOutdoor.mutate(e.target.checked ? [...outdoor, f.id] : outdoor.filter((x) => x !== f.id))} />
            {t('zones.floors.outdoor', { name: f.name })}
          </label>
        ))}
      </div>
      <b className="text-[15px]">{t('zones.title')}</b>
      <p className="c-sub">{t('zones.hint')}</p>
      {zones.map((z) => (
        <div key={z.id} className="item rounded-2xl px-3 py-2 grid gap-2 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_auto] items-center" role="group" aria-label={t('zones.groupAria', { name: z.haName })}>
          <input className={inp} defaultValue={z.name} aria-label={t('zones.nameAria', { name: z.haName })} onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== z.name && patch.mutate({ id: z.id, body: { name: e.target.value.trim() } })} />
          <select className={sel} value={z.floor} aria-label={t('zones.floorAria', { name: z.haName })} onChange={(e) => patch.mutate({ id: z.id, body: { floor: e.target.value } })}>
            {floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            {!floors.some((f) => f.id === z.floor) && <option value={z.floor}>{t('floorNone')}</option>}
          </select>
          <select className={sel} value={z.mergedInto ?? ''} aria-label={t('zones.mergeAria', { name: z.haName })} onChange={(e) => patch.mutate({ id: z.id, body: { zoneId: e.target.value || null } })}>
            <option value="">{t('zones.noMerge')}</option>
            {zones.filter((o) => o.id !== z.id && !o.mergedInto).map((o) => <option key={o.id} value={o.id}>{t('zones.inside', { name: o.name })}</option>)}
          </select>
          <label className="c-sub flex items-center gap-2"><input type="checkbox" checked={z.hidden} onChange={(e) => patch.mutate({ id: z.id, body: { hidden: e.target.checked ? 1 : 0 } })} />{t('row.hide')}</label>
        </div>
      ))}
    </Card>
  );
}

/** Types that can be quick access (as on the server): slide, trigger or turn on/off. */
const QUICKABLE: Kind[] = ['garage', 'scene', 'light', 'appliance', 'media', 'blind'];

/** Quick access saved in Settings: "lights-off" and the ids of the selected devices (up to 4). */
function useQuickSetting() {
  const settings = useQuery({ queryKey: ['admin', 'settings'], queryFn: () => api<SettingsRes>('/admin/settings') });
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (casaQuick: string[]) => api('/admin/settings', { method: 'PUT', json: { casaQuick } }),
    // Instantly on screen; if saving fails, it reverts to what was there.
    onMutate: (casaQuick: string[]) => {
      const prev = qc.getQueryData<SettingsRes>(['admin', 'settings']);
      qc.setQueryData<SettingsRes>(['admin', 'settings'], { ...(prev ?? {}), casaQuick });
      return { prev };
    },
    onError: (_e, _v, ctx) => ctx && qc.setQueryData(['admin', 'settings'], ctx.prev),
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: ['admin', 'settings'] }), qc.invalidateQueries({ queryKey: ['casa'] })]),
  });
  // Nothing chosen: only "Turn off lights" (same as the server). Old "garage"/"scene:…" settings are ignored.
  const list = (settings.data?.casaQuick ?? ['lights-off']).filter((q) => q !== 'garage').map((q) => (q.startsWith('scene:') ? q.slice(6) : q));
  const toggle = (id: string) => {
    const next = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
    if (next.length <= 4) save.mutate(next);
  };
  return { list, toggle };
}

function Quick() {
  const { t } = useTranslation('settings-casa');
  const quick = useQuickSetting();
  const casa = useQuery({ queryKey: ['casa'], queryFn: () => api<{ devices: Record<string, { id: string; name: string; kind: Kind }> }>('/casa') });
  const marked = quick.list.filter((q) => q !== 'lights-off');
  return (
    <Card className="!p-4 flex flex-col gap-2">
      <b className="text-[15px]">{t('quick.title')}</b>
      <p className="c-sub">{t('quick.hint')}</p>
      <label className="item rounded-2xl px-3 py-2 flex items-center gap-3 text-sm">
        <input type="checkbox" checked={quick.list.includes('lights-off')} disabled={!quick.list.includes('lights-off') && quick.list.length >= 4} onChange={() => quick.toggle('lights-off')} aria-label={t('quick.lightsOff')} />
        {t('quick.lightsOff')} <span className="c-sub">{t('quick.lightsOffNote')}</span>
      </label>
      {marked.map((id) => (
        <div key={id} className="item rounded-2xl px-3 py-2 flex items-center gap-3 text-sm">
          <span aria-hidden className="ms text-[18px] text-muted">{KIND_ICON[casa.data?.devices[id]?.kind ?? 'scene'] ?? 'bolt'}</span>
          <span className="flex-1">{casa.data?.devices[id]?.name ?? id}</span>
          <Button type="button" variant="ghost" size="sm" onClick={() => quick.toggle(id)}>{t('quick.remove')}</Button>
        </div>
      ))}
    </Card>
  );
}

const ENERGY_GROUPS: ReadonlyArray<{ key: string; icon: string; fields: readonly string[] }> = [
  { key: 'solar', icon: 'solar_power', fields: ['pv1W', 'pv2W', 'pv1Day', 'pv2Day', 'prodDay'] },
  { key: 'battery', icon: 'battery_charging_full', fields: ['batSoc', 'batW', 'batTemp', 'batInDay', 'batOutDay'] },
  { key: 'grid', icon: 'bolt', fields: ['gridW', 'boughtDay', 'soldDay'] },
  { key: 'home', icon: 'home', fields: ['loadW', 'loadDay', 'invTempAc', 'invTempDc'] },
  { key: 'ev', icon: 'ev_station', fields: ['evW', 'evDay', 'evConnected'] },
];

function EnergyMap() {
  const { t } = useTranslation('settings-casa');
  const f0 = useFormat();
  const sensors = useQuery({ queryKey: ['admin', 'casa', 'sensors'], queryFn: () => api<SensorsRes>('/admin/casa/sensors') });
  const settings = useQuery({ queryKey: ['admin', 'settings'], queryFn: () => api<SettingsRes>('/admin/settings') });
  const qc = useQueryClient();
  const [map, setMap] = useState<Record<string, string>>({});
  const [price, setPrice] = useState('');
  const [sellPrice, setSellPrice] = useState('');
  const [priceBuyEntity, setPriceBuyEntity] = useState('');
  const [priceSellEntity, setPriceSellEntity] = useState('');
  useEffect(() => {
    if (settings.data) {
      setMap(settings.data.casaEnergy ?? {});
      setPrice(settings.data.kwhPrice != null ? f0.number(settings.data.kwhPrice, { maximumFractionDigits: 6, useGrouping: false }) : '');
      setSellPrice(settings.data.kwhSellPrice != null ? f0.number(settings.data.kwhSellPrice, { maximumFractionDigits: 6, useGrouping: false }) : '');
      setPriceBuyEntity(settings.data.priceBuyEntity ?? '');
      setPriceSellEntity(settings.data.priceSellEntity ?? '');
    }
  }, [settings.data, f0]);
  const save = useMutation({
    mutationFn: () => {
      const n = Number(price.replace(',', '.'));
      const ns = Number(sellPrice.replace(',', '.'));
      const clean = Object.fromEntries(Object.entries(map).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()]));
      return api('/admin/settings', {
        method: 'PUT',
        json: {
          casaEnergy: clean,
          ...(price.trim() && Number.isFinite(n) && n > 0 ? { kwhPrice: n } : {}),
          ...(sellPrice.trim() && Number.isFinite(ns) && ns >= 0 ? { kwhSellPrice: ns } : {}),
          ...(priceBuyEntity.trim() || settings.data?.priceBuyEntity ? { priceBuyEntity: priceBuyEntity.trim() } : {}),
          ...(priceSellEntity.trim() || settings.data?.priceSellEntity ? { priceSellEntity: priceSellEntity.trim() } : {}),
        },
      });
    },
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ['admin', 'settings'] }), qc.invalidateQueries({ queryKey: ['casa'] })]),
  });
  const fields = sensors.data?.fields ?? [];
  const fieldSet = new Set(fields);
  const grouped = ENERGY_GROUPS
    .map((g) => ({ ...g, fields: g.fields.filter((f) => fieldSet.has(f)) }))
    .filter((g) => g.fields.length > 0);
  const known = new Set(ENERGY_GROUPS.flatMap((g) => g.fields));
  const extra = fields.filter((f) => !known.has(f));
  if (extra.length > 0) grouped.push({ key: 'other', icon: 'sensors', fields: extra });

  return (
    <Card className="!p-4 flex flex-col gap-4">
      <div>
        <b className="text-[15px]">{t('energy.title')}</b>
        <p className="c-sub mt-0.5">{t('energy.hint')}</p>
      </div>
      <datalist id="casa-sensors">{(sensors.data?.sensors ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}{s.unit ? ` (${s.unit})` : ''}</option>)}</datalist>
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <div className="grid gap-4 lg:grid-cols-2 items-start">
          {grouped.map((g) => (
            <section key={g.key} className="rounded-2xl border border-border bg-surface-2 p-3.5 flex flex-col gap-2.5">
              <div className="flex items-center gap-2">
                <span aria-hidden className="ms text-[19px] text-[var(--accent)]">{g.icon}</span>
                <b className="text-[13.5px]">{t(`energy.groups.${g.key}`)}</b>
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2">
                {g.fields.map((f) => (
                  <label key={f} className="text-sm flex flex-col gap-1">
                    <span className="text-muted text-xs">{t(`fields.${f}`, { defaultValue: f })}</span>
                    <input list="casa-sensors" className={`${inp} font-mono`} placeholder={sensors.data?.defaults[f] ?? t('energy.noSensor')} value={map[f] ?? ''} onChange={(e) => setMap({ ...map, [f]: e.target.value })} aria-label={t(`fields.${f}`, { defaultValue: f })} />
                  </label>
                ))}
              </div>
            </section>
          ))}
          <section className="rounded-2xl border border-border bg-surface-2 p-3.5 flex flex-col gap-2.5">
            <div className="flex items-center gap-2">
              <span aria-hidden className="ms text-[19px] text-[var(--accent)]">euro</span>
              <b className="text-[13.5px]">{t('energy.groups.tariff')}</b>
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <label className="text-sm flex flex-col gap-1">
                <span className="text-muted text-xs">{t('energy.price')}</span>
                <input className={inp} inputMode="decimal" placeholder={f0.number(sensors.data?.defaultPrice ?? 0.4, { maximumFractionDigits: 6, useGrouping: false })} value={price} onChange={(e) => setPrice(e.target.value)} aria-label={t('energy.priceAria')} />
              </label>
              <label className="text-sm flex flex-col gap-1">
                <span className="text-muted text-xs">{t('energy.priceBuyEntity')}</span>
                <input list="casa-sensors" className={`${inp} font-mono`} placeholder={t('energy.priceBuyEntityPlaceholder')} value={priceBuyEntity} onChange={(e) => setPriceBuyEntity(e.target.value)} aria-label={t('energy.priceBuyEntity')} />
              </label>
              <label className="text-sm flex flex-col gap-1">
                <span className="text-muted text-xs">{t('energy.sellPrice')}</span>
                <input className={inp} inputMode="decimal" placeholder="0.08" value={sellPrice} onChange={(e) => setSellPrice(e.target.value)} aria-label={t('energy.sellPriceAria')} />
              </label>
              <label className="text-sm flex flex-col gap-1">
                <span className="text-muted text-xs">{t('energy.priceSellEntity')}</span>
                <input list="casa-sensors" className={`${inp} font-mono`} placeholder={t('energy.priceSellEntityPlaceholder')} value={priceSellEntity} onChange={(e) => setPriceSellEntity(e.target.value)} aria-label={t('energy.priceSellEntity')} />
              </label>
            </div>
          </section>
        </div>
        <div><Button size="sm" disabled={save.isPending}>{t('save')}</Button></div>
      </form>
    </Card>
  );
}

function RoomCardPreview({ view }: { view: 'baldosas' | 'baldosas-v3' | 'tarjetas' | 'tarjetas-2' }) {
  const { t } = useTranslation('settings-casa');
  const f = useFormat();
  const temp = `${f.number(21.5, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}°`;
  if (view === 'tarjetas') {
    return (
      <div className="w-full h-[104px] flex items-center justify-center p-1 select-none pointer-events-none">
        <div className="w-full rounded-[12px] bg-surface border border-border px-3 py-2.5 flex items-center justify-between gap-2 shadow-xs">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="ms text-[20px] text-amber-500 leading-none" aria-hidden="true">weekend</span>
            <span className="text-[13px] font-bold text-ink truncate leading-none">{t('options.rooms.previewRoom')}</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10.5px] font-semibold bg-amber-500/15 text-amber-500">
              <span className="ms text-[12px]" style={{ fontVariationSettings: "'FILL' 1" }}>lightbulb</span>
              <span>2</span>
            </span>
            <span className="text-[11px] font-semibold text-muted tabular-nums">{temp}</span>
            <span className="ms text-[18px] text-muted leading-none" aria-hidden="true">chevron_right</span>
          </div>
        </div>
      </div>
    );
  }
  if (view === 'tarjetas-2') {
    return (
      <div className="w-full h-[104px] flex items-center justify-center p-1 select-none pointer-events-none">
        <div className="w-full rounded-[12px] bg-surface border border-border px-3 py-2 flex flex-col gap-1.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="ms text-[18px] text-amber-500 leading-none" aria-hidden="true">weekend</span>
              <span className="text-[13px] font-bold text-ink truncate leading-none">{t('options.rooms.previewRoom')}</span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <span className="text-[11.5px] font-bold text-ink tabular-nums">{temp}</span>
              <span className="ms text-[16px] text-muted leading-none" aria-hidden="true">chevron_right</span>
            </div>
          </div>
          <div className="flex items-center gap-1 overflow-hidden">
            <span className="inline-flex items-center gap-0.5 h-[18px] px-1.5 rounded text-[10.5px] font-semibold bg-amber-500/15 text-amber-500">
              <span className="ms text-[12px]" style={{ fontVariationSettings: "'FILL' 1" }}>lightbulb</span>
              <span>2</span>
            </span>
            <span className="inline-flex items-center gap-0.5 h-[18px] px-1.5 rounded text-[10.5px] font-semibold bg-surface-3 text-ink">
              <span className="ms text-[12px]">blinds</span>
            </span>
          </div>
        </div>
      </div>
    );
  }

  const isV3 = view === 'baldosas-v3';

  return (
    <div className="w-full h-[104px] rounded-[14px] bg-surface border border-border p-[10px_11px] flex flex-col justify-between shadow-xs select-none pointer-events-none">
      <div className="flex items-center justify-between w-full h-[22px]">
        <span className="ms text-[20px] text-amber-500 leading-none" aria-hidden="true">weekend</span>
        <span className="text-[12.5px] font-bold text-ink tabular-nums leading-none">{temp}</span>
      </div>

      {isV3 ? (
        <>
          <div className="w-full h-[20px] my-[2px] flex items-center">
            <div className="flex items-center gap-1 overflow-hidden w-full">
              <span className="inline-flex items-center gap-1 h-[18px] px-1.5 rounded-md text-[10.5px] font-semibold bg-amber-500/15 text-amber-500">
                <span className="ms text-[12px]" style={{ fontVariationSettings: "'FILL' 1" }}>lightbulb</span>
                <span>2</span>
              </span>
              <span className="inline-flex items-center gap-1 h-[18px] px-1.5 rounded-md text-[10.5px] font-semibold bg-surface-3 text-ink">
                <span className="ms text-[12px]">blinds</span>
              </span>
            </div>
          </div>
          <div className="w-full h-[20px] leading-[20px]">
            <span className="text-[13px] font-semibold text-ink truncate block">{t('options.rooms.previewRoom')}</span>
          </div>
        </>
      ) : (
        <>
          <div className="w-full my-[2px]">
            <span className="text-[13px] font-semibold text-ink truncate block">{t('options.rooms.previewRoom')}</span>
          </div>
          <div className="w-full h-[20px] flex items-center">
            <div className="flex items-center gap-1 overflow-hidden w-full">
              <span className="inline-flex items-center gap-1 h-[18px] px-1.5 rounded-md text-[10.5px] font-semibold bg-amber-500/15 text-amber-500">
                <span className="ms text-[12px]" style={{ fontVariationSettings: "'FILL' 1" }}>lightbulb</span>
                <span>2</span>
              </span>
              <span className="inline-flex items-center gap-1 h-[18px] px-1.5 rounded-md text-[10.5px] font-semibold bg-surface-3 text-ink">
                <span className="ms text-[12px]">blinds</span>
              </span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** Miniature wireframe preview of the Home header & pills layout. */
function HeaderLayoutPreview({ layout }: { layout: 'actual' | 'estado' | 'sistema-arriba' }) {
  const pill = (cls: string, icon: string, label?: string) => (
    <span className={`inline-flex items-center gap-0.5 h-[18px] px-1.5 rounded-md text-[9.5px] font-semibold leading-none whitespace-nowrap ${cls}`}>
      <span className="ms text-[11px]" aria-hidden="true">{icon}</span>
      {label && <span>{label}</span>}
    </span>
  );
  const wx = pill('bg-amber-500/15 text-amber-500', 'wb_sunny', '21°');
  const solar = pill('bg-emerald-500/15 text-emerald-500', 'solar_power', '2.4kW');
  const quick = pill('bg-surface-3 text-muted', 'bolt');
  const sys = pill('bg-sky-500/15 text-sky-500', 'dns', '🐳');
  const people = (
    <span className="inline-flex items-center gap-0.5 shrink-0">
      <span className="w-3.5 h-3.5 rounded-full bg-surface-3 border border-border inline-block" />
      <span className="w-3.5 h-3.5 rounded-full bg-surface-3 border border-border inline-block" />
    </span>
  );
  const greet = <span className="h-2.5 w-10 rounded-full bg-surface-3 inline-block shrink-0" />;

  return (
    <div aria-hidden="true" className="w-full rounded-xl bg-surface border border-border p-2.5 flex flex-col gap-1.5 select-none">
      {layout === 'actual' && (
        <>
          <div className="flex items-center justify-between gap-1">
            {greet}
            {solar}
            {people}
          </div>
          <div className="flex items-center justify-between gap-1 pt-1 border-t border-border/60">
            <span className="flex items-center gap-1">{wx}{quick}</span>
            {sys}
          </div>
        </>
      )}
      {layout === 'estado' && (
        <>
          <div className="flex items-center justify-between gap-1">
            <span className="flex items-center gap-1">{greet}{wx}</span>
            {solar}
            {people}
          </div>
          <div className="flex items-center justify-between gap-1 pt-1 border-t border-border/60">
            {quick}
            {sys}
          </div>
        </>
      )}
      {layout === 'sistema-arriba' && (
        <>
          <div className="flex items-center justify-between gap-1">
            {greet}
            <span className="flex items-center gap-1">{sys}{people}</span>
          </div>
          <div className="flex items-center justify-between gap-1 pt-1 border-t border-border/60">
            {wx}
            {solar}
            {quick}
          </div>
        </>
      )}
    </div>
  );
}

/** Miniature wireframe preview of the Server & Containers summary placement on Home. */
function ServerSummaryPreview({ view }: { view: 'horizontal' | 'lateral' | 'oculto' }) {
  return (
    <div aria-hidden="true" className="w-full rounded-xl bg-surface border border-border p-2.5 flex flex-col gap-1.5 select-none">
      {view === 'horizontal' && (
        <div className="flex items-center justify-end gap-1 pb-1 border-b border-border/60">
          <span className="inline-flex items-center gap-0.5 h-[16px] px-1.5 rounded-md bg-sky-500/15 text-sky-500 text-[9px] font-semibold">
            <span className="ms text-[10px]">dns</span>18%
          </span>
          <span className="inline-flex items-center gap-0.5 h-[16px] px-1.5 rounded-md bg-sky-500/15 text-sky-500 text-[9px] font-semibold">
            <span className="ms text-[10px]">deployed_code</span>12
          </span>
          <span className="inline-flex items-center gap-0.5 h-[16px] px-1.5 rounded-md bg-violet-500/15 text-violet-500 text-[9px] font-semibold">
            <span className="ms text-[10px]">download</span>
          </span>
        </div>
      )}
      <div className={`grid gap-1.5 ${view === 'lateral' ? 'grid-cols-[1fr_0.9fr_0.75fr]' : 'grid-cols-[1fr_0.9fr]'}`}>
        <div className="grid grid-cols-2 gap-1">
          <div className="h-5 rounded bg-surface-2 border border-border" />
          <div className="h-5 rounded bg-surface-2 border border-border" />
          <div className="h-5 rounded bg-surface-2 border border-border" />
          <div className="h-5 rounded bg-surface-2 border border-border" />
        </div>
        <div className="grid grid-cols-2 gap-1">
          <div className="h-5 rounded bg-surface-2 border border-border" />
          <div className="h-5 rounded bg-surface-2 border border-border" />
          <div className="h-5 rounded bg-surface-2 border border-border" />
          <div className="h-5 rounded bg-surface-2 border border-border" />
        </div>
        {view === 'lateral' && (
          <div className="rounded bg-sky-500/15 border border-sky-500/30 p-1 flex flex-col justify-between">
            <div className="flex items-center justify-center gap-1">
              <span className="w-3.5 h-3.5 rounded-full border-2 border-sky-500 inline-block" />
              <span className="w-3.5 h-3.5 rounded-full border-2 border-violet-500 inline-block" />
            </div>
            <div className="flex flex-col gap-0.5">
              <span className="h-1.5 rounded-full bg-sky-500/40 block" />
              <span className="h-1.5 rounded-full bg-sky-500/30 block w-3/4" />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** Miniature wireframe preview of Recently Added Media placement on Home. */
function MediaViewPreview({ view }: { view: 'debajo-camaras' | 'horizontal' | 'vertical' | 'oculto' }) {
  const poster = <span className="h-4 rounded-[3px] bg-violet-500/35 border border-violet-500/40 block" />;
  return (
    <div aria-hidden="true" className="w-full rounded-xl bg-surface border border-border p-2.5 flex flex-col gap-1.5 select-none">
      <div className={`grid gap-1.5 ${view === 'vertical' ? 'grid-cols-[1fr_0.85fr_0.75fr]' : 'grid-cols-[1fr_0.95fr]'}`}>
        <div className="grid grid-cols-2 gap-1 content-start">
          <div className="h-4 rounded bg-surface-2 border border-border" />
          <div className="h-4 rounded bg-surface-2 border border-border" />
          <div className="h-4 rounded bg-surface-2 border border-border" />
          <div className="h-4 rounded bg-surface-2 border border-border" />
        </div>
        <div className="flex flex-col gap-1">
          <div className="grid grid-cols-2 gap-1">
            <div className="h-4 rounded bg-surface-2 border border-border" />
            <div className="h-4 rounded bg-surface-2 border border-border" />
          </div>
          {view === 'debajo-camaras' ? (
            <div className="rounded bg-violet-500/15 border border-violet-500/30 p-1 grid grid-cols-3 gap-1">
              {poster}{poster}{poster}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-1">
              <div className="h-4 rounded bg-surface-2 border border-border" />
              <div className="h-4 rounded bg-surface-2 border border-border" />
            </div>
          )}
        </div>
        {view === 'vertical' && (
          <div className="rounded bg-violet-500/15 border border-violet-500/30 p-1 flex flex-col gap-1">
            <span className="h-2 rounded-sm bg-violet-500/40 block" />
            <span className="h-2 rounded-sm bg-violet-500/35 block" />
            <span className="h-2 rounded-sm bg-violet-500/30 block" />
          </div>
        )}
      </div>
      {view === 'horizontal' && (
        <div className="rounded bg-violet-500/15 border border-violet-500/30 p-1 grid grid-cols-5 gap-1">
          {poster}{poster}{poster}{poster}{poster}
        </div>
      )}
    </div>
  );
}

function CasaHomeLayout() {
  const { t } = useTranslation('settings-casa');
  const settings = useQuery({ queryKey: ['admin', 'settings'], queryFn: () => api<SettingsRes>('/admin/settings') });
  const devicesQ = useQuery({ queryKey: ['admin', 'casa', 'devices'], queryFn: () => api<DevicesRes>('/admin/casa/devices') });
  const qc = useQueryClient();
  const [roomsView, setRoomsView] = useState<'tarjetas' | 'tarjetas-2' | 'baldosas' | 'baldosas-v3'>('baldosas');
  const [roomsCols, setRoomsCols] = useState<number>(3);
  const [roomsUniformSize, setRoomsUniformSize] = useState<boolean>(false);
  const [headerLayout, setHeaderLayout] = useState<'actual' | 'estado' | 'sistema-arriba'>('actual');
  const [serverView, setServerView] = useState<'lateral' | 'horizontal' | 'oculto'>('lateral');
  const [mediaView, setMediaView] = useState<'horizontal' | 'vertical' | 'debajo-camaras' | 'oculto'>('debajo-camaras');
  const [mediaLimit, setMediaLimit] = useState<number>(4);
  const [camerasLimit, setCamerasLimit] = useState<number>(4);
  const [cameraOrder, setCameraOrder] = useState<string[]>([]);
  const [cameraLiveHome, setCameraLiveHome] = useState<boolean>(false);
  const [cameraMobileLayout, setCameraMobileLayout] = useState<'grid' | 'row'>('grid');
  const [retentionDays, setRetentionDays] = useState<number>(7);
  const [maxEvents, setMaxEvents] = useState<number>(200);
  const [recordClip, setRecordClip] = useState<boolean>(true);
  const [homeTitle, setHomeTitle] = useState<string>('');
  const [titleSaved, setTitleSaved] = useState<boolean>(false);

  useEffect(() => {
    if (settings.data) {
      if (settings.data.casaRoomsView) setRoomsView(settings.data.casaRoomsView);
      if (settings.data.casaRoomsCols != null) setRoomsCols(settings.data.casaRoomsCols);
      if (settings.data.casaRoomsUniformSize != null) setRoomsUniformSize(settings.data.casaRoomsUniformSize);
      if (settings.data.casaHomeTitle !== undefined) setHomeTitle(settings.data.casaHomeTitle);
      if (settings.data.casaHeaderLayout) setHeaderLayout(settings.data.casaHeaderLayout);
      if (settings.data.casaServerSummaryView) setServerView(settings.data.casaServerSummaryView);
      else if (settings.data.casaShowServerSummary !== undefined) setServerView(settings.data.casaShowServerSummary ? 'lateral' : 'oculto');
      if (settings.data.casaMediaView) setMediaView(settings.data.casaMediaView);
      if (settings.data.casaMediaLimit != null) setMediaLimit(Math.min(10, Math.max(1, settings.data.casaMediaLimit)));
      if (settings.data.casaCamerasLimit != null) setCamerasLimit(settings.data.casaCamerasLimit);
      if (settings.data.casaCameraOrder) setCameraOrder(settings.data.casaCameraOrder);
      if (settings.data.casaCameraLiveHome != null) setCameraLiveHome(settings.data.casaCameraLiveHome);
      if (settings.data.casaCameraMobileLayout) setCameraMobileLayout(settings.data.casaCameraMobileLayout);
      if (settings.data.onvifEventsRetentionDays != null) setRetentionDays(settings.data.onvifEventsRetentionDays);
      if (settings.data.onvifEventsMaxCount != null) setMaxEvents(settings.data.onvifEventsMaxCount);
      if (settings.data.onvifEventsRecordClip != null) setRecordClip(settings.data.onvifEventsRecordClip);
    }
  }, [settings.data]);

  const orderedCameras = useMemo(() => {
    const cams = (devicesQ.data?.devices ?? []).filter((d) => d.kind === 'camera' && d.found && d.visible);
    if (!cameraOrder.length) return cams;
    const idx = new Map(cameraOrder.map((id, i) => [id, i]));
    return [...cams].sort((a, b) => {
      const ia = idx.has(a.id) ? idx.get(a.id)! : Number.MAX_SAFE_INTEGER;
      const ib = idx.has(b.id) ? idx.get(b.id)! : Number.MAX_SAFE_INTEGER;
      return ia - ib;
    });
  }, [devicesQ.data?.devices, cameraOrder]);

  const save = useMutation({
    mutationFn: (patch: Partial<SettingsRes>) => api('/admin/settings', { method: 'PUT', json: patch }),
    onSuccess: () => Promise.all([
      qc.invalidateQueries({ queryKey: ['admin', 'settings'] }),
      qc.invalidateQueries({ queryKey: ['ui-defaults'] }),
    ]),
  });

  const moveCamera = (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= orderedCameras.length) return;
    const ids = orderedCameras.map((c) => c.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(nextIdx, 0, moved);
    setCameraOrder(ids);
    save.mutate({ casaCameraOrder: ids });
  };

  const pickServerView = (v: 'lateral' | 'horizontal' | 'oculto') => {
    setServerView(v);
    save.mutate({ casaServerSummaryView: v, casaShowServerSummary: v !== 'oculto' });
  };

  return (
    <div className="flex flex-col gap-5">
      {/* 0a. Custom Home greeting/title */}
      <Card className="!p-4 flex flex-col gap-3">
        <div>
          <b className="text-[15px]">{t('options.homeTitle.title')}</b>
          <p className="c-sub mt-0.5">{t('options.homeTitle.hint')}</p>
        </div>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(
              { casaHomeTitle: homeTitle.trim() },
              {
                onSuccess: () => {
                  setTitleSaved(true);
                  setTimeout(() => setTitleSaved(false), 2000);
                },
              },
            );
          }}
        >
          <input
            type="text"
            maxLength={80}
            value={homeTitle}
            onChange={(e) => setHomeTitle(e.target.value)}
            placeholder={t('options.homeTitle.placeholder')}
            aria-label={t('options.homeTitle.title')}
            className="h-9 flex-1 min-w-[200px] max-w-sm rounded-xl bg-surface-2 border border-border px-3 text-sm text-ink placeholder:text-muted focus:outline-none focus:border-[var(--selected-bg)]"
          />
          <Button type="submit" disabled={save.isPending}>
            {titleSaved ? t('options.homeTitle.saved') : t('options.homeTitle.save')}
          </Button>
        </form>
      </Card>

      {/* 0. Quick access buttons on Home */}
      <Quick />

      {/* 0b. Home header & pills layout */}
      <Card className="!p-4 flex flex-col gap-4">
        <div>
          <b className="text-[15px]">{t('options.header.title')}</b>
          <p className="c-sub mt-0.5">{t('options.header.hint')}</p>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          {([
            { id: 'actual', icon: 'web_asset', key: 'actual' },
            { id: 'estado', icon: 'view_agenda', key: 'estado' },
            { id: 'sistema-arriba', icon: 'dock_to_bottom', key: 'sistemaArriba' },
          ] as const).map((opt) => (
            <label
              key={opt.id}
              className={`flex flex-col gap-2 p-3.5 rounded-xl border cursor-pointer transition-all ${
                headerLayout === opt.id ? 'border-[var(--selected-bg)] bg-[color-mix(in_srgb,var(--selected-bg)_8%,transparent)]' : 'border-border bg-surface-2'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2 font-semibold text-sm">
                  <span className="ms text-[20px] text-[var(--accent)]" aria-hidden="true">{opt.icon}</span>
                  {t(`options.header.${opt.key}.label`)}
                </span>
                <input
                  type="radio"
                  name="casaHeaderLayout"
                  value={opt.id}
                  checked={headerLayout === opt.id}
                  onChange={() => {
                    setHeaderLayout(opt.id);
                    save.mutate({ casaHeaderLayout: opt.id });
                  }}
                  className="accent-[var(--selected-bg)]"
                />
              </div>
              <HeaderLayoutPreview layout={opt.id} />
              <span className="text-xs text-muted leading-relaxed">
                {t(`options.header.${opt.key}.note`)}
              </span>
            </label>
          ))}
        </div>
      </Card>

      {/* 1. Rooms view */}
      <Card className="!p-4 flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <b className="text-[15px]">{t('options.rooms.title')}</b>
            <p className="c-sub mt-0.5">{t('options.rooms.hint')}</p>
          </div>
          {(roomsView === 'baldosas' || roomsView === 'baldosas-v3') && (
            <div className="flex items-center gap-4 flex-wrap shrink-0">
              <label className="text-sm flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={roomsUniformSize}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setRoomsUniformSize(checked);
                    save.mutate({ casaRoomsUniformSize: checked });
                  }}
                  className="accent-[var(--selected-bg)]"
                />
                <span className="text-muted">{t('options.rooms.uniformSize')}</span>
              </label>
              <label className="text-sm flex items-center gap-2 shrink-0">
                <span className="text-muted">{t('options.rooms.colsLabel')}</span>
                <select
                  className={sel}
                  aria-label={t('options.rooms.colsLabel')}
                  value={roomsCols}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    setRoomsCols(n);
                    save.mutate({ casaRoomsCols: n });
                  }}
                >
                  {[2, 3, 4].map((n) => (
                    <option key={n} value={n}>{n}</option>
                  ))}
                </select>
              </label>
            </div>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label
            className={`flex flex-col gap-3 p-3.5 rounded-xl border cursor-pointer transition-all ${
              roomsView === 'baldosas' ? 'border-[var(--selected-bg)] bg-[color-mix(in_srgb,var(--selected-bg)_8%,transparent)]' : 'border-border bg-surface-2'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 font-semibold text-sm">
                <span className="ms text-[20px] text-[var(--accent)]" aria-hidden="true">grid_view</span>
                {t('options.rooms.v1.label')}
              </span>
              <input
                type="radio"
                name="roomsView"
                value="baldosas"
                checked={roomsView === 'baldosas'}
                onChange={() => {
                  setRoomsView('baldosas');
                  save.mutate({ casaRoomsView: 'baldosas' });
                }}
                className="accent-[var(--selected-bg)]"
              />
            </div>

            <RoomCardPreview view="baldosas" />

            <span className="text-xs text-muted leading-relaxed">
              {t('options.rooms.v1.note')}
            </span>
          </label>

          <label
            className={`flex flex-col gap-3 p-3.5 rounded-xl border cursor-pointer transition-all ${
              roomsView === 'baldosas-v3' ? 'border-[var(--selected-bg)] bg-[color-mix(in_srgb,var(--selected-bg)_8%,transparent)]' : 'border-border bg-surface-2'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 font-semibold text-sm">
                <span className="ms text-[20px] text-[var(--accent)]" aria-hidden="true">dashboard_customize</span>
                {t('options.rooms.v3.label')}
              </span>
              <input
                type="radio"
                name="roomsView"
                value="baldosas-v3"
                checked={roomsView === 'baldosas-v3'}
                onChange={() => {
                  setRoomsView('baldosas-v3');
                  save.mutate({ casaRoomsView: 'baldosas-v3' });
                }}
                className="accent-[var(--selected-bg)]"
              />
            </div>

            <RoomCardPreview view="baldosas-v3" />

            <span className="text-xs text-muted leading-relaxed">
              {t('options.rooms.v3.note')}
            </span>
          </label>

          <label
            className={`flex flex-col gap-3 p-3.5 rounded-xl border cursor-pointer transition-all ${
              roomsView === 'tarjetas' ? 'border-[var(--selected-bg)] bg-[color-mix(in_srgb,var(--selected-bg)_8%,transparent)]' : 'border-border bg-surface-2'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 font-semibold text-sm">
                <span className="ms text-[20px] text-muted" aria-hidden="true">view_agenda</span>
                {t('options.rooms.cards.label')}
              </span>
              <input
                type="radio"
                name="roomsView"
                value="tarjetas"
                checked={roomsView === 'tarjetas'}
                onChange={() => {
                  setRoomsView('tarjetas');
                  save.mutate({ casaRoomsView: 'tarjetas' });
                }}
                className="accent-[var(--selected-bg)]"
              />
            </div>

            <RoomCardPreview view="tarjetas" />

            <span className="text-xs text-muted leading-relaxed">
              {t('options.rooms.cards.note')}
            </span>
          </label>

          <label
            className={`flex flex-col gap-3 p-3.5 rounded-xl border cursor-pointer transition-all ${
              roomsView === 'tarjetas-2' ? 'border-[var(--selected-bg)] bg-[color-mix(in_srgb,var(--selected-bg)_8%,transparent)]' : 'border-border bg-surface-2'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 font-semibold text-sm">
                <span className="ms text-[20px] text-[var(--accent)]" aria-hidden="true">view_day</span>
                {t('options.rooms.cards2.label')}
              </span>
              <input
                type="radio"
                name="roomsView"
                value="tarjetas-2"
                checked={roomsView === 'tarjetas-2'}
                onChange={() => {
                  setRoomsView('tarjetas-2');
                  save.mutate({ casaRoomsView: 'tarjetas-2' });
                }}
                className="accent-[var(--selected-bg)]"
              />
            </div>

            <RoomCardPreview view="tarjetas-2" />

            <span className="text-xs text-muted leading-relaxed">
              {t('options.rooms.cards2.note')}
            </span>
          </label>
        </div>
      </Card>

      {/* 1b. Cameras on Home & Security */}
      <Card className="!p-4 flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <b className="text-[15px]">{t('options.cameras.title')}</b>
            <p className="c-sub mt-0.5">{t('options.cameras.hint')}</p>
          </div>
          <label className="text-sm flex items-center gap-2 shrink-0">
            <span className="text-muted">{t('options.cameras.limit')}</span>
            <select
              className={sel}
              aria-label={t('options.cameras.limit')}
              value={camerasLimit}
              onChange={(e) => {
                const n = Number(e.target.value);
                setCamerasLimit(n);
                save.mutate({ casaCamerasLimit: n });
              }}
            >
              {[2, 4, 6, 8, 12].map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </label>
        </div>

        <label className="c-tog-row flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5 bg-surface-2 border border-border cursor-pointer">
          <div className="min-w-0">
            <div className="text-sm font-medium">{t('options.cameras.liveHome')}</div>
            <p className="c-sub mt-0.5">{t('options.cameras.liveHomeHint')}</p>
          </div>
          <span className="c-tog shrink-0">
            <input
              type="checkbox"
              checked={cameraLiveHome}
              onChange={(e) => {
                const v = e.target.checked;
                setCameraLiveHome(v);
                save.mutate({ casaCameraLiveHome: v });
              }}
            />
            <span className="c-sw" />
          </span>
        </label>

        <div className="flex items-center justify-between gap-3 flex-wrap rounded-2xl px-3.5 py-2.5 bg-surface-2 border border-border">
          <div className="min-w-0">
            <div className="text-sm font-medium">{t('options.cameras.mobileLayout')}</div>
            <p className="c-sub mt-0.5">{t('options.cameras.mobileLayoutHint')}</p>
          </div>
          <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-surface border border-border shrink-0" role="radiogroup" aria-label={t('options.cameras.mobileLayout')}>
            {(['grid', 'row'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={cameraMobileLayout === mode}
                onClick={() => {
                  setCameraMobileLayout(mode);
                  save.mutate({ casaCameraMobileLayout: mode });
                }}
                className={`h-8 px-3 rounded-[9px] text-xs font-semibold transition-colors cursor-pointer ${
                  cameraMobileLayout === mode ? 'bg-accent text-white shadow-sm' : 'text-muted hover:text-ink'
                }`}
              >
                {t(`options.cameras.mobileLayouts.${mode}`)}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <div>
            <b className="text-[13.5px]">{t('options.cameras.orderTitle')}</b>
            <p className="c-sub mt-0.5">{t('options.cameras.orderHint')}</p>
          </div>
          {orderedCameras.length === 0 ? (
            <p className="c-sub">{t('options.cameras.empty')}</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {orderedCameras.map((cam, idx) => (
                <div key={cam.id} className="item rounded-2xl px-3 py-2 flex items-center gap-3 text-sm">
                  <span className="text-xs font-semibold text-muted tabular-nums w-5 text-center">{idx + 1}</span>
                  <span aria-hidden className="ms text-[18px] text-muted">videocam</span>
                  <span className="flex-1 min-w-0 truncate font-medium">{cam.name}</span>
                  {cam.zoneName && <span className="c-sub hidden sm:inline truncate">{cam.zoneName}</span>}
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={idx === 0}
                      aria-label={t('options.cameras.moveUp', { name: cam.name })}
                      onClick={() => moveCamera(idx, -1)}
                    >
                      <span aria-hidden className="ms text-[18px]">arrow_upward</span>
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={idx === orderedCameras.length - 1}
                      aria-label={t('options.cameras.moveDown', { name: cam.name })}
                      onClick={() => moveCamera(idx, 1)}
                    >
                      <span aria-hidden className="ms text-[18px]">arrow_downward</span>
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Card>

      {/* 2. Server and Containers block */}
      <Card className="!p-4 flex flex-col gap-4">
        <div>
          <b className="text-[15px]">{t('options.server.title')}</b>
          <p className="c-sub mt-0.5">{t('options.server.hint')}</p>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          {([
            { id: 'horizontal', icon: 'view_stream', key: 'horizontal' },
            { id: 'lateral', icon: 'view_sidebar', key: 'lateral' },
            { id: 'oculto', icon: 'visibility_off', key: 'hidden' },
          ] as const).map((opt) => (
            <label
              key={opt.id}
              className={`flex flex-col gap-2 p-3.5 rounded-xl border cursor-pointer transition-all ${
                serverView === opt.id ? 'border-[var(--selected-bg)] bg-[color-mix(in_srgb,var(--selected-bg)_8%,transparent)]' : 'border-border bg-surface-2'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2 font-semibold text-sm">
                  <span className={`ms text-[20px] ${opt.id === 'oculto' ? 'text-muted' : 'text-[var(--accent)]'}`} aria-hidden="true">{opt.icon}</span>
                  {t(`options.server.${opt.key}.label`)}
                </span>
                <input
                  type="radio"
                  name="serverSummaryView"
                  value={opt.id}
                  checked={serverView === opt.id}
                  onChange={() => pickServerView(opt.id)}
                  className="accent-[var(--selected-bg)]"
                />
              </div>
              <ServerSummaryPreview view={opt.id} />
              <span className="text-xs text-muted leading-relaxed">
                {t(`options.server.${opt.key}.note`)}
              </span>
            </label>
          ))}
        </div>
      </Card>

      {/* 3. Recently added movies and series */}
      <Card className="!p-4 flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <b className="text-[15px]">{t('options.media.title')}</b>
            <p className="c-sub mt-0.5">{t('options.media.hint')}</p>
          </div>
          {(mediaView === 'debajo-camaras' || mediaView === 'vertical') ? (
            <label className="text-sm flex items-center gap-2 shrink-0">
              <span className="text-muted">{t('options.media.limit')}</span>
              <select
                className={sel}
                aria-label={t('options.media.limit')}
                value={mediaLimit}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  setMediaLimit(n);
                  save.mutate({ casaMediaLimit: n });
                }}
              >
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </select>
            </label>
          ) : mediaView === 'horizontal' ? (
            <span className="text-xs text-muted self-center">{t('options.media.limitAuto')}</span>
          ) : null}
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label
            className={`flex flex-col gap-2 p-3.5 rounded-xl border cursor-pointer transition-all ${
              mediaView === 'debajo-camaras' ? 'border-[var(--selected-bg)] bg-[color-mix(in_srgb,var(--selected-bg)_8%,transparent)]' : 'border-border bg-surface-2'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 font-semibold text-sm">
                <span className="ms text-[20px] text-[var(--accent)]" aria-hidden="true">view_quilt</span>
                {t('options.media.below.label')}
              </span>
              <input
                type="radio"
                name="mediaView"
                value="debajo-camaras"
                checked={mediaView === 'debajo-camaras'}
                onChange={() => {
                  setMediaView('debajo-camaras');
                  save.mutate({ casaMediaView: 'debajo-camaras' });
                }}
                className="accent-[var(--selected-bg)]"
              />
            </div>
            <MediaViewPreview view="debajo-camaras" />
            <span className="text-xs text-muted leading-relaxed">
              {t('options.media.below.note')}
            </span>
          </label>

          <label
            className={`flex flex-col gap-2 p-3.5 rounded-xl border cursor-pointer transition-all ${
              mediaView === 'horizontal' ? 'border-[var(--selected-bg)] bg-[color-mix(in_srgb,var(--selected-bg)_8%,transparent)]' : 'border-border bg-surface-2'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 font-semibold text-sm">
                <span className="ms text-[20px] text-[var(--accent)]" aria-hidden="true">view_carousel</span>
                {t('options.media.carousel.label')}
              </span>
              <input
                type="radio"
                name="mediaView"
                value="horizontal"
                checked={mediaView === 'horizontal'}
                onChange={() => {
                  setMediaView('horizontal');
                  save.mutate({ casaMediaView: 'horizontal' });
                }}
                className="accent-[var(--selected-bg)]"
              />
            </div>
            <MediaViewPreview view="horizontal" />
            <span className="text-xs text-muted leading-relaxed">
              {t('options.media.carousel.note')}
            </span>
          </label>

          <label
            className={`flex flex-col gap-2 p-3.5 rounded-xl border cursor-pointer transition-all ${
              mediaView === 'vertical' ? 'border-[var(--selected-bg)] bg-[color-mix(in_srgb,var(--selected-bg)_8%,transparent)]' : 'border-border bg-surface-2'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 font-semibold text-sm">
                <span className="ms text-[20px] text-[var(--accent)]" aria-hidden="true">view_sidebar</span>
                {t('options.media.vertical.label')}
              </span>
              <input
                type="radio"
                name="mediaView"
                value="vertical"
                checked={mediaView === 'vertical'}
                onChange={() => {
                  setMediaView('vertical');
                  save.mutate({ casaMediaView: 'vertical' });
                }}
                className="accent-[var(--selected-bg)]"
              />
            </div>
            <MediaViewPreview view="vertical" />
            <span className="text-xs text-muted leading-relaxed">
              {t('options.media.vertical.note')}
            </span>
          </label>

          <label
            className={`flex flex-col gap-2 p-3.5 rounded-xl border cursor-pointer transition-all ${
              mediaView === 'oculto' ? 'border-[var(--selected-bg)] bg-[color-mix(in_srgb,var(--selected-bg)_8%,transparent)]' : 'border-border bg-surface-2'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 font-semibold text-sm">
                <span className="ms text-[20px] text-muted" aria-hidden="true">visibility_off</span>
                {t('options.media.hidden.label')}
              </span>
              <input
                type="radio"
                name="mediaView"
                value="oculto"
                checked={mediaView === 'oculto'}
                onChange={() => {
                  setMediaView('oculto');
                  save.mutate({ casaMediaView: 'oculto' });
                }}
                className="accent-[var(--selected-bg)]"
              />
            </div>
            <MediaViewPreview view="oculto" />
            <span className="text-xs text-muted leading-relaxed">
              {t('options.media.hidden.note')}
            </span>
          </label>
        </div>
      </Card>

      {save.isPending && <span className="text-xs text-muted">{t('options.saving')}</span>}
    </div>
  );
}

