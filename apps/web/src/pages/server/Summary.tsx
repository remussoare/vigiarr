import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { Card } from '../../ui/kit';
import { fmtBps, fmtBytes } from '../../ui/format';
import { useFormat } from '../../i18n/useFormat';
import { useServerNowQuery } from './useServer';
import { Ring } from './ContainerBits';
import { nextRuns, type Schedule } from './nextMaintenance';
import { NetworkCard } from './NetworkCard';
import type { ServerNow } from './types';

type MetricId = 'cpu' | 'mem' | 'gpu' | 'net' | 'diskio';
const METRICS: { id: MetricId; labelKey: string; key: string; max?: number; color: string }[] = [
  { id: 'cpu', labelKey: 'summary.metrics.cpu', key: 'cpu', max: 100, color: '#2f7bf5' },
  { id: 'mem', labelKey: 'summary.metrics.mem', key: 'mem', max: 100, color: '#7c5cff' },
  { id: 'gpu', labelKey: 'summary.metrics.gpu', key: 'gpu', max: 100, color: '#e0567a' },
  { id: 'net', labelKey: 'summary.metrics.net', key: 'rx', color: '#1d8fae' },
  { id: 'diskio', labelKey: 'summary.metrics.diskio', key: 'read', color: '#1f9d55' },
];
const RANGES = [
  { id: '24h', labelKey: 'summary.ranges.h24' },
  { id: '7d', labelKey: 'summary.ranges.d7' },
  { id: '30d', labelKey: 'summary.ranges.d30' },
] as const;
type RangeId = (typeof RANGES)[number]['id'];
type History = { at: number; values: Record<string, number> }[];

/** Mobile screen? (smaller circles and figures). */
function useNarrow() {
  const [narrow, setNarrow] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(max-width: 767px)').matches : false,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const q = window.matchMedia('(max-width: 767px)');
    setNarrow(q.matches);
    const on = (e: MediaQueryListEvent) => setNarrow(e.matches);
    q.addEventListener('change', on);
    return () => q.removeEventListener('change', on);
  }, []);
  return narrow;
}


function Pill({ children, tone }: { children: ReactNode; tone?: 'warn' | 'bad' }) {
  return <span className={`s-pill ${tone ? `s-pill-${tone}` : ''}`}>{children}</span>;
}
const Dot = ({ color }: { color: string }) => <i className="inline-block w-[7px] h-[7px] rounded-full" style={{ background: color }} />;

/** Indicator card: name in a pill, figure and, at most, one extra line (cores or containers). */
function Kpi({ id, title, lead, value, sub, className = '', children }: { id: string; title: string; lead: ReactNode; value: ReactNode; sub?: ReactNode; className?: string; children?: ReactNode }) {
  return (
    <section aria-label={title} className={`kpi kpi-${id} bg-surface border border-border rounded-card p-3 sm:p-4 flex flex-col gap-2.5 min-w-0 ${className}`.trim()}>
      <div className="flex items-center gap-3 min-w-0">
        {lead}
        <div className="min-w-0">
          <span className="kpi-pill">{title}</span>
          <div className="kpi-val leading-tight font-bold tracking-tight md:whitespace-nowrap">{value}</div>
          {sub && <div className="c-sub">{sub}</div>}
        </div>
      </div>
      {children}
    </section>
  );
}

/** All the cores in a horizontal bar: darker = busier. */
function Cores({ values }: { values: number[] }) {
  const { t } = useTranslation('server');
  const top = values.reduce((m, v, i) => (v > values[m] ? i : m), 0);
  return (
    <div>
      <div className="flex gap-[3px] h-4 md:h-[18px]">
        {values.map((v, i) => (
          <span key={i} role="meter" aria-label={t('summary.cores.core', { n: i + 1 })} aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100} title={t('summary.cores.coreValue', { n: i + 1, value: Math.round(v) })}
            className="flex-1 rounded-[4px] grid place-items-center text-[9px] font-semibold text-muted"
            style={{ background: `color-mix(in srgb, var(--accent) ${Math.round(12 + 0.88 * Math.min(100, v))}%, transparent)` }}>
            {values.length <= 16 ? i + 1 : ''}
          </span>
        ))}
      </div>
      <div className="c-sub !text-[11px] mt-1.5">{t('summary.cores.busiest', { n: top + 1, value: Math.round(values[top]) })}</div>
    </div>
  );
}

/** Large history chart with grid, hours and value on hover. */
function AreaChart({ data, valueKey, max, color, format }: { data: History; valueKey: string; max?: number; color: string; format: (v: number) => string }) {
  const { t } = useTranslation('server');
  const f = useFormat();
  const [hover, setHover] = useState<number | null>(null);
  const w = 1000;
  const h = 200;
  const pts = data.map((p) => p.values[valueKey] ?? 0);
  const top = max ?? Math.max(1, ...pts) * 1.1;
  const x = (i: number) => (pts.length > 1 ? (i / (pts.length - 1)) * w : 0);
  const y = (v: number) => h - (Math.min(v, top) / top) * (h - 6) - 3;
  const d = pts.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
  const ticks = data.length > 1 ? [0, 0.25, 0.5, 0.75, 1].map((f) => data[Math.round(f * (data.length - 1))].at) : [];
  const hh = (ts: number) => f.dateWith(ts, data.length && data[data.length - 1].at - data[0].at > 2 * 86_400_000 ? { day: 'numeric', month: 'numeric' } : { hour: '2-digit', minute: '2-digit' });
  return (
    <div className="chart-box relative rounded-2xl p-2.5 pb-6">
      <svg role="img" aria-label={t('summary.history.title')} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="w-full block touch-pan-y" style={{ height: 190 }}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setHover(Math.max(0, Math.min(pts.length - 1, Math.round(((e.clientX - r.left) / r.width) * (pts.length - 1)))));
        }}
        onMouseLeave={() => setHover(null)}
        onTouchStart={(e) => {
          const touch = e.touches[0];
          if (!touch) return;
          const r = e.currentTarget.getBoundingClientRect();
          setHover(Math.max(0, Math.min(pts.length - 1, Math.round(((touch.clientX - r.left) / r.width) * (pts.length - 1)))));
        }}
        onTouchMove={(e) => {
          const touch = e.touches[0];
          if (!touch) return;
          const r = e.currentTarget.getBoundingClientRect();
          setHover(Math.max(0, Math.min(pts.length - 1, Math.round(((touch.clientX - r.left) / r.width) * (pts.length - 1)))));
        }}
        onTouchEnd={() => setHover(null)}>
        <defs>
          <linearGradient id={`g-${valueKey}`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor={color} stopOpacity=".35" />
            <stop offset="1" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((f) => <line key={f} x1="0" x2={w} y1={h * f} y2={h * f} stroke="var(--track)" vectorEffect="non-scaling-stroke" />)}
        {pts.length > 1 && (
          <>
            <path d={`${d} L${w} ${h} L0 ${h} Z`} fill={`url(#g-${valueKey})`} />
            <path d={d} fill="none" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
          </>
        )}
        {hover !== null && pts.length > 1 && <line x1={x(hover)} x2={x(hover)} y1="0" y2={h} stroke={color} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" opacity={0.7} />}
      </svg>
      {hover !== null && data[hover] && (
        <span className="absolute top-3 text-[11.5px] text-white bg-[#1f2433] rounded-lg px-2 py-0.5 pointer-events-none" style={{ left: `calc(${(hover / Math.max(1, pts.length - 1)) * 100}% - 30px)` }}>
          {hh(data[hover].at)} · {format(pts[hover])}
        </span>
      )}
      <div className="absolute left-2.5 right-2.5 bottom-1 flex justify-between text-[10.5px] text-muted">
        {ticks.map((tk, i) => <span key={i}>{i === ticks.length - 1 ? t('summary.history.now') : hh(tk)}</span>)}
      </div>
      {data.length === 0 && <p className="absolute inset-0 grid place-items-center text-sm text-muted">{t('summary.history.empty')}</p>}
    </div>
  );
}

/** Dropdown to choose what is shown in the history. */
function MetricPicker({ value, options, onChange }: { value: MetricId; options: typeof METRICS; onChange: (m: MetricId) => void }) {
  const { t } = useTranslation('server');
  const [open, setOpen] = useState(false);
  const cur = options.find((o) => o.id === value)!;
  return (
    <span className="relative">
      <button type="button" aria-haspopup="listbox" aria-expanded={open} aria-label={t('summary.history.view', { metric: t(cur.labelKey) })} onClick={() => setOpen((o) => !o)} className="s-dd">
        {t(cur.labelKey)}
        <span aria-hidden className="ms text-[18px]">{open ? 'expand_less' : 'expand_more'}</span>
      </button>
      {open && (
        <>
          <span className="fixed inset-0 z-10" aria-hidden onClick={() => setOpen(false)} />
          <ul role="listbox" aria-label={t('summary.history.whatToSee')} className="menu-pop absolute z-20 top-10 left-0 w-52 rounded-2xl p-1.5 shadow-2xl border border-border">
            {options.map((o) => (
              <li key={o.id} role="option" aria-selected={o.id === value} tabIndex={0}
                onClick={() => { onChange(o.id); setOpen(false); }}
                onKeyDown={(e) => e.key === 'Enter' && (onChange(o.id), setOpen(false))}
                className={`c-menu-item flex items-center gap-2 px-2.5 py-2 rounded-[10px] cursor-pointer ${o.id === value ? 'font-semibold text-[var(--selected-bg)] bg-[color-mix(in_srgb,var(--selected-bg)_10%,transparent)]' : 'hover:bg-[color-mix(in_srgb,var(--selected-bg)_6%,transparent)]'}`}>
                <span aria-hidden className="ms text-[16px] w-4">{o.id === value ? 'check' : ''}</span>
                {t(o.labelKey)}
              </li>
            ))}
          </ul>
        </>
      )}
    </span>
  );
}

function HistoryPanel({ hasGpu }: { hasGpu: boolean }) {
  const { t } = useTranslation('server');
  const [metric, setMetric] = useState<MetricId>('cpu');
  const [range, setRange] = useState<RangeId>('24h');
  const m = METRICS.find((x) => x.id === metric)!;
  const hist = useQuery({ queryKey: ['server', 'history', metric, range], queryFn: () => api<History>(`/server/history?metric=${metric}&range=${range}`), staleTime: 60_000 });
  const format = (v: number) => (metric === 'net' || metric === 'diskio' ? fmtBps(v) : `${Math.round(v)} %`);
  return (
    <section aria-label={t('summary.history.title')} className="bg-surface border border-border rounded-card p-3 sm:p-4">
      <div className="flex items-center gap-2 flex-wrap mb-3">
        <b className="text-[15px] mr-1">{t('summary.history.title')}</b>
        <MetricPicker value={metric} options={METRICS.filter((x) => x.id !== 'gpu' || hasGpu)} onChange={setMetric} />
        <div className="c-seg ml-auto [&>button]:shrink-0">
          {RANGES.map((r) => <button key={r.id} type="button" role="radio" aria-checked={r.id === range} onClick={() => setRange(r.id)}>{t(r.labelKey)}</button>)}
        </div>
      </div>
      <AreaChart data={hist.data ?? []} valueKey={m.key} max={m.max} color="var(--accent)" format={format} />
    </section>
  );
}

/** Read and write per disk: the 5 most active; the rest, on expanding. Known disks without data are shown as "no activity data". */
function DiskIo({ io, raidOf, known }: { io: Record<string, { readBps: number; writeBps: number }>; raidOf: (d: string) => string | null; known: string[] }) {
  const { t } = useTranslation('server');
  const [all, setAll] = useState(false);
  const rows = Object.entries(io).sort((a, b) => b[1].readBps + b[1].writeBps - (a[1].readBps + a[1].writeBps));
  const active = rows.filter(([, v]) => v.readBps + v.writeBps > 1024);
  const idle = rows.filter(([, v]) => v.readBps + v.writeBps <= 1024).map(([d]) => d);
  const shown = all ? active : active.slice(0, 5);
  const top = Math.max(1, ...active.map(([, v]) => Math.max(v.readBps, v.writeBps)));
  const missing = known.filter((d) => !(d in io));
  return (
    <section aria-label={t('summary.io.title')} className="bg-surface border border-border rounded-card p-3 sm:p-4">
      <div className="flex items-center gap-2 flex-wrap mb-1">
        <b className="text-[15px]">{t('summary.io.title')}</b>
        <span className="c-sub ml-auto">{t('summary.io.average')}</span>
        {active.length > 5 && (
          <button type="button" className="s-exp" onClick={() => setAll((v) => !v)}>
            {all ? t('summary.io.hide') : t('summary.io.showAll', { count: active.length })}
            <span aria-hidden className="ms text-[18px]">{all ? 'expand_less' : 'expand_more'}</span>
          </button>
        )}
      </div>
      {shown.length === 0 && <p className="c-sub mt-2">{t('summary.io.none')}</p>}
      {shown.map(([d, v]) => (
        <div key={d} className="s-io">
          <div className="min-w-0">
            <b className="text-[13px]">{d}</b>
            {raidOf(d) && <div className="c-sub !text-[11px]">{raidOf(d)}</div>}
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="s-iob"><u style={{ width: `${(v.readBps / top) * 100}%` }} /></span>
            <span className="s-iob"><u className="w" style={{ width: `${(v.writeBps / top) * 100}%` }} /></span>
          </div>
          <div className="c-net !text-[11.5px] text-right whitespace-nowrap">↓ {fmtBps(v.readBps)}<br />↑ {fmtBps(v.writeBps)}</div>
        </div>
      ))}
      {idle.length > 0 && (
        <p className="c-sub !text-[11.5px] mt-1.5" title={idle.join(', ')}>
          {t('summary.io.idle', { count: idle.length, list: idle.join(', ') })}
        </p>
      )}
      {missing.length > 0 && (
        <p className="c-sub !text-[11.5px] mt-1.5" title={missing.join(', ')}>
          {t('summary.io.missing', { count: missing.length, list: missing.join(', ') })}
        </p>
      )}
    </section>
  );
}

function growthText(g: { bytesPerMonth: number | null; daysToFull: number | null } | undefined, t: TFunction<'server'>) {
  if (!g || g.bytesPerMonth === null) return { text: t('summary.growth.calculating'), hot: false };
  if (g.bytesPerMonth < 1e9) return { text: t('summary.growth.stable'), hot: false };
  const d = g.daysToFull;
  const when = d === null ? null : d > 730 ? t('summary.growth.overTwoYears') : d > 60 ? t('summary.growth.months', { count: Math.round(d / 30) }) : t('summary.growth.days', { count: Math.max(1, Math.round(d)) });
  const rate = fmtBytes(g.bytesPerMonth, 0);
  return { text: when ? t('summary.growth.growsFull', { rate, when }) : t('summary.growth.grows', { rate }), hot: d !== null && d <= 365 };
}

export function Summary({ isAdmin }: { isAdmin: boolean }) {
  const { t } = useTranslation('server');
  const nf = useFormat();
  const nowQ = useServerNowQuery();
  const now = nowQ.data as ServerNow | undefined;
  const growth = useQuery({ queryKey: ['server', 'growth'], queryFn: () => api<Record<string, { bytesPerMonth: number | null; daysToFull: number | null }>>('/server/growth'), staleTime: 5 * 60_000, refetchInterval: 600_000 });
  const maint = useQuery({ queryKey: ['server', 'maintenance'], queryFn: () => api<{ schedule: Schedule | null }>('/server/maintenance'), staleTime: 30_000 });
  const narrow = useNarrow();
  const runs = useMemo(() => (maint.data?.schedule ? nextRuns(maint.data.schedule) : null), [maint.data]);

  if (!now) return nowQ.isError ? <Card><div className="font-semibold">{t('summary.loadError.title')}</div><p className="text-sm text-muted">{t('summary.loadError.note')}</p></Card> : null;
  const g = now.glances;
  if (!g.available) {
    return (
      <Card>
        <div className="font-semibold">{t('summary.glances.unavailable')}</div>
        <p className="text-sm text-muted">
          {g.reason === 'not_configured' ? (isAdmin ? t('summary.glances.configureAdmin') : t('summary.glances.configureOther')) : t('summary.glances.reason', { reason: g.reason })}
        </p>
      </Card>
    );
  }
  const s = g.snapshot;
  const gpu = s.gpus?.[0];
  // Disk temperature: Glances' if it provides it; otherwise, the one from the last SMART reading.
  const diskTemps: Record<string, number> = { ...s.temps.disks };
  for (const d of now.disks) if (d.tempC != null && diskTemps[d.device] === undefined) diskTemps[d.device] = d.tempC;
  const raidOf = (d: string) => {
    const r = now.raid.find((x) => x.members.some((m) => m.name.replace(/\d+$/, '').replace(/p$/, '') === d));
    return r ? `${r.device} · RAID` : null;
  };
  const raidBad = now.raid.find((r) => r.state !== 'correcto');
  const watch = now.disks.filter((d) => d.hasSmart !== false && d.level !== 'ok');
  const R = narrow ? 44 : 58;
  const RS = narrow ? 5 : 6.5;
  const uptimeText = (sec: number) => {
    const days = Math.floor(sec / 86400);
    return days ? t('summary.uptime.days', { count: days }) : t('summary.uptime.hours', { count: Math.floor((sec % 86400) / 3600) });
  };
  const ago = Math.max(0, Math.round((Date.now() - g.at) / 1000));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-nowrap overflow-x-auto sm:flex-wrap gap-1.5 -mt-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <Pill><span aria-hidden className="ms text-[16px]">schedule</span>{t('summary.pills.uptime', { uptime: uptimeText(s.uptimeSeconds) })}</Pill>
        {now.raid.length > 0 && (raidBad ? <Pill tone="bad"><Dot color="#e5484d" />{t('summary.pills.raidBad', { state: t(`raidState.${raidBad.state}`) })}</Pill> : <Pill><span aria-hidden className="ms text-[16px] text-[var(--selected-bg)]">verified</span>{t('summary.pills.raidOk')}</Pill>)}
        {watch.map((d) => <Pill key={d.device} tone={d.level === 'fallo' ? 'bad' : 'warn'}><span aria-hidden className="ms text-[16px]">warning</span>{d.device}: {t(`diskLevel.${d.level}`)}</Pill>)}
        {(g.source !== 'host' || ago >= 15) && (
          <Pill><span aria-hidden className="ms text-[16px] text-[var(--selected-bg)]">sync</span>{ago < 120 ? t('summary.pills.updated', { seconds: ago }) : t('summary.pills.connected')}</Pill>
        )}
      </div>

      <div className={`grid gap-2.5 sm:gap-3 grid-cols-2 lg:grid-cols-3 ${gpu ? 'xl:grid-cols-4' : 'xl:grid-cols-3'}`}>
        <Kpi id="cpu" title={t('summary.metrics.cpu')}
          className={s.cpu.perCore && s.cpu.perCore.length > 0 ? 'col-span-2 sm:col-span-1' : ''}
          lead={<Ring name={t('summary.metrics.cpu')} pct={s.cpu.percent} base="var(--accent)" size={R} stroke={RS} />}
          value={`${Math.round(s.cpu.percent)} %`}
          sub={t('summary.kpi.coresLoad', { count: s.cpu.cores, load: s.cpu.load.map((n) => n.toFixed(1)).join(' · ') })}>
          {s.cpu.perCore && s.cpu.perCore.length > 0 && <Cores values={s.cpu.perCore} />}
        </Kpi>
        <Kpi id="mem" title={t('summary.metrics.mem')}
          lead={<Ring name={t('summary.metrics.mem')} pct={s.mem.percent} base="var(--accent)" size={R} stroke={RS} />}
          value={fmtBytes(s.mem.usedBytes)}
          sub={t('summary.kpi.memSub', { total: fmtBytes(s.mem.totalBytes, 0), swap: Math.round(s.swap.percent) })} />
        {gpu && (
          <Kpi id="gpu" title={t('summary.metrics.gpu')}
            lead={<Ring name={t('summary.metrics.gpu')} pct={gpu.percent} base="var(--accent)" size={R} stroke={RS} />}
            value={`${Math.round(gpu.percent)} %`}
            sub={gpu.name} />
        )}
        <Kpi id="net" title={t('summary.metrics.net')}
          lead={<span className="kpi-ico"><span aria-hidden className="ms text-[26px]">swap_vert</span></span>}
          value={`↓ ${fmtBps(s.net.rxBps)}`}
          sub={`↑ ${fmtBps(s.net.txBps)}`} />
      </div>

      <div className="grid gap-3 lg:grid-cols-[repeat(auto-fit,minmax(300px,1fr))] items-start">
        <MonitorsSummaryPill isAdmin={isAdmin} />
        <NetworkCard isAdmin={isAdmin} />
      </div>

      <HistoryPanel hasGpu={!!gpu} />

      <div className="grid gap-4 lg:grid-cols-3">
        <section aria-label={t('summary.space.title')} className="bg-surface border border-border rounded-card p-3 sm:p-4">
          <div className="flex items-center mb-3"><b className="text-[15px]">{t('summary.space.title')}</b><Link to="/servidor/discos" className="s-lnk">{t('summary.space.link')}<span aria-hidden className="ms text-[16px]">chevron_right</span></Link></div>
          <ul className="flex flex-col gap-3">
            {s.fs.map((f) => {
              const gt = growthText(growth.data?.[f.mount], t);
              const hot = f.percent >= 90;
              return (
                <li key={f.mount}>
                  <div className="flex items-baseline gap-2 text-[13px] mb-1.5">
                    <b>{f.mount}</b>
                    <span className="c-sub">{t('summary.space.usedOf', { used: fmtBytes(f.usedBytes), total: fmtBytes(f.totalBytes) })}</span>
                    <b className="ml-auto" style={hot ? { color: '#c46a00' } : undefined}>{Math.round(f.percent)}%</b>
                  </div>
                  <div className="h-2 rounded-full bg-[var(--track)] overflow-hidden"><div className="h-full rounded-full" style={{ width: `${Math.min(100, f.percent)}%`, background: hot ? '#f08a24' : 'var(--accent)' }} /></div>
                  <div className="flex items-center gap-1 mt-1.5 text-[11.5px]" style={{ color: gt.hot ? '#c46a00' : 'var(--muted)' }}><span aria-hidden className="ms text-[15px]">trending_up</span>{gt.text}</div>
                </li>
              );
            })}
          </ul>
        </section>
        <DiskIo io={s.diskio} raidOf={raidOf} known={now.disks.map((d) => d.device)} />
        <section aria-label={t('summary.temps.title')} className="bg-surface border border-border rounded-card p-3 sm:p-4">
          <b className="text-[15px] block mb-3">{t('summary.temps.title')}</b>
          <div className="grid grid-cols-2 gap-2">
            {s.temps.cpu !== null && <Temp name={t('summary.metrics.cpu')} icon="memory" t={s.temps.cpu} />}
            {Object.entries(diskTemps).map(([d, t]) => <Temp key={d} name={d} icon="hard_drive" t={t} />)}
            {gpu?.tempC != null && <Temp name={t('summary.metrics.gpu')} icon="developer_board" t={gpu.tempC} />}
          </div>
          {s.fans && s.fans.length > 0 && (
            <>
              <b className="text-[15px] block mt-4 mb-2">{t('summary.fans.title')}</b>
              <div className="grid grid-cols-2 gap-2">
                {s.fans.map((f) => (
                  <div key={f.label} className="s-tile">
                    <span aria-hidden className="ms text-muted">mode_fan</span>
                    <div><div className="c-sub !text-[11px]">{f.label}</div><b className="text-[15px]">{t('summary.fans.rpm', { value: nf.number(Math.round(f.rpm)) })}</b></div>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      </div>
      <div className="grid gap-4 lg:grid-cols-3 items-start">
        <section aria-label={t('summary.disks.title')} className="bg-surface border border-border rounded-card p-3 sm:p-4 flex flex-col">
          <div className="flex items-center mb-1"><b className="text-[15px]">{t('summary.disks.title')}</b><Link to="/servidor/discos" className="s-lnk">{t('summary.disks.view')}<span aria-hidden className="ms text-[16px]">chevron_right</span></Link></div>
          {now.raid.map((r) => {
            const ok = r.state === 'correcto';
            return (
              <div key={r.device} className="s-io s-dl">
                <div className="min-w-0">
                  <b className="text-[13px] whitespace-nowrap">{r.device} · {r.level.toUpperCase().replace('RAID', 'RAID ')}</b>
                  <div className="c-sub !text-[11px] truncate">{r.members.map((m) => m.name).join(' + ')}</div>
                </div>
                <span className="min-w-0 truncate"><MountChips mounts={(r.mounts ?? []).map((m) => ({ mount: m, via: null }))} /></span>
                <span className="text-[12px] whitespace-nowrap flex items-center gap-1 justify-end" style={{ color: ok ? 'var(--muted)' : 'var(--bad-ink)' }}>
                  {!ok && <Dot color="#e5484d" />}{ok ? t('summary.disks.raidOk', { pattern: r.pattern }) : t('summary.disks.raidBad', { state: t(`raidState.${r.state}`), pattern: r.pattern })}
                </span>
              </div>
            );
          })}
          {now.disks.map((d) => {
            const st = d.hasSmart === false ? { t: t('summary.disks.noData'), c: 'var(--muted)', dot: false } : d.level === 'ok' ? { t: t('summary.disks.ok'), c: 'var(--muted)', dot: false } : d.level === 'vigilar' ? { t: t('summary.disks.watch'), c: 'var(--c-warn-ink)', dot: true } : { t: t('summary.disks.fail'), c: 'var(--bad-ink)', dot: true };
            return (
              <div key={d.device} className="s-io s-dl">
                <div className="min-w-0">
                  <Link to={`/servidor/discos?disk=${encodeURIComponent(d.device)}`} className="text-[13px] font-bold text-ink hover:text-[var(--accent)] hover:underline no-underline">
                    {d.device}
                  </Link>
                  <div className="c-sub !text-[11px] truncate">{[d.model, d.sizeBytes ? fmtBytes(d.sizeBytes, 0) : null, d.tempC != null ? `${d.tempC} °C` : null].filter(Boolean).join(' · ')}</div>
                </div>
                <span className="min-w-0 truncate"><MountChips mounts={d.mounts ?? []} /></span>
                <span className="text-[12px] whitespace-nowrap flex items-center gap-1 justify-end font-semibold" style={{ color: st.c }}>{st.dot && <Dot color={st.c} />}{st.t}</span>
              </div>
            );
          })}
          {runs && (runs.short || runs.long) && (
            <div className="s-next mt-2">
              <span aria-hidden className="ms">event</span>
              <div><b className="text-[13px]">{t('summary.next.title')}</b><div className="c-sub !text-[11px]">{[runs.short && t('summary.next.short', { when: runs.short }), runs.long && t('summary.next.long', { when: runs.long })].filter(Boolean).join(' · ')}</div></div>
            </div>
          )}
        </section>

          <Card className="!p-3 sm:!p-4 lg:col-span-2">
          <div className="flex items-center mb-1"><b className="text-[15px]">{t('summary.processes.title')}</b><span className="c-sub ml-auto">CPU · RAM</span></div>
          {s.processes.slice(0, 6).map((p) => (
            <div key={p.pid} className="s-proc">
              <b className="truncate" title={p.name}>{p.name}</b>
              <span className="h-1.5 rounded-full bg-[var(--track)] overflow-hidden"><u className="block h-full rounded-full" style={{ width: `${Math.min(100, p.cpu)}%`, background: 'var(--accent)' }} /></span>
              <span className="tabular-nums text-right text-[12.5px]">{p.cpu.toFixed(1)}%</span>
              <span className="tabular-nums text-right c-sub">{t('summary.processes.ram', { value: p.memPercent.toFixed(1) })}</span>
            </div>
          ))}
        </Card>
      </div>
    </div>
  );
}

function MonitorsSummaryPill({ isAdmin }: { isAdmin: boolean }) {
  const { t } = useTranslation('server');
  const q = useQuery({
    queryKey: ['server', 'monitors'],
    queryFn: () => api<{ monitors: { enabled: boolean; lastStatus: string; sslDaysLeft: number | null }[] }>('/server/monitors'),
    refetchInterval: 60_000,
  });
  const monitors = (q.data?.monitors ?? []).filter((m) => m.enabled);
  if (!isAdmin && monitors.length === 0) return null;
  const down = monitors.filter((m) => m.lastStatus === 'down').length;
  const up = monitors.filter((m) => m.lastStatus === 'up').length;
  const sslWarn = monitors.filter((m) => m.sslDaysLeft != null && m.sslDaysLeft <= 14).length;
  const borderCls =
    down > 0
      ? 'border-red-500/40 bg-red-500/5 hover:border-red-500'
      : sslWarn > 0
      ? 'border-amber-500/40 bg-amber-500/5 hover:border-amber-500'
      : 'border-border bg-surface hover:border-[var(--accent)]';
  return (
    <Link
      to="/servidor/monitores"
      className={`flex items-center justify-between gap-3 rounded-card border px-3.5 py-2.5 transition-colors no-underline text-ink min-w-0 ${borderCls}`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <span aria-hidden className={`ms text-[20px] ${down > 0 ? 'text-red-400' : sslWarn > 0 ? 'text-amber-400' : 'text-[var(--accent)]'}`}>language</span>
        <div className="min-w-0">
          <b className="text-[13.5px] block">{t('summary.monitors.title')}</b>
          <span className="c-sub !text-[11.5px]">
            {monitors.length === 0
              ? t('summary.monitors.empty')
              : `${up}/${monitors.length} OK${down > 0 ? ` · ${down} DOWN` : ''}${sslWarn > 0 ? ` · ${sslWarn} SSL` : ''}`}
          </span>
        </div>
      </div>
      <span aria-hidden className="ms text-muted">chevron_right</span>
    </Link>
  );
}

/** Folder where it is mounted, in short form ("data", "system"); the full path and the "through md127" go in the tooltip. */
function MountChips({ mounts }: { mounts: { mount: string; via: string | null }[] }) {
  const { t } = useTranslation('server');
  if (!mounts.length) return <span className="c-sub !text-[11.5px]">{t('summary.mounts.none')}</span>;
  const short = (m: string) => (m === '/' ? t('summary.mounts.system') : m.split('/').filter(Boolean).pop() ?? m);
  return (
    <span className="flex gap-1 flex-wrap">
      {mounts.map((m) => (
        <span key={`${m.via}-${m.mount}`} className="c-stack font-mono !text-[11px]" title={m.via ? t('summary.mounts.via', { mount: m.mount, via: m.via }) : m.mount}>
          {short(m.mount)}
        </span>
      ))}
    </span>
  );
}

function Temp({ name, icon, t }: { name: string; icon: string; t: number }) {
  const hot = t >= 55;
  return (
    <div className="s-tile relative">
      <span aria-hidden className="ms text-muted">{icon}</span>
      <div><div className="c-sub !text-[11px]">{name}</div><b className="text-lg">{t} °C</b></div>
      {hot && <i className="absolute top-2.5 right-2.5 w-[7px] h-[7px] rounded-full" style={{ background: '#e09b00' }} />}
    </div>
  );
}
