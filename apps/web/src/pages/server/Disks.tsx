import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import { Card, useConfirm } from '../../ui/kit';
import { fmtBytes } from '../../ui/format';
import { useFormat } from '../../i18n/useFormat';
import { useServerNowQuery } from './useServer';
import type { DiskHealth, RaidView } from './types';
import { MaintenanceButtons, useMaintenance, type MaintenanceRun } from './Maintenance';
import { nextRuns, weekdayName } from './nextMaintenance';

const TASK_KEY: Record<MaintenanceRun['task'], string> = { smart_short: 'task.short', smart_long: 'task.long', raid_check: 'task.raid' };
const RUN_TONE: Record<MaintenanceRun['status'], 'ok' | 'run' | 'skip' | 'bad'> = { passed: 'ok', running: 'run', failed: 'bad', aborted: 'skip', not_started: 'skip', unknown: 'skip' };
type Fmt = ReturnType<typeof useFormat>;
const thousands = (f: Fmt, n: number) => f.number(Math.round(n), { useGrouping: 'always' as unknown as boolean });

/** Compatibility with the rest of the pages. */
export function StatusDot({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-sm font-medium" style={{ color }}>
      <span className="w-2 h-2 rounded-full" style={{ background: color }} />
      {label}
    </span>
  );
}

function when(ts: number, t: TFunction<'disks'>, f: Fmt) {
  const d = new Date(ts);
  const today = new Date();
  const hm = f.time(ts);
  if (d.toDateString() === today.toDateString()) return t('when.today', { time: hm });
  if (today.getTime() - ts < 6 * 86_400_000) return `${f.dateWith(ts, { weekday: 'short' })} ${hm}`;
  return `${d.getDate()}/${d.getMonth() + 1} ${hm}`;
}
function duration(ms: number, t: TFunction<'disks'>) {
  const m = Math.round(ms / 60_000);
  return m < 60 ? t('duration.min', { count: Math.max(1, m) }) : t('duration.hourMin', { h: Math.floor(m / 60), m: m % 60 });
}

function Pill({ children, tone }: { children: ReactNode; tone?: 'warn' | 'bad' }) {
  return <span className={`s-pill ${tone ? `s-pill-${tone}` : ''}`}>{children}</span>;
}

/** SMART status in words and color (gray if fine; amber or red only if something is wrong). */
function smartOf(d: DiskHealth, t: TFunction<'disks'>) {
  if (d.hasSmart === false) return { label: t('smart.noData'), color: 'var(--muted)', dot: false };
  if (d.level === 'ok') return { label: t('smart.ok'), color: 'var(--muted)', dot: false };
  if (d.level === 'vigilar') return { label: t('smart.watch'), color: 'var(--c-warn-ink)', dot: true };
  return { label: t('smart.fail'), color: 'var(--bad-ink)', dot: true };
}

function RaidCard({ r, fs, diskLevel, isAdmin, lastRun }: { r: RaidView; fs?: { mount: string; usedBytes: number; totalBytes: number; percent: number }; diskLevel: (d: string) => DiskHealth | undefined; isAdmin: boolean; lastRun?: MaintenanceRun }) {
  const { t } = useTranslation('disks');
  const f = useFormat();
  const ok = r.state === 'correcto';
  const bad = r.state === 'degradado';
  return (
    <section aria-label={t('raid.aria', { device: r.device })} className="bg-surface border border-border rounded-card p-3 sm:p-4 flex flex-col gap-3">
      <div className="flex items-center gap-3 flex-wrap">
        <span className="d-ico !w-[46px] !h-[46px]" style={bad ? { color: 'var(--bad-ink)', background: 'var(--bad-bg)' } : undefined}>
          <span aria-hidden className="ms text-[26px]">{ok ? 'verified' : bad ? 'error' : 'sync'}</span>
        </span>
        <div className="min-w-0">
          <div className="text-xl font-bold">{r.device} · {r.level.toUpperCase().replace('RAID', 'RAID ')}</div>
          <div className="c-sub">{fs ? t('raid.mounted', { mount: fs.mount, size: fmtBytes(fs.totalBytes) }) : t('raid.unmounted')}</div>
        </div>
        <span className="ml-auto">
          <Pill tone={bad ? 'bad' : ok ? undefined : 'warn'}>
            <span aria-hidden className="ms text-[16px]" style={ok ? { color: 'var(--accent)' } : undefined}>{ok ? 'check_circle' : 'sync_problem'}</span>
            {t(`raidLabel.${r.state}`)} <span className="font-mono">{r.pattern}</span>
          </Pill>
        </span>
      </div>
      {r.members.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
          {r.members.map((m, i) => {
            const disk = diskLevel(m.name.replace(/p?\d+$/, ''));
            const warn = !m.ok || (disk && disk.hasSmart !== false && disk.level !== 'ok');
            return (
              <span key={m.name} className="contents">
                {i > 0 && <span aria-hidden className="ms text-muted text-[22px] hidden sm:inline-flex">sync_alt</span>}
                <div className="d-mem flex-1" style={warn ? { boxShadow: 'inset 0 0 0 1.5px #e9b24a' } : undefined}>
                  <span aria-hidden className="ms" style={{ color: 'var(--accent)' }}>hard_drive</span>
                  <div className="min-w-0">
                    <b className="text-[13.5px]">{m.name}</b>
                    <div className="c-sub !text-[11px] truncate" style={warn ? { color: 'var(--c-warn-ink)' } : undefined}>
                      {[disk?.model, !m.ok ? t('raid.memberFailed') : disk && disk.hasSmart !== false ? (disk.level === 'ok' ? t('smart.ok') : t(`diskLevel.${disk.level}`)) : null].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                </div>
              </span>
            );
          })}
        </div>
      )}
      {r.progress !== null && (
        <div className="d-rebuild">
          <div className="flex justify-between text-[12.5px]"><span>{t(`raidLabel.${r.state}`)}</span><b>{r.progress} %</b></div>
          <div className="h-2 rounded-full bg-[var(--track)] overflow-hidden"><div className="h-full rounded-full" style={{ width: `${r.progress}%`, background: r.state === 'comprobando' ? 'var(--accent)' : '#e09b00' }} /></div>
          {r.state === 'reconstruyendo' && <div className="c-sub !text-[11px]">{t('raid.dontShutDown')}</div>}
        </div>
      )}
      {fs && (
        <div>
          <div className="flex justify-between text-[12.5px] mb-1.5"><span className="c-sub !text-[12.5px]">{t('raid.usedOf', { used: fmtBytes(fs.usedBytes), total: fmtBytes(fs.totalBytes) })}</span><b>{Math.round(fs.percent)} %</b></div>
          <div className="h-2 rounded-full bg-[var(--track)] overflow-hidden"><div className="h-full rounded-full" style={{ width: `${Math.min(100, fs.percent)}%`, background: fs.percent >= 90 ? '#f08a24' : 'var(--accent)' }} /></div>
        </div>
      )}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
        <Fact label={t('raid.facts.lastCheck')}>{r.lastCheckAt ? f.dateWith(r.lastCheckAt, { day: 'numeric', month: 'short' }) : t('raid.facts.noData')}</Fact>
        <Fact label={t('raid.facts.result')}>{r.lastCheckResult ?? '—'}</Fact>
        <Fact label={t('raid.facts.duration')}>{lastRun?.finishedAt ? duration(lastRun.finishedAt - lastRun.startedAt, t) : '—'}</Fact>
        <Fact label={t('raid.facts.mismatches')}>{r.mismatchCount}</Fact>
      </div>
      {isAdmin && (
        <div className="flex items-center gap-2 flex-wrap">
          <MaintenanceButtons kind="raid" target={r.device} />
          <span className="c-sub">{t('raid.ubuntuNote')}</span>
        </div>
      )}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="c-sub !text-[11px]">{label}</span>
      <b className="text-sm">{children}</b>
    </div>
  );
}

const ROW = 'grid grid-cols-[auto_minmax(0,1fr)_auto_auto] xl:grid-cols-[40px_minmax(120px,1.1fr)_88px_130px_52px_68px_104px_minmax(120px,1.3fr)_44px] gap-x-2.5 items-center';

function DiskRow({ d, use, last, isAdmin, temps, initialOpen = false }: { d: DiskHealth; use: string | null; last?: MaintenanceRun; isAdmin: boolean; temps?: { max: number; avg: number }; initialOpen?: boolean }) {
  const { t } = useTranslation('disks');
  const f = useFormat();
  const [open, setOpen] = useState(initialOpen);
  const rowRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (initialOpen) {
      setOpen(true);
      rowRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [initialOpen]);
  const st = smartOf(d, t);
  const kind = d.rotational == null ? null : d.rotational ? 'HDD' : 'SSD';
  const reason = d.reasons[0];
  const lastText = last ? t('disk.lastTest', { task: t(TASK_KEY[last.task]), status: t(`run.${last.status}`).toLowerCase(), when: when(last.startedAt, t, f) }) : d.hasSmart === false ? t('disk.noSmartYet') : t('disk.noTestsYet');
  return (
    <section ref={rowRef} aria-label={t('disk.aria', { device: d.device })} className={`item rounded-2xl mb-1.5 ${open ? 'ring-2 ring-[color-mix(in_srgb,var(--accent)_35%,transparent)]' : ''}`}>
      <div className={`${ROW} px-2.5 py-2`}>
        <span aria-hidden className="d-ico ms">{d.rotational === false ? 'storage' : 'hard_drive'}</span>
        <div className="min-w-0">
          <div className="flex items-baseline gap-1.5 min-w-0">
            <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="name-link c-name text-left">{d.device}</button>
            <span className="xl:hidden c-sub !text-[11px] truncate">{[d.sizeBytes ? fmtBytes(d.sizeBytes, 0) : null, kind].filter(Boolean).join(' ')}</span>
          </div>
          <div className="c-sub truncate">
            {d.model ?? '—'}
            {d.tempC != null && <span className="xl:hidden"> · {d.tempC} °C</span>}
          </div>
        </div>
        <span className="hidden xl:block c-sub !text-[12.5px] !text-[var(--ink-2)]">{[d.sizeBytes ? fmtBytes(d.sizeBytes, 0) : null, kind].filter(Boolean).join(' · ') || '—'}</span>
        <span className="hidden xl:block">{use ? <span className="c-stack whitespace-nowrap">{use}</span> : <span className="c-sub">—</span>}</span>
        <span className="hidden xl:block text-right text-[12.5px] tabular-nums">{d.tempC != null ? `${d.tempC} °C` : '—'}</span>
        <span className="hidden xl:block text-right c-sub tabular-nums">{d.powerOnHours != null ? t('disk.hours', { value: thousands(f, d.powerOnHours) }) : '—'}</span>
        <span className="text-[12.5px] font-semibold flex items-center gap-1.5 whitespace-nowrap" style={{ color: st.color }}>
          {st.dot && <i className="w-[7px] h-[7px] rounded-full inline-block" style={{ background: st.color }} />}
          {st.label}
        </span>
        <span className="hidden xl:block c-sub !text-[11.5px] truncate" title={reason ?? lastText}>{reason ?? lastText}</span>
        <span className="flex justify-end">
          <button type="button" aria-label={open ? t('disk.hideDetail') : t('disk.showDetail')} onClick={() => setOpen((o) => !o)} className="c-act w-8 h-8 rounded-[10px] grid place-items-center hover:bg-surface-2">
            <span aria-hidden className="ms text-[19px]">{open ? 'expand_less' : 'expand_more'}</span>
          </button>
        </span>
      </div>
      {open && (
        <div className="px-3 pb-3 flex flex-col gap-3">
          <div className="c-sub xl:hidden">{[d.sizeBytes ? fmtBytes(d.sizeBytes, 0) : null, kind, use, d.tempC != null ? `${d.tempC} °C` : null].filter(Boolean).join(' · ')}</div>
          {d.reasons.length > 0 && (
            <div className="d-why">
              <span aria-hidden className="ms" style={{ color: d.level === 'fallo' ? 'var(--bad-ink)' : 'var(--c-warn-ink)' }}>warning</span>
              <div>
                <b className="text-[13px]">{st.label}: {d.reasons.join(' · ')}</b>
                <div className="c-sub !text-[11.5px]">
                  {d.level === 'fallo' ? t('disk.whyFail') : t('disk.whyWatch')}
                </div>
              </div>
            </div>
          )}
          {d.hasSmart === false && <p className="c-sub">{t('disk.smartPending')}</p>}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
            <Attr label={t('disk.attrs.reallocated')} value={d.reallocated} warn={!!d.reallocated} />
            <Attr label={t('disk.attrs.pending')} value={d.pending} warn={!!d.pending} />
            <Attr label={t('disk.attrs.uncorrectable')} value={d.uncorrectable} warn={!!d.uncorrectable} />
            <Attr label={t('disk.attrs.powerOn')} value={d.powerOnHours != null ? t('disk.hours', { value: thousands(f, d.powerOnHours) }) : null} sub={d.powerOnHours != null ? t('disk.years', { value: f.number(d.powerOnHours / 8760, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) }) : undefined} />
            <Attr label={t('disk.attrs.maxTemp')} value={temps ? `${Math.round(temps.max)} °C` : d.tempC != null ? `${d.tempC} °C` : null} sub={temps ? t('disk.avgTemp', { value: Math.round(temps.avg) }) : undefined} />
          </div>
          {isAdmin && <MaintenanceButtons kind="disk" target={d.device} />}
        </div>
      )}
    </section>
  );
}

function Attr({ label, value, sub, warn }: { label: string; value: ReactNode; sub?: string; warn?: boolean }) {
  return (
    <div className="s-tile !flex-col !items-start !gap-0.5">
      <span className="c-sub !text-[11px]">{label}</span>
      <b className="text-lg" style={warn ? { color: 'var(--c-warn-ink)' } : undefined}>{value ?? '—'}</b>
      {sub && <span className="c-sub !text-[11px]">{sub}</span>}
    </div>
  );
}

function Schedule({ isAdmin }: { isAdmin: boolean }) {
  const { t } = useTranslation('disks');
  const m = useMaintenance();
  const s = m.data?.schedule;
  if (!s) return null;
  const next = nextRuns(s);
  const row = (icon: string, title: string, sub: string, whenText: string, nextText: string | null, off = false) => (
    <div className={`s-row ${off ? 'opacity-80' : ''}`}>
      <span aria-hidden className="ms s-ico" style={off ? { color: 'var(--muted)', background: 'var(--track)' } : undefined}>{icon}</span>
      <div className="min-w-0 flex-1"><b className="text-[13.5px]">{title}</b><div className="c-sub !text-[11px]">{sub}</div></div>
      <span className="text-right text-[12.5px] text-[var(--ink-2)] whitespace-nowrap">{whenText}{nextText && <><br /><span className="c-sub">{t('schedule.next', { when: nextText })}</span></>}</span>
    </div>
  );
  return (
    <section aria-label={t('schedule.title')} className="bg-surface border border-border rounded-card p-3 sm:p-4 flex flex-col gap-2">
      <div className="flex items-center mb-1"><b className="text-[15px]">{t('schedule.title')}</b>{isAdmin && <Link to="/ajustes/servidor" className="s-lnk">{t('schedule.change')}<span aria-hidden className="ms text-[16px]">chevron_right</span></Link>}</div>
      {row('bolt', t('task.short'), t('schedule.short.sub'), s.smartShort === 'off' ? t('schedule.off') : t('schedule.short.daily', { hour: s.hour }), next.short, s.smartShort === 'off')}
      {row('hourglass_bottom', t('task.long'), t('schedule.long.sub'), s.smartLong === 'off' ? t('schedule.off') : s.smartLong === 'weekly' ? t('schedule.long.weekly', { day: weekdayName(s.weekday), hour: s.hour }) : t('schedule.long.monthly', { day: weekdayName(s.weekday), hour: s.hour }), next.long, s.smartLong === 'off')}
      {row('fact_check', t('schedule.raid.title'), s.raidCheck === 'off' ? t('schedule.raid.subOff') : t('schedule.raid.sub'), s.raidCheck === 'off' ? '—' : t('schedule.raid.monthly', { day: weekdayName(s.weekday) }), null, s.raidCheck === 'off')}
    </section>
  );
}

function History() {
  const { t } = useTranslation('disks');
  const f = useFormat();
  const m = useMaintenance();
  const [all, setAll] = useState(false);
  if (!m.data) return null;
  const runs = m.data.runs;
  const shown = all ? runs : runs.slice(0, 6);
  return (
    <section aria-label={t('history.title')} className="bg-surface border border-border rounded-card p-3 sm:p-4">
      <div className="flex items-center gap-2 mb-1">
        <b className="text-[15px]">{t('history.title')}</b>
        {runs.length > 6 && (
          <button type="button" className="s-exp ml-auto" onClick={() => setAll((v) => !v)}>
            {all ? t('history.hide') : t('history.showAll', { count: runs.length })}
            <span aria-hidden className="ms text-[18px]">{all ? 'expand_less' : 'expand_more'}</span>
          </button>
        )}
      </div>
      {!m.data.toolsAvailable && <p className="c-sub mb-1">{t('history.dockerUnavailable')}</p>}
      {runs.length === 0 ? (
        <p className="c-sub mt-2">{t('history.empty')}</p>
      ) : (
        shown.map((r) => {
          const tone = RUN_TONE[r.status];
          const label = r.task === 'raid_check' && r.status === 'passed' ? t('history.noErrors') : t(`run.${r.status}`);
          return (
            <div key={r.id} className="d-run">
              <span className="c-sub">{when(r.startedAt, t, f)}</span>
              <b className="text-[13px]">{t(TASK_KEY[r.task])}</b>
              <span className="c-stack">{r.target}</span>
              <span className={`d-chip d-chip-${tone}`}>{tone === 'run' && <span aria-hidden className="ms text-[14px]">progress_activity</span>}{label}</span>
              <span className="c-sub text-right tabular-nums hidden md:block">{r.finishedAt ? duration(r.finishedAt - r.startedAt, t) : '—'}</span>
            </div>
          );
        })
      )}
    </section>
  );
}

export function Disks({ isAdmin = false }: { isAdmin?: boolean }) {
  const { t } = useTranslation('disks');
  const q = useServerNowQuery();
  const now = q.data;
  const maint = useMaintenance();
  const qc = useQueryClient();
  const [allMsg, setAllMsg] = useState<string>();
  const [searchParams] = useSearchParams();
  const selectedDisk = searchParams.get('disk');
  const { ask, dlg } = useConfirm();
  const temps = useQuery({
    queryKey: ['server', 'history', 'temp', '30d'],
    queryFn: () => api<{ at: number; values: Record<string, number> }[]>('/server/history?metric=temp&range=30d'),
    staleTime: 600_000,
  });
  if (!now) return q.isError ? <Card><div className="font-semibold">{t('loadError')}</div></Card> : null;

  const fs = now.glances.available ? now.glances.snapshot.fs : [];
  const runs = maint.data?.runs ?? [];
  const tempStats = (d: string) => {
    const vals = (Array.isArray(temps.data) ? temps.data : []).map((p) => p.values[d]).filter((v): v is number => typeof v === 'number');
    return vals.length ? { max: Math.max(...vals), avg: vals.reduce((a, b) => a + b, 0) / vals.length } : undefined;
  };
  // Which folder it belongs to: directly or through the RAID (md127 → /mnt/datos).
  const useOf = (d: string) => {
    const m = now.disks.find((x) => x.device === d)?.mounts ?? [];
    if (!m.length) return null;
    return m.map((x) => `${x.via ? `${x.via} → ` : ''}${x.mount === '/' ? t('useOf.system') : x.mount}`).join(' · ');
  };
  const watch = now.disks.filter((d) => d.hasSmart !== false && d.level !== 'ok');
  const total = now.disks.reduce((a, d) => a + (d.sizeBytes ?? 0), 0);
  const next = maint.data?.schedule ? nextRuns(maint.data.schedule) : null;

  function askTestAll() {
    ask({ title: t('testAll.title'), message: t('testAll.message'), confirmLabel: t('testAll.confirm'), run: () => void testAll() });
  }
  async function testAll() {
    setAllMsg(t('testAll.starting'));
    const results = await Promise.allSettled(now!.disks.map((d) => api(`/admin/disks/${encodeURIComponent(d.device)}/smart-test`, { method: 'POST', json: { type: 'short' } })));
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    setAllMsg(t('testAll.started', { ok, total: results.length }));
    qc.invalidateQueries({ queryKey: ['server', 'maintenance'] });
  }

  return (
    <div className="flex flex-col gap-4">
      {dlg}
      <div className="flex flex-wrap items-end gap-3 justify-between -mt-1">
        <div className="c-sub">{[now.raid.length && t('summary.raids', { count: now.raid.length }), t('summary.disks', { count: now.disks.length }), total && t('summary.total', { size: fmtBytes(total, 0) })].filter(Boolean).join(' · ')}</div>
        <div className="flex flex-wrap gap-1.5">
          {now.raid.map((r) =>
            r.state === 'correcto' ? (
              <Pill key={r.device}><span aria-hidden className="ms text-[16px] text-[var(--accent)]">verified</span>{now.raid.length > 1 ? t('summary.raidOkNamed', { device: r.device }) : t('summary.raidOk')}</Pill>
            ) : (
              <Pill key={r.device} tone={r.state === 'degradado' ? 'bad' : 'warn'}><span aria-hidden className="ms text-[16px]">sync_problem</span>{r.device}: {t(`raidLabel.${r.state}`).toLowerCase()}</Pill>
            ),
          )}
          {watch.map((d) => <Pill key={d.device} tone={d.level === 'fallo' ? 'bad' : 'warn'}><span aria-hidden className="ms text-[16px]">warning</span>{d.device}: {t(`diskLevel.${d.level}`)}</Pill>)}
          {next?.short && <Pill><span aria-hidden className="ms text-[16px] text-[var(--accent)]">event</span>{t('summary.nextTest', { when: next.short })}</Pill>}
        </div>
      </div>

      {now.raid.length === 0 && <Card><p className="text-sm text-muted">{t('noRaid')}</p></Card>}
      <div className={`grid gap-4 ${now.raid.length > 1 ? 'lg:grid-cols-2' : ''}`}>
        {now.raid.map((r) => (
          <RaidCard key={r.device} r={r} isAdmin={isAdmin}
            fs={fs.find((f) => (r.mounts ?? []).includes(f.mount)) ?? fs.find((f) => f.device.replace('/dev/', '') === r.device)}
            diskLevel={(d) => now.disks.find((x) => x.device === d)}
            lastRun={runs.find((x) => x.task === 'raid_check' && x.target === r.device && x.finishedAt)} />
        ))}
      </div>

      <section aria-label={t('list.title')} className="bg-surface border border-border rounded-card p-3 sm:p-4">
        <div className="flex items-center gap-2 mb-2 flex-wrap">
          <b className="text-[15px]">{t('list.title')}</b>
          <span className="c-sub">{now.disks.length}</span>
          {allMsg && <span role="status" className="c-sub">{allMsg}</span>}
          {isAdmin && now.disks.length > 0 && (
            <button type="button" onClick={askTestAll} className="s-lnk">{t('list.testAll')}<span aria-hidden className="ms text-[16px]">play_circle</span></button>
          )}
        </div>
        {!now.smartAvailable && now.disks.length === 0 && <p className="c-sub">{t('list.smartUnavailable')}</p>}
        {now.disks.length > 0 && (
          <div className={`${ROW} hidden xl:grid c-head px-2.5 pb-1.5`}>
            <span /><span>{t('list.cols.disk')}</span><span>{t('list.cols.size')}</span><span>{t('list.cols.use')}</span><span className="text-right">{t('list.cols.temp')}</span><span className="text-right">{t('list.cols.powerOn')}</span><span>SMART</span><span>{t('list.cols.lastTest')}</span><span />
          </div>
        )}
        {now.disks.map((d) => (
          <DiskRow key={d.device} d={d} use={useOf(d.device)} isAdmin={isAdmin} temps={tempStats(d.device)}
            initialOpen={selectedDisk === d.device}
            last={runs.find((r) => r.target === d.device && r.task !== 'raid_check')} />
        ))}
      </section>

      <div className="grid gap-4 lg:grid-cols-[1fr_1.6fr] items-start">
        <Schedule isAdmin={isAdmin} />
        <History />
      </div>
    </div>
  );
}
